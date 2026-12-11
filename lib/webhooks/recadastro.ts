/**
 * RECADASTRO — a pessoa que já tem um lead aberto neste funil e se cadastra de novo.
 *
 * Decisão do dono do produto (16/10/2026): a fonte de captação não cria um
 * segundo lead para quem já tem um ABERTO no funil padrão dela. Ela registra o
 * recadastro na linha do tempo do lead que já existe e deixa a etapa onde está.
 * Três casos, e só o primeiro é novo:
 *
 *   1. há lead ABERTO do contato no funil da fonte  -> recadastro (nenhum lead novo);
 *   2. só há lead GANHO ou PERDIDO no funil         -> lead novo (nova oportunidade);
 *   3. nenhum lead no funil (mesmo que haja em outro) -> lead novo, como sempre.
 *
 * "Aberto" é `crm_leads.status = 'open'` — a mesma definição de todo o resto do
 * produto (kanban, radar de risco, roteamento do agente). A tabela não tem
 * coluna de arquivado nem de mesclado: contato mesclado nem chega aqui (a rota
 * só reaproveita contato com `is_merged_into is null`).
 *
 * A decisão é PURA (`decidirRecadastro`), separada da consulta, para ser provada
 * sem banco: é ela que impede o lead duplicado, e a regra "ganho/perdido não
 * conta" é a que mais facilmente se quebraria em silêncio.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { alterarEtiquetasPeloNegocio } from "@/lib/tags/etiquetas-do-contato";
import { mesclarTags } from "@/lib/webhooks/inbound";
import { grupoDoCampo, type GrupoDeCampo } from "@/lib/leads/grupo-do-campo";

/** O mínimo de um lead do contato, no funil da fonte, para decidir. */
export interface LeadDoContatoNoFunil {
  id: string;
  status: string;
  last_activity_at: string | null;
  created_at: string;
}

export type DecisaoDeRecadastro =
  | { acao: "recadastrar"; leadId: string }
  | { acao: "criar" };

