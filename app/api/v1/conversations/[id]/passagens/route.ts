/**
 * GET /api/v1/conversations/[id]/passagens — o que a IA deixou para quem assume.
 *
 * ═══ Por que o client é o da SESSÃO, e nunca o admin ═══
 *
 * A linha de `passagens_de_atendimento` carrega o que a IA concluiu sobre uma
 * pessoa: o que ela quer, o que já foi tentado e as palavras dela. A policy da
 * tabela (migration 0291) exige TRÊS condições para ler — organização, papel
 * `agent`+ e `fn_can_view_conversation`. O service role bypassa RLS, então uma
 * leitura com admin entregaria o briefing de um atendimento que a política de
 * visibilidade da organização não deixa a pessoa nem abrir.
 *
 * É o defeito que a Central tem — ela lê os avisos com admin e entrega `body` a
 * qualquer `agent` —, e é por isso que o corpo do aviso ficou CURTO nesta
 * entrega. Ler aqui com admin desfaria aquilo pelo outro lado.
 *
 * O admin entra em UM lugar e só nele: o nome de quem assumiu
 * (`lib/users/nome-do-atendente.ts`), que fala com o endpoint admin do GoTrue —
 * o token do usuário recebe 403 `not_admin` lá, e o supabase-js **não lança**
 * nesse caso, então todo nome viria `null` em silêncio.
 *
 * ═══ Sem realtime, de propósito ═══
 *
 * `passagens_de_atendimento` não entra na publicação `supabase_realtime`. Abrir
 * um canal `postgres_changes` numa tabela fora da publicação é o defeito vivo de
 * `hooks/inbox/useConversationNotes.ts`: o canal assina, responde `SUBSCRIBED` e
 * não recebe nada — falha muda. A invalidação pega carona no realtime de
 * `conversations`, que JÁ está na publicação e JÁ muda quando a passagem
 * acontece (`bot_silenced_until`, `assigned_to_user_id`, `last_handoff_reason`).
 *
 * ═══ Read-only ⇒ sem audit ═══
 *
 * Mesma regra das rotas irmãs de leitura: `api_audit_log` registra MUTAÇÃO.
 *
 * As mensagens de erro passam por `traduzir()` por disciplina — `PASTAS_IGNORADAS`
 * do gate de i18n inclui `api`, então ninguém as cobra; elas são frase de
 * produto do mesmo jeito.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { foiAnonimizada } from "@/lib/escalacao/cartao-da-passagem";
import {
  ferramentasDoTurnoDaPassagem,
  JANELA_DO_TURNO_MS,
  lerEnviosDoTurno,
} from "@/lib/escalacao/envios-do-turno";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";

export const dynamic = "force-dynamic";

/**
 * Teto de linhas. Uma conversa com dezenas de passagens é patológica (cada uma
 * é um episódio inteiro de ida e volta), mas "patológica" não é "impossível": um
 * laço de automação já produziu volume assim neste produto. Sem teto, o cartão
 * mais caro da tela carregaria a tabela inteira daquela conversa.
 *
 * 20 e não 5: o fio mostra as antigas recolhidas, e cortar cedo demais faria a
 * primeira passagem de um atendimento longo sumir sem ninguém saber que sumiu.
 */
const TETO_DE_PASSAGENS = 20;

/**
 * Teto de rastros lidos por conversa. A passagem não guarda `job_id`: ela se
 * liga ao turno pelo horário (`ferramentasDoTurnoDaPassagem`).
 */
const TETO_DE_TRACOS = 20;

