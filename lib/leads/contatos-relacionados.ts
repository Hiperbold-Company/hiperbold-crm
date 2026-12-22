/**
 * AS OUTRAS PESSOAS DO NEGÓCIO — a regra de LEITURA num lugar só (#1506).
 *
 * O negócio guarda UM contato (`crm_leads.contact_id`); as outras pessoas
 * (cônjuge, quem paga, responsável financeiro) moram em `crm_lead_links` com
 * `target_kind='contact'` e `link_kind='related'`. Dois leitores usam esta
 * regra, e por isso ela saiu da rota:
 *
 *  - a rota `GET /api/v1/leads/[id]/contatos-relacionados` (a tela do dossiê),
 *    pelo `lerContatosRelacionados`, que devolve exatamente o que a rota
 *    devolvia antes do módulo existir;
 *  - a ferramenta `crm_get_lead` do agente, pelo `pessoasDoNegocioParaIa`, um
 *    RECORTE da mesma leitura (só nome e papel; sem anonimizado nem pessoal).
 *
 * AS DEFESAS QUE OS DOIS HERDAM:
 *
 *  1. ORGANIZAÇÃO ALÉM DA RLS. `target_id` não é FK para `contacts` (é o preço
 *     do alvo polimórfico), então um link forjado pode apontar para contato de
 *     outra organização. Os links e os contatos são filtrados por
 *     `organization_id` na consulta, E a org do contato final é conferida em
 *     código depois da cadeia de fusão — o caminho do agente roda com o
 *     cliente admin, que ignora a RLS, e precisa dos dois níveis.
 *  2. LÁPIDE DE FUSÃO APARECE PELO VENCEDOR (`is_merged_into`).
 *  3. ANONIMIZADO APARECE COMO ANONIMIZADO na tela, e nunca com número; para a
 *     IA ele nem aparece.
 *
 * A organização é SEMPRE argumento obrigatório e vem de quem chama, já provada
 * (pela RLS do lead, na rota; pelo token/ator, na ferramenta). Nunca do corpo.
 *
 * Só leitura: a escrita do vínculo continua na rota (POST/DELETE).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";

/**
 * O VOCABULÁRIO DESTE VÍNCULO, num lugar só.
 *
 * `target_kind` é polimórfico (CHECK de sete valores no baseline) e
 * `link_kind` é a segunda chave do índice único; escrever os dois literais em
 * cada ponta é como uma delas diverge e a linha some da tela sem erro nenhum.
 * A rota reexporta estes dois, e os outros leitores importam pela rota.
 */
export const ALVO_DE_CONTATO = "contact" as const;
export const VINCULO_DE_CONTATO = "related" as const;

/** O que a tela recebe por pessoa: a âncora, o nome, o papel e o estado LGPD. */
export interface ContatoRelacionado {
  contact_id: string;
  nome: string | null;
  papel: string | null;
  anonimizado: boolean;
  /**
   * O número da pessoa e a conversa mais recente dela (#3669): com o comprador
   * e o fixo da loja na mesma lista, o número É o que distingue um do outro, e
   * a conversa é o atalho que a vendedora procura. AUSENTES quando não há
   * (sem telefone, anonimizado, nenhuma conversa) — nunca uma string vazia que
   * a tela teria de adivinhar.
   */
  telefone?: string;
  conversa_id?: string;
}

/**
 * O que o AGENTE recebe por pessoa — o mínimo para entender quem é quem.
 *
 *  - `nome`: para a IA reconhecer a pessoa quando o cliente a citar ("minha
 *    esposa, a Maria"). Só `name`/`display_name` (pelo `nomeDoContato`, que não
 *    cai no telefone); sem nome apresentável, `null`.
 *  - `papel`: a relação com o negócio ("cônjuge", "quem paga") — é a razão de
 *    a leitura existir.
 *
 * O que NÃO sai, e por quê: `contact_id` (sem a escrita do vínculo, a IA não tem
 * o que fazer com ele, e um id a mais é uma porta a mais para outra ferramenta);
 * telefone e conversa (a IA não liga nem abre a conversa de terceiro — isso é
 * da tela, onde há quem os use); o estado LGPD (o anonimizado não sai).
 */
export interface PessoaDoNegocioParaIa {
  nome: string | null;
  papel: string | null;
}

export interface ContextoDaLeitura {
  /** A organização JÁ provada por quem chama — nunca do corpo. */
  organizationId: string;
  leadId: string;
}

/** Falha do banco: quem chama decide (a rota responde 500; a IA segue sem a lista). */
export type ResultadoDaLeitura<T> = { ok: true; data: T } | { ok: false; error: { message: string } };

interface LinhaDeContato {
  id: string;
  organization_id: string;
  name: string | null;
  display_name: string | null;
  is_merged_into: string | null;
  is_anonymized: boolean;
  is_personal?: boolean | null;
  kind?: string | null;
  phone_number?: string | null;
}