function instante(iso: string | null): number {
  if (!iso) return Number.NEGATIVE_INFINITY;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

/**
 * Quando o contato tem mais de um lead aberto no funil (estado que o produto
 * permite por outros caminhos), o recadastro vai para o mais recentemente
 * mexido — e, empatando, para o criado por último e depois pelo menor id. O
 * desempate final é arbitrário de propósito: o que importa é ser ESTÁVEL, para
 * o mesmo envio repetido cair sempre no mesmo lead.
 */
export function decidirRecadastro(leadsDoContatoNoFunil: readonly LeadDoContatoNoFunil[]): DecisaoDeRecadastro {
  const abertos = leadsDoContatoNoFunil.filter((l) => l.status === "open");
  if (abertos.length === 0) return { acao: "criar" };

  // Maior primeiro. Compara com `<`/`>` e não por subtração: `-Infinity - -Infinity`
  // é NaN, e um comparador que devolve NaN deixa a ordem indefinida.
  const maiorPrimeiro = (a: number, b: number): number => (a === b ? 0 : a > b ? -1 : 1);
  const ordenados = [...abertos].sort(
    (a, b) =>
      maiorPrimeiro(instante(a.last_activity_at), instante(b.last_activity_at)) ||
      maiorPrimeiro(instante(a.created_at), instante(b.created_at)) ||
      a.id.localeCompare(b.id),
  );
  return { acao: "recadastrar", leadId: ordenados[0]!.id };
}

/**
 * Procura o lead aberto do contato no funil da fonte.
 *
 * Toda consulta carrega `organization_id` (resolvido da FONTE, nunca do body):
 * o admin client ignora RLS.
 *
 * Falha ABERTA: se a consulta quebrar, devolve `criar` — o comportamento de
 * antes. Perder a captação por causa de uma leitura é pior do que um lead
 * duplicado, e o erro vai para o log com a causa.
 */
export async function decidirRecadastroDoContato(
  admin: SupabaseClient,
  alvo: { organizationId: string; contactId: string; pipelineId: string },
): Promise<DecisaoDeRecadastro> {
  const { data, error } = await admin
    .from("crm_leads")
    .select("id, status, last_activity_at, created_at")
    .eq("organization_id", alvo.organizationId)
    .eq("contact_id", alvo.contactId)
    .eq("pipeline_id", alvo.pipelineId)
    .eq("status", "open")
    .limit(50);

  if (error) {
    logger.error("[webhooks.recadastro] não foi possível consultar os leads do contato", {
      organizationId: alvo.organizationId,
      contactId: alvo.contactId,
      errorCode: error.code,
      errorMessage: error.message,
    });
    return { acao: "criar" };
  }

  const decisao = decidirRecadastro((data ?? []) as LeadDoContatoNoFunil[]);
  if (decisao.acao === "criar") return decisao;

  // Contato anonimizado (LGPD) não recebe dado novo na linha do tempo: segue o
  // caminho de antes (lead novo), que não escreve nada no histórico dele.
  const { data: contato } = await admin
    .from("contacts")
    .select("is_anonymized")
    .eq("organization_id", alvo.organizationId)
    .eq("id", alvo.contactId)
    .maybeSingle();
  if (contato?.is_anonymized === true) return { acao: "criar" };

  return decisao;
}

/**
 * As etiquetas do recadastro entram na UNIÃO das do lead que já existe (decisão
 * do dono do produto, 17/10/2026). É a ÚNICA escrita em `crm_leads` do recadastro
 * e só acontece quando há etiqueta NOVA:
 *
 *   - o UPDATE toca só `tags` (e o `updated_at` do gatilho). Etapa e status ficam
 *     como estão, então `trg_emit_event_on_lead_change` (que só olha status e
 *     dono) não emite won/lost/reopened/assigned, e nenhum gatilho de etapa
 *     dispara. Cobre o `eq("status", "open")`: um lead que fechou entre a
 *     decisão e aqui não é mexido;
 *   - emite `lead.tag_added` com o que foi acrescentado, como toda outra via que
 *     põe etiqueta em lead (automação, API, lote) — é o evento que regra de
 *     automação por etiqueta escuta.
 *
 * Falha ABERTA: o recadastro não cai por causa de etiqueta; o erro vai para o log.
 * `organization_id` vem da FONTE.
 */
export async function mesclarTagsNoLead(
  admin: SupabaseClient,
  alvo: {
    organizationId: string;
    leadId: string;
    tags: readonly string[];
    sourceId: string;
    requestId: string;
    /** A origem do envio foi provada (HMAC)? Carimbado no evento para a automação separar. */
    origemProvada: boolean;
  },
): Promise<{ adicionadas: string[] }> {
  if (alvo.tags.length === 0) return { adicionadas: [] };
  try {
    // ── NEGÓCIO COM CONTATO: a etiqueta do envio vai para o CONTATO (parte 2b) ──
    // Só acrescenta o que a lista efetiva (contato + negócio) não tem; negócio
    // fechado não é mexido; o par `contact.tag_added` + `lead.tag_added` leva o
    // mesmo carimbo de sempre (ator = a fonte, `origin_proven`). Sem contato:
    // o caminho antigo, logo abaixo.
    const escrita = await alterarEtiquetasPeloNegocio({
      supabase: admin,
      organizationId: alvo.organizationId,
      leadId: alvo.leadId,
      adicionar: alvo.tags,
      remover: [],
      soNegocioAberto: true,
      contexto: {
        serviceOrigin: null,
        metadata: {
          request_id: alvo.requestId,
          actor_type: "webhook_source",
          actor_id: alvo.sourceId,
          origin_proven: alvo.origemProvada,
        },
      },
    });
    if (escrita.caminho === "sem_negocio") return { adicionadas: [] };
    if (escrita.caminho === "contato") {
      // O teto de 20 do contato recusou parte do recadastro: não some em silêncio.
      if (escrita.recusadas_por_teto.length > 0) {
        logger.warn("[webhooks.recadastro] etiquetas recusadas pelo teto do contato", {
          organization_id: alvo.organizationId,
          lead_id: alvo.leadId,
          source_id: alvo.sourceId,
          recusadas_por_teto: escrita.recusadas_por_teto,
        });
      }
      return { adicionadas: escrita.adicionadas };
    }
    const { data: lead, error: eLeitura } = await admin
      .from("crm_leads")
      .select("tags")
      .eq("organization_id", alvo.organizationId)
      .eq("id", alvo.leadId)
      .maybeSingle();
    if (eLeitura || !lead) {
      logger.error("[webhooks.recadastro] não foi possível ler as etiquetas do lead", {
        organizationId: alvo.organizationId,
        leadId: alvo.leadId,
        errorCode: eLeitura?.code,
      });
      return { adicionadas: [] };
    }
    const existentes = ((lead as { tags?: string[] | null }).tags ?? []).filter((t) => typeof t === "string");
    const { tags, adicionadas } = mesclarTags(existentes, alvo.tags);
    if (adicionadas.length === 0) return { adicionadas: [] };

    const { error: eGravar } = await admin
      .from("crm_leads")
      .update({ tags })
      .eq("organization_id", alvo.organizationId)
      .eq("id", alvo.leadId)
      .eq("status", "open");
    if (eGravar) {
      logger.error("[webhooks.recadastro] não foi possível gravar as etiquetas do lead", {
        organizationId: alvo.organizationId,
        leadId: alvo.leadId,
        errorCode: eGravar.code,
        errorMessage: eGravar.message,
      });
      return { adicionadas: [] };
    }

    const { error: eEvento } = await admin.rpc("emit_event", {
      p_event_type: "lead.tag_added",
      p_entity_kind: "crm_lead",
      p_entity_id: alvo.leadId,
      p_payload: { added_tags: adicionadas, tags, service_origin: null },
      p_metadata: { request_id: alvo.requestId, actor_type: "webhook_source", actor_id: alvo.sourceId, origin_proven: alvo.origemProvada },
      p_organization_id: alvo.organizationId,
    });
    if (eEvento) {
      logger.error("[webhooks.recadastro] emit_event lead.tag_added falhou", {
        organizationId: alvo.organizationId,
        leadId: alvo.leadId,
        errorMessage: eEvento.message,
      });
    }
    return { adicionadas };
  } catch (err) {
    logger.error("[webhooks.recadastro] etiquetas do recadastro falharam", {
      organizationId: alvo.organizationId,
      leadId: alvo.leadId,
      error: err instanceof Error ? err.message : "desconhecido",
    });
    return { adicionadas: [] };
  }
}

function valorVazio(valor: unknown): boolean {
  if (valor === null || valor === undefined) return true;
  if (typeof valor === "string") return valor.trim() === "";
  if (Array.isArray(valor)) return valor.length === 0;
  return false;
}

/**
 * Os campos que um RECADASTRO pode escrever no negócio aberto: só preenche o que está VAZIO.
 *
 * Caso real (CBEXS, Futuro 2027): a etapa 1 cria o negócio sem currículo; a etapa 2 manda currículo
 * e carta pelo mesmo e-mail e cai no recadastro, que só guardava os links na linha do tempo. A ficha
 * ficava sem o currículo, e a automação de "Currículo preenchido" não tinha o que ler.
 *
 * A régua, nesta ordem:
 * - só chave DECLARADA no funil e do NEGÓCIO (campo de escopo "contato" mora no contato, não aqui;
 *   o envio cru não espalha chave desconhecida no card);
 * - nunca campo de RASTREAMENTO: a origem do negócio é a do primeiro contato, e um recadastro
 *   vindo de outra campanha não a reescreve, nem quando ela está vazia;
 * - só onde o negócio está VAZIO e o envio trouxe valor. Nunca sobrescreve: o que o vendedor
 *   corrigiu à mão, ou o que o primeiro cadastro trouxe, fica.
 *
 * `recebidos` já vem ENCAIXADO no funil (rótulo do formulário → key do campo).
 */
export function camposVaziosParaPreencher(
  atuais: Record<string, unknown> | null | undefined,
  recebidos: Record<string, unknown>,
  funil: ReadonlyArray<{ key: string; grupo?: GrupoDeCampo | null; escopo?: "negocio" | "contato" | null }>,
): Record<string, unknown> {
  const declarados = new Map(funil.map((c) => [c.key, c]));
  const saida: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(recebidos)) {
    const campo = declarados.get(chave);
    if (!campo || campo.escopo === "contato" || grupoDoCampo(campo) === "rastreamento") continue;
    if (valorVazio(valor) || !valorVazio(atuais?.[chave])) continue;
    saida[chave] = valor;
  }
  return saida;
}