/** As colunas que a tela lê. Um literal só — o supabase-js infere a linha do TIPO da string. */
const COLUNAS =
  "id, origem, motivo_codigo, title, body, notes, content, tentativas, cliente_avisado, aviso_motivo_codigo, caso_id, criado_em, reconhecido_em, reconhecido_por";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_req: NextRequest, { params }: RouteParams): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "passagens_de_atendimento" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org } = authz;
  const { id } = await params;

  const supabase = await createClient();

  // A existência é confirmada ANTES: sem isto, uma conversa de outra organização
  // devolveria `[]` com 200, que se lê como "esta conversa não teve passagem
  // nenhuma" — e afirma a existência dela de graça.
  const { data: conversa } = await supabase
    .from("conversations")
    .select("id")
    .eq("id", id)
    .eq("organization_id", org.orgId)
    .maybeSingle();
  if (!conversa) return fail("not_found", t("Conversa não encontrada."), 404, { requestId });

  const { data, error } = await supabase
    .from("passagens_de_atendimento")
    .select(COLUNAS)
    .eq("conversation_id", id)
    .eq("organization_id", org.orgId)
    .order("criado_em", { ascending: true })
    .limit(TETO_DE_PASSAGENS);

  if (error) {
    logger.error("[passagens] leitura falhou", {
      conversation_id: id,
      organization_id: org.orgId,
      error: error.message,
      requestId,
    });
    return fail("internal_error", t("Não foi possível carregar o contexto da passagem."), 500, {
      requestId,
    });
  }

  const linhas = data ?? [];
  const nomes = await nomesDosAtendentes(linhas.map((l) => l.reconhecido_por));
  const tracos = await lerTracosDaConversa(
    supabase,
    id,
    org.orgId,
    linhas.filter((l) => !foiAnonimizada(l)).map((l) => l.criado_em),
  );
  // Teto cheio: antes do rastro mais antigo lido pode haver outros, e a passagem
  // anterior a ele seria ligada ao turno errado. Ela fica sem afirmação.
  const medidoDesde =
    tracos.length < TETO_DE_TRACOS ? -Infinity : Date.parse(tracos.at(-1)!.created_at);

  return ok(
    // `reconhecido_por` continua na linha mesmo sem nome: o dono é a VERDADE, o
    // nome é a cortesia. Cair para `null` aqui faria o cartão ler uma passagem
    // assumida como "devolvida ao automático".
    linhas.map((l) => {
      // Só o RESUMO sai daqui: o rastro cru traz erro livre de ferramenta, e a
      // leitura oficial dele (`/api/v1/ai/turn-traces`) exige `manager`.
      const envios = foiAnonimizada(l) || Date.parse(l.criado_em) < medidoDesde
        ? null
        : lerEnviosDoTurno(ferramentasDoTurnoDaPassagem(l.criado_em, tracos));
      return {
        ...l,
        ...(envios === null ? {} : { envios_do_turno: envios }),
        reconhecido_por_nome: nomes.get(l.reconhecido_por ?? "") ?? null,
      };
    }),
    { requestId },
  );
}

/**
 * Os rastros dos turnos reais (prévia não envia nada) desta conversa, pelo client
 * da sessão. Melhor esforço: se a leitura falhar, o cartão sai sem o filtro em
 * vez de não carregar.
 *
 * Só o período que pode ser de alguma das passagens (`criadasEm`, em ordem
 * cronológica); sem passagem, não há leitura.
 */
async function lerTracosDaConversa(
  supabase: Awaited<ReturnType<typeof createClient>>,
  conversationId: string,
  organizationId: string,
  criadasEm: string[],
): Promise<Array<{ created_at: string; ferramentas: unknown }>> {
  const primeira = criadasEm[0];
  const ultima = criadasEm.at(-1);
  if (!primeira || !ultima) return [];
  try {
    const { data, error } = await supabase
      .from("agent_turn_traces")
      .select("created_at, ferramentas")
      .eq("conversation_id", conversationId)
      .eq("organization_id", organizationId)
      .eq("is_dry_run", false)
      .gte("created_at", primeira)
      .lte("created_at", new Date(Date.parse(ultima) + JANELA_DO_TURNO_MS).toISOString())
      .order("created_at", { ascending: false })
      .limit(TETO_DE_TRACOS);
    if (error) {
      logger.warn("[passagens] rastro do turno indisponível", {
        conversation_id: conversationId,
        error: error.message,
      });
      return [];
    }
    return data ?? [];
  } catch {
    return [];
  }
}
