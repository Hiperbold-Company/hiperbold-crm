/**
 * O AVISO NA CENTRAL QUANDO A BUSCA DO AGENTE VOLTA VAZIA.
 *
 * O audit já grava `desfecho: "sem_resultado"` e o termo, mas quem cuida do
 * cadastro não lê audit log. Aqui o mesmo termo vazio 3 vezes em 7 dias abre UM
 * aviso (`kind = 'other'`, sem migration). O título carrega o termo normalizado
 * e é a chave da dedup: aberto ou visto não repete, resolvido não reabre dentro
 * da janela. Termo com cara de dado pessoal conta igual, mas não é gravado: a
 * limpeza da LGPD não alcança o aviso. NUNCA lança: o turno do cliente não morre por causa do aviso.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { normalizarTermoDaBusca } from "@/lib/ai/agents/uso-de-capacidades";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";
import { scrubMessage } from "@/lib/sentry/scrub";

export const LIMIAR_DE_BUSCAS_VAZIAS = 3;
export const JANELA_DO_LIMIAR_EM_DIAS = 7;

const DIA_EM_MS = 24 * 60 * 60 * 1000;
/** O termo é texto do cliente: o título não vira parágrafo. */
const TETO_DO_TERMO = 120;

/** O que o aviso mostra no lugar de um termo com dado pessoal. */
export const TERMO_OCULTO = "•••";

/** Palavras de 3 letras ou mais, sem acento: "de", "da" e iniciais não identificam ninguém. */
const palavras = (texto: string): string[] =>
  texto
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((p) => p.length >= 3 && !["dos", "das"].includes(p));

/**
 * O termo carrega dado de quem está na conversa? E-mail, telefone e CPF saem do
 * detector da telemetria; CNPJ, código e número escrito com outros separadores, da
 * sequência de 8 dígitos ou mais. Na dúvida esconde: o aviso sai do mesmo jeito.
 */
export function termoTemDadoPessoal(termo: string, nomesDoContato: readonly string[]): boolean {
  if (scrubMessage(termo) !== termo) return true;
  if (/\d(?:[\s./()-]*\d){7,}/.test(termo)) return true;
  const doNome = new Set(nomesDoContato.flatMap(palavras));
  return palavras(termo).some((p) => doNome.has(p));
}

/** Só o vazio DECLARADO e com termo vira aviso; agenda ou lista vazia é resposta. */
export function buscaVaziaAVisar(entrada: {
  motivoDoVazio: string | null;
  termo: string | null | undefined;
}): { termo: string } | null {
  if (entrada.motivoDoVazio === null) return null;
  const termo = normalizarTermoDaBusca(entrada.termo ?? "");
  return termo ? { termo } : null;
}

export interface EntradaDoAvisoDeBuscaVazia {
  organizationId: string;
  /** O agente do turno, quando quem chamou a ferramenta é um agente. */
  agentId: string | null;
  /** O contato da conversa: o nome dele não entra no aviso. */
  contactId: string | null;
  requestId: string;
  toolName: string;
  capacidade: string | null;
  termo: string;
}

async function deveOcultarOTermo(admin: SupabaseClient, entrada: EntradaDoAvisoDeBuscaVazia): Promise<boolean> {
  if (entrada.contactId === null) return termoTemDadoPessoal(entrada.termo, []);
  const { data, error } = await admin
    .from("contacts")
    .select("name, display_name")
    .eq("organization_id", entrada.organizationId)
    .eq("id", entrada.contactId)
    .maybeSingle();
  // Sem o nome não dá para saber se o termo é ele.
  if (error || !data) return true;
  const contato = data as { name: string | null; display_name: string | null };
  // Os DOIS nomes contam, e não o primeiro que houver.
  const nomes = [contato.name, contato.display_name].filter((nome): nome is string => nome !== null);
  return termoTemDadoPessoal(entrada.termo, nomes);
}

/** Abre o aviso quando o termo chega ao piso; devolve se gravou. */
export async function abreAvisoDeBuscaVazia(
  admin: SupabaseClient,
  entrada: EntradaDoAvisoDeBuscaVazia,
): Promise<boolean> {
  try {
    const termo = normalizarTermoDaBusca(entrada.termo).slice(0, TETO_DO_TERMO);
    if (!termo) return false;
    const desde = new Date(Date.now() - JANELA_DO_LIMIAR_EM_DIAS * DIA_EM_MS).toISOString();

    // `ilike` é só peneira (`%` e `_` do cliente escapados); a igualdade é
    // decidida abaixo, sobre o termo normalizado.
    const padrao = `%${termo
      .split(" ")
      .map((p) => p.replace(/[%_\\]/g, "\\$&"))
      .join("%")}%`;
    const { data: buscas, error: erroDaContagem } = await admin
      .from("api_audit_log")
      .select("request_id, termo:metadata->>termo")
      .eq("organization_id", entrada.organizationId)
      .eq("action", "mcp.tool_called")
      .eq("metadata->>desfecho", "sem_resultado")
      .gte("created_at", desde)
      .ilike("metadata->>termo", padrao);
    if (erroDaContagem) throw new Error(erroDaContagem.message);
    // A chamada atual entra à parte: o audit dela é `void` e pode não ter chegado.
    const anteriores = ((buscas ?? []) as Array<{ request_id?: string | null; termo?: string | null }>)
      .filter(
        (b) =>
          b.request_id !== entrada.requestId &&
          normalizarTermoDaBusca(b.termo ?? "").slice(0, TETO_DO_TERMO) === termo,
      ).length;
    if (anteriores + 1 < LIMIAR_DE_BUSCAS_VAZIAS) return false;

    const termoDoAviso = (await deveOcultarOTermo(admin, entrada)) ? TERMO_OCULTO : termo;
    const idioma = await idiomaDoAviso(admin, entrada.organizationId);
    const titulo = preencher(traduzir("A busca do agente não achou «{termo}»", idioma), { termo: termoDoAviso });

    const { data: existentes, error: erroDaBusca } = await admin
      .from("agent_inbox_items")
      .select("status, created_at")
      .eq("organization_id", entrada.organizationId)
      .eq("kind", "other")
      .eq("title", titulo)
      .in("status", ["open", "ack", "resolved"]);
    if (erroDaBusca) throw new Error(erroDaBusca.message);
    const jaAvisado = ((existentes ?? []) as Array<{ status: string; created_at: string }>).some(
      (a) => a.status !== "resolved" || Date.parse(a.created_at) >= Date.parse(desde),
    );
    if (jaAvisado) return false;

    const { error: erroDoInsert } = await admin.from("agent_inbox_items").insert({
      organization_id: entrada.organizationId,
      kind: "other",
      severity: "warn",
      title: titulo,
      body: preencher(
        traduzir(
          "A capacidade «{capacidade}» procurou «{termo}» e não encontrou nada pelo menos 3 vezes nos últimos 7 dias. Se você vende ou oferece esse item, cadastre-o. Se não, marque o aviso como resolvido.",
          idioma,
        ),
        { termo: termoDoAviso, capacidade: entrada.capacidade ?? entrada.toolName },
      ),
      ...(entrada.agentId ? { ref_kind: "ai_agent", ref_id: entrada.agentId } : {}),
    });
    if (erroDoInsert) throw new Error(erroDoInsert.message);
    return true;
  } catch (err) {
    logger.warn("[busca-vazia] não abri o aviso na Central", {
      organizationId: entrada.organizationId,
      toolName: entrada.toolName,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
    return false;
  }
}
