/**
 * O CONTATO CADASTRADO DO TESTE DO AGENTE (IA › Agente › Teste).
 *
 * O teste roda o motor de prévia com efeitos simulados. Com um contato
 * cadastrado, a ÚNICA coisa que muda é a identidade que entra no cenário:
 * nome, telefone, e-mail e etiquetas da ficha. A prévia continua sem contato
 * real (`contactId: null` em `testAgentVersion`), e é isso que mantém:
 *
 *  - toda ferramenta de escrita como PROPOSTA (nada muda em ficha, negócio,
 *    conversa ou memória) e o `send_message` como candidato simulado;
 *  - as consultas de dado de contato fechadas (`SCENARIO_READS` em
 *    `lib/agent-engine/agent/preview.ts`): o modelo não alcança histórico,
 *    negócio nem outro contato pela ferramenta.
 *
 * Campos personalizados NÃO são lidos: o recorte por papel
 * (`lib/campos/recorte-por-papel.ts`) diz que o agente de IA nunca recebe o
 * campo restrito, e o que o teste não lê não tem como vazar ao modelo.
 *
 * A organização vem SEMPRE da sessão (ou do token) resolvida pela rota, nunca
 * do corpo. Contato de outra empresa, anonimizado, bloqueado, pessoal, grupo,
 * "sempre atendimento humano" (`ai_opt_out`) ou lápide de fusão devolve `null` — a mesma resposta de "não existe", para
 * não revelar que o id existe em algum lugar.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { consultaDeContatos } from "@/lib/contacts/consulta";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { contactListQuerySchema } from "@/lib/schemas/contacts";
import { termoDaBuscaDoTesteVale } from "@/lib/ai/agents/termo-da-busca-do-teste";

/** O que a prévia recebe do contato: só a ficha básica, nunca campo personalizado. */
export interface ContatoCadastradoDoTeste {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  tags: string[];
}

/** As colunas que o teste lê. Mudar esta lista muda o aviso da tela (`TestPanel`). */
export const COLUNAS_DO_CONTATO_DO_TESTE =
  "id, organization_id, name, display_name, phone_number, email, tags, kind, is_blocked, is_anonymized, is_personal, is_merged_into, ai_opt_out";

interface LinhaDoContato {
  id: string;
  organization_id: string;
  name: string | null;
  display_name: string | null;
  phone_number: string | null;
  email: string | null;
  tags: string[] | null;
  kind: string | null;
  is_blocked: boolean | null;
  is_anonymized: boolean | null;
  is_personal: boolean | null;
  is_merged_into: string | null;
  ai_opt_out: boolean | null;
}

/** Fora do teste: o que não é pessoa operável da base. Repete o WHERE em memória (defesa dupla). */
function contatoUtilizavel(c: LinhaDoContato, organizationId: string): boolean {
  return (
    c.organization_id === organizationId &&
    c.kind === "person" &&
    c.is_blocked !== true &&
    c.is_anonymized !== true &&
    c.is_personal !== true &&
    c.is_merged_into === null &&
    // "Sempre atendimento humano": a IA não atende esta pessoa, então o teste
    // do agente também não a usa como identidade (auditoria do item 99).
    c.ai_opt_out !== true
  );
}

export async function resolverContatoDoTeste(
  db: SupabaseClient,
  organizationId: string,
  contactId: string,
): Promise<ContatoCadastradoDoTeste | null> {
  const { data, error } = await db
    .from("contacts")
    .select(COLUNAS_DO_CONTATO_DO_TESTE)
    .eq("organization_id", organizationId)
    .eq("id", contactId)
    .eq("kind", "person")
    .eq("is_blocked", false)
    .eq("is_anonymized", false)
    .eq("is_personal", false)
    .is("is_merged_into", null)
    .eq("ai_opt_out", false)
    .maybeSingle();
  if (error || !data) return null;
  const linha = data as unknown as LinhaDoContato;
  if (!contatoUtilizavel(linha, organizationId)) return null;
  return {
    id: linha.id,
    name: nomeDoContato(linha),
    phone: linha.phone_number,
    email: linha.email,
    tags: Array.isArray(linha.tags) ? linha.tags : [],
  };
}

/**
 * O telefone com o MEIO escondido: `+55 11 ••••-4321`. Só o código do país,
 * o DDD e os quatro últimos dígitos — o bastante para reconhecer o contato
 * na lista, sem expor o número inteiro.
 */
export function mascararTelefoneDoMeio(telefone: string | null | undefined): string | null {
  if (!telefone) return null;
  const d = telefone.replace(/\D/g, "");
  if (d.length < 4) return "••••";
  const fim = d.slice(-4);
  if (d.length >= 12) return `+${d.slice(0, 2)} ${d.slice(2, 4)} ••••-${fim}`;
  return `••••-${fim}`;
}

/**
 * O nome da lista da busca. Quem não tem nome às vezes tem o PRÓPRIO número no
 * `name`/`display_name` (pushName, importação): mostrá-lo ali desfaria a
 * máscara do telefone. Nome com cara de telefone sai mascarado também.
 */
function nomeParaABusca(c: LinhaDoContato): string | null {
  const nome = nomeDoContato(c);
  if (nome && /^[\d\s()+\-.]+$/.test(nome) && nome.replace(/\D/g, "").length >= 4) {
    return mascararTelefoneDoMeio(nome);
  }
  return nome;
}

export interface ResultadoDaBuscaDoTeste {
  id: string;
  nome: string | null;
  telefone_mascarado: string | null;
}

export const LIMITE_DA_BUSCA_DO_TESTE = 8;

/**
 * A busca do seletor. Reusa `consultaDeContatos` — a MESMA régua da lista de
 * contatos (busca sem acento, telefones extras, só `kind=person`, sem lápide
 * de fusão, pessoais fora) — e acrescenta o que o teste exige: sem bloqueado,
 * sem anonimizado e sem "sempre atendimento humano" (`ai_opt_out`). O telefone sai mascarado.
 */
export async function buscarContatosParaOTeste(
  db: SupabaseClient,
  organizationId: string,
  requestId: string,
  termo: string,
): Promise<ResultadoDaBuscaDoTeste[]> {
  if (!termoDaBuscaDoTesteVale(termo)) return [];
  const filtros = contactListQuerySchema.parse({
    search: termo.trim(),
    blocked: "no",
    limit: LIMITE_DA_BUSCA_DO_TESTE,
  });
  const { query } = await consultaDeContatos(db, COLUNAS_DO_CONTATO_DO_TESTE, filtros, {
    organizationId,
    requestId,
    somenteOperaveis: true,
  });
  // Filtra no banco, antes do limite: só em memória, quem a IA não atende
  // consumiria as vagas da lista.
  const { data, error } = await query
    .eq("ai_opt_out", false)
    .order("last_activity_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: false })
    .limit(LIMITE_DA_BUSCA_DO_TESTE);
  if (error) throw new Error(error.message);
  return ((data ?? []) as unknown as LinhaDoContato[])
    .filter((c) => contatoUtilizavel(c, organizationId))
    .slice(0, LIMITE_DA_BUSCA_DO_TESTE)
    .map((c) => ({
      id: c.id,
      nome: nomeParaABusca(c),
      telefone_mascarado: mascararTelefoneDoMeio(c.phone_number),
    }));
}