/** A pessoa lida, antes de cada leitor recortar o que é dele. */
interface PessoaLida {
  contato: LinhaDeContato;
  papel: string | null;
}

const COLUNAS_DO_CONTATO =
  "id, organization_id, name, display_name, is_merged_into, is_anonymized, is_personal, kind, phone_number";

/**
 * `metadata.papel` é texto livre, com teto de 40 (o mesmo da escrita); aqui só
 * lemos o que veio.
 */
function papelDo(metadata: unknown): string | null {
  const bruto = (metadata as { papel?: unknown } | null | undefined)?.papel;
  return typeof bruto === "string" && bruto.trim() !== "" ? bruto.trim() : null;
}

/**
 * O NÚCLEO: links do negócio → contatos → cadeia de lápides → conferência de
 * org → deduplicação. A ordem é a dos links (`created_at` crescente), e o papel
 * que vence é o do primeiro link de cada pessoa.
 */
async function lerPessoas(
  supabase: SupabaseClient,
  { organizationId: orgId, leadId }: ContextoDaLeitura,
): Promise<ResultadoDaLeitura<PessoaLida[]>> {
  // Filtro de tenant EXPLÍCITO na tabela (doutrina multi-tenancy da CLAUDE.md),
  // não só RLS. A checagem de org dos CONTATOS continua embaixo, porque
  // `target_id` não é FK e nenhuma consulta por id resolve sozinha de quem é o
  // dono da linha.
  const { data: links, error: linksErr } = await supabase
    .from("crm_lead_links")
    .select("target_id, metadata")
    .eq("lead_id", leadId)
    .eq("organization_id", orgId)
    .eq("target_kind", ALVO_DE_CONTATO)
    .eq("link_kind", VINCULO_DE_CONTATO)
    // Ordem explícita: sem ela, a ordem da lista e o papel que vence na
    // deduplicação ficariam por conta da ordem física da tabela.
    .order("created_at", { ascending: true });
  if (linksErr) return { ok: false, error: linksErr };

  const linhasDeLink = (links ?? []) as unknown as { target_id: string; metadata: unknown }[];
  const alvos = [...new Set(linhasDeLink.map((l) => l.target_id))];
  if (alvos.length === 0) return { ok: true, data: [] };

  // Filtro de org NA CONSULTA (o caminho do agente usa o cliente admin, que
  // ignora a RLS — anti-pattern 10) E a conferência no contato FINAL, embaixo:
  // os dois níveis. Um link forjado para contato de outra org nem é lido.
  const { data: contatos, error: contatosErr } = await supabase
    .from("contacts")
    .select(COLUNAS_DO_CONTATO)
    .eq("organization_id", orgId)
    .in("id", alvos);
  if (contatosErr) return { ok: false, error: contatosErr };

  const porId = new Map<string, LinhaDeContato>();
  for (const c of (contatos ?? []) as unknown as LinhaDeContato[]) porId.set(c.id, c);

  // Sobe a cadeia de lápides até o ponteiro parar. 5 voltas de teto: fusão
  // encadeada não deveria existir, mas o laço não pode ser infinito — e se o
  // vencedor não vier do banco (linha inexistente), o `break` abaixo segura.
  for (let volta = 0; volta < 5; volta++) {
    const ponteiros = [
      ...new Set(
        [...porId.values()]
          .map((c) => c.is_merged_into)
          .filter((id): id is string => !!id && !porId.has(id)),
      ),
    ];
    if (ponteiros.length === 0) break;
    const { data: vencedores, error: vencedoresErr } = await supabase
      .from("contacts")
      .select(COLUNAS_DO_CONTATO)
      .eq("organization_id", orgId)
      .in("id", ponteiros);
    if (vencedoresErr) return { ok: false, error: vencedoresErr };
    const novos = (vencedores ?? []) as unknown as LinhaDeContato[];
    if (novos.length === 0) break;
    for (const v of novos) porId.set(v.id, v);
  }

  const pessoas: PessoaLida[] = [];
  const vistos = new Set<string>();
  for (const link of linhasDeLink) {
    let contato = porId.get(link.target_id) ?? null;
    const seguidos = new Set<string>();
    while (contato?.is_merged_into && !seguidos.has(contato.id)) {
      seguidos.add(contato.id);
      contato = porId.get(contato.is_merged_into) ?? null;
    }
    if (!contato) continue; // alvo apagado e sem vencedor resolvível: sem tela.
    // DEFESA EM PROFUNDIDADE ALÉM DA RLS — `target_id` não é FK. Um link
    // forjado de outra org não passa daqui mesmo que a RLS e o filtro da
    // consulta falhem (no caminho do agente, com o cliente admin, a RLS não
    // está). O segundo nível que sobrevive quando o primeiro falha.
    if (contato.organization_id !== orgId) continue;
    if (vistos.has(contato.id)) continue;
    vistos.add(contato.id);
    pessoas.push({ contato, papel: papelDo(link.metadata) });
  }
  return { ok: true, data: pessoas };
}

/**
 * O LEITOR DA TELA — o mesmo payload que a rota devolvia antes deste módulo:
 * âncora, nome, papel, estado LGPD, telefone (nunca do anonimizado) e a
 * conversa mais recente de cada pessoa.
 */
export async function lerContatosRelacionados(
  supabase: SupabaseClient,
  contexto: ContextoDaLeitura,
  requestId: string,
): Promise<ResultadoDaLeitura<ContatoRelacionado[]>> {
  const lidas = await lerPessoas(supabase, contexto);
  if (!lidas.ok) return lidas;

  const resultado: ContatoRelacionado[] = lidas.data.map(({ contato, papel }) => {
    const anonimizado = contato.is_anonymized === true;
    return {
      contact_id: contato.id,
      nome: nomeDoContato(contato),
      papel,
      anonimizado,
      // A cascata LGPD já redigiu o número do anonimizado; a rota não o
      // mostra nem assim, para não depender da redação ter rodado.
      ...(!anonimizado && contato.phone_number ? { telefone: contato.phone_number } : {}),
    };
  });

  // A CONVERSA de cada pessoa, a mais recente (mesma ordem do quadro, rota
  // `pipelines/[id]/board`). Uma consulta para a lista inteira, com o filtro de
  // organização explícito. Falhar aqui não derruba a lista: as pessoas e os
  // números continuam sendo a resposta, só sem o atalho — e o motivo vai para o
  // log, não some.
  if (resultado.length > 0) {
    const { data: conversas, error: conversasErr } = await supabase
      .from("conversations")
      .select("id, contact_id, last_message_at")
      .eq("organization_id", contexto.organizationId)
      .in(
        "contact_id",
        resultado.map((p) => p.contact_id),
      )
      .order("last_message_at", { ascending: false, nullsFirst: false });
    if (conversasErr) {
      logger.warn("contatos-relacionados: conversas não lidas", {
        requestId,
        error: conversasErr.message,
      });
    } else {
      const conversaDe = new Map<string, string>();
      for (const c of (conversas ?? []) as unknown as { id: string; contact_id: string }[]) {
        if (!conversaDe.has(c.contact_id)) conversaDe.set(c.contact_id, c.id);
      }
      for (const pessoa of resultado) {
        const conversa = conversaDe.get(pessoa.contact_id);
        if (conversa) pessoa.conversa_id = conversa;
      }
    }
  }

  return { ok: true, data: resultado };
}

/**
 * O RECORTE DO AGENTE — só `nome` e `papel` (ver `PessoaDoNegocioParaIa`).
 *
 * Nome com no máximo 80 caracteres e papel com 40, numa linha só.
 *
 * Saem da lista, conferidos no contato FINAL (o vencedor da fusão):
 *  - o ANONIMIZADO: a LGPD já apagou a pessoa; a IA não tem por que saber que
 *    ela existiu;
 *  - o contato PESSOAL (`is_personal`): está fora da operação em todo o
 *    produto, e a IA não lê contato pessoal por nenhuma outra porta;
 *  - o GRUPO de WhatsApp (`kind = 'whatsapp_group'`): não é pessoa.
 *
 * Quem chama garante ANTES que o negócio é alcançável por este ator (org do
 * token, contato do turno); esta função não decide acesso ao negócio.
 */
export async function pessoasDoNegocioParaIa(
  supabase: SupabaseClient,
  contexto: ContextoDaLeitura,
): Promise<ResultadoDaLeitura<PessoaDoNegocioParaIa[]>> {
  const lidas = await lerPessoas(supabase, contexto);
  if (!lidas.ok) return lidas;
  return {
    ok: true,
    data: lidas.data
      .filter(
        ({ contato }) =>
          contato.is_anonymized !== true &&
          contato.is_personal !== true &&
          // Grupo de WhatsApp não é pessoa: nunca entra em funil nem em IA.
          contato.kind !== CONTATO_DE_GRUPO,
      )
      .map(({ contato, papel }) => ({
        nome: textoCurtoParaIa(nomeDoContato(contato), TETO_DO_NOME_PARA_IA),
        papel: textoCurtoParaIa(papel, TETO_DO_PAPEL_PARA_IA),
      })),
  };
}

const CONTATO_DE_GRUPO = "whatsapp_group";

/**
 * Tetos do recorte da IA. Nome e papel são texto livre (o nome pode ser o
 * pushName do WhatsApp, escolhido pela própria pessoa), e vão para o contexto
 * do modelo: cortados e numa linha só, para não carregarem instrução longa nem
 * quebrarem a estrutura do que a ferramenta devolve. A tela não passa por aqui.
 */
const TETO_DO_NOME_PARA_IA = 80;
const TETO_DO_PAPEL_PARA_IA = 40;

function textoCurtoParaIa(valor: string | null, teto: number): string | null {
  if (valor == null) return null;
  const umaLinha = valor.replace(/[\r\n\u2028\u2029\u0085\v\f]+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (umaLinha === "") return null;
  return Array.from(umaLinha).slice(0, teto).join("").trim();
}
