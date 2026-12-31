import { requireSupportWrite } from "@/lib/impersonate/support";
import { recortarLinhaDaResposta } from "@/lib/campos/resposta-recortada";
import { leitorDoAtor } from "@/lib/campos/recorte-por-papel";
import { carteiraDoContato } from "@/lib/carteira/dono";
import { MOTIVO_DA_RECUSA, recusaNegocioNaCarteiraDeOutro } from "@/lib/carteira/negocio-novo";
import { traduzir } from "@/lib/i18n/dicionario";
/**
 * POST /api/v1/leads — create lead (handler em ./_handler.ts).
 *
 * Sessão de navegador OU token de servidor (`dsk_…` com `role:agent`+ e
 * `mcp:write`), a mesma dualidade de `PATCH /api/v1/leads/[id]`. A org nunca vem
 * do corpo: no ramo do token ela sai da linha do token (`lib/api/auth-dual.ts`).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { ok, fail } from "@/lib/api/wrappers";
import { autorizarAdministracao } from "@/lib/api/auth-dual-admin";
import { somenteOProprio, type VisibilityMode } from "@/lib/auth/types";
import {
  AVISO_NEGOCIO_ABERTO_EXISTENTE,
  negocioAbertoExistente,
} from "@/lib/leads/negocio-aberto-duplicado";
import { createLeadSchema, validateRequest, type CreateLeadInput } from "@/lib/schemas";
import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";

import { createLeadHandler } from "./_handler";
import { EU_NAO_RECEBO_NEGOCIO, naoRecebeAtendimento } from "@/lib/team/recebe-atendimento";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  // spec 13 §4: escrita é agent+ (viewer é read-only).
  const authz = await autorizarAdministracao(req, {
    requestId,
    resource: "crm_leads",
    role: "agent",
    escrita: true,
    comDono: true,
  });
  if (!authz.ok) return authz.response;

  let input;
  try {
    input = await validateRequest(createLeadSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

  // ─── NO "SÓ OS SEUS", O QUE O ATENDENTE CRIA É DELE (issue #2547) ──────────
  //
  // Em `visibility_mode = 'own'` a policy de `crm_leads` só deixa o Atendente
  // gravar o negócio que ele enxergaria depois — o que tem ELE de responsável.
  // O "Novo Lead" não manda responsável, então a criação era recusada (500, e
  // 403 explicado desde o #2556). Decisão do mantenedor (opção A): sem
  // responsável no corpo, o responsável é o próprio Atendente. Ele passa pela
  // mesma régua de atribuição de quem manda o campo (`ownerPatchOrThrow`:
  // membro ativo, `owner_kind`, `assigned_at`).
  //
  // Só quando o corpo NÃO menciona dono: `owner_user_id: null` explícito ou um
  // colega de responsável continuam sendo pedidos que a regra recusa (403).
  // Gerente e admin enxergam a organização inteira e criam como sempre. O modo
  // vem da org do cookie validado, nunca do corpo — admin client, como em
  // `app/app/layout.tsx`. Hiperbold: vale só para a SESSÃO; o token `dsk_` cria como antes.
  if (
    authz.via === "session" &&
    authz.actor.type === "user" &&
    authz.actor.role === "agent" &&
    input.owner_user_id == null &&
    input.owner_agent_id == null
  ) {
    // Um client só para as duas leituras do modo/carteira (service-role: RLS
    // não segura nada aqui, então `organization_id` junto em todo `.eq`).
    const admin = createAdminClient();
    const { data: orgRow, error: orgErr } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", authz.organizationId)
      .maybeSingle();
    // Leitura do modo falhou: segue SEM o padrão e registra. Seguir não amplia
    // acesso (a RLS de `crm_leads` lê o mesmo modo e decide); derrubar a criação
    // criaria uma falha nova nos modos em que ela daria certo — as leituras
    // vizinhas deste fluxo (moeda, origem) também degradam em vez de falhar.
    if (orgErr) {
      logger.error("leads.create: leitura do modo de visibilidade falhou; segue sem responsável padrão", {
        requestId,
        orgId: authz.organizationId,
        error: orgErr.message,
      });
    }
    const modo = (orgRow?.settings as { visibility_mode?: VisibilityMode } | null)?.visibility_mode;
    // `modo === "own"` estava escrito à mão aqui, na tela do Inbox e no catálogo
    // de recursos — três cópias da MESMA pergunta. Agora ela é um predicado só
    // (`somenteOProprio`), e a #3479 é o que acontece quando uma das cópias fica
    // para trás: no negócio o criador vira responsável, na conversa não.
    const naoRecebe = somenteOProprio(modo) && (await naoRecebeAtendimento(admin, authz.organizationId, authz.actor.id));
    // `null` explícito continua sendo pedido de criar sem dono, que a visibilidade recusa (403).
    const semMencionarDono = input.owner_user_id === undefined && input.owner_agent_id === undefined;
    if (somenteOProprio(modo) && (semMencionarDono || naoRecebe)) {
      // ─── CARTEIRA DE OUTRO VENDEDOR (issue #2591, regra 4) ─────────────────
      //
      // O padrão do #2547 acima dá o negócio a quem o criou — mas isso só é
      // justo enquanto ninguém é o DONO do cliente. Com o contato na carteira
      // de outro vendedor, o que o Atendente acabou de fazer foi riscar um
      // cliente do colega sem ninguém avisar. A issue decide: com carteira de
      // outro vendedor o negócio recusa com o motivo (403 explicado, molde do
      // #2556) em vez de nascer silenciosamente no nome errado.
      //
      // O dono que NÃO conta (viewer, revogado, de outra org) passa como
      // `donoDaCarteira: null` — aí nada muda, que é o padrão.
      const carteira = await carteiraDoContato(admin, authz.organizationId, input.contact_id);
      if (
        recusaNegocioNaCarteiraDeOutro({
          modo,
          criadorId: authz.actor.id,
          donoDaCarteira: carteira.qualificado ? carteira.dono : null,
        })
      ) {
        return fail("carteira_de_outro_vendedor", traduzir(MOTIVO_DA_RECUSA, authz.idioma ?? "pt-BR"), 403, {
          requestId,
        });
      }
      // Quem não recebe atendimento não vira o dono, e sem dono ele não enxergaria o negócio (migration 1322).
      if (naoRecebe) {
        return fail("validation_failed", traduzir(EU_NAO_RECEBO_NEGOCIO, authz.idioma ?? "pt-BR"), 422, { requestId });
      }
      input = { ...input, owner_user_id: authz.actor.id };
    }
  }

  const supabase = authz.supabase;

  // ─── AVISO DE NEGÓCIO ABERTO DUPLICADO (issue #1751) ───────────────────────
  //
  // Antes do INSERT, porque o aviso descreve o mundo em que a pessoa pediu a
  // criação — consultado depois, o negócio NOVO entraria na própria contagem.
  //
  // A consulta nunca recusa: a migration 0256 decidiu que um cliente PODE ter
  // dois negócios abertos, então o segundo nasce e a resposta traz
  // `meta.avisos: ["negocio_aberto_existente"]` com o negócio que já existe,
  // para a tela mostrar o aviso com link. Sem contato não há o que perguntar —
  // lead órfão é caminho legítimo (#852).
  const negocioExistente = input.contact_id
    ? await negocioAbertoExistente(supabase, {
        organizationId: authz.organizationId,
        contactId: input.contact_id,
        pipelineId: input.pipeline_id,
      })
    : null;

  const avisos: string[] = negocioExistente ? [AVISO_NEGOCIO_ABERTO_EXISTENTE] : [];
  try {
    const lead = await createLeadHandler(
      supabase,
      {
        organization_id: authz.organizationId,
        actor: authz.actor,
        requestId,
        idioma: authz.idioma,
        avisos,
      },
      {
        ...(input as CreateLeadInput),
        // Só a sessão de pessoa é "a tela": token, MCP e integrações não marcam.
        via_tela: authz.via === "session" && authz.actor.type === "user",
      },
    );
    // 1015: a resposta segue o recorte do GET (campo não público só para administrador).
    const recortado = await recortarLinhaDaResposta(
      supabase,
      authz.organizationId,
      lead,
      leitorDoAtor(authz.actor),
      requestId,
    );
    if (!recortado.ok) return recortado.resposta;
    return ok(recortado.linha, {
      requestId,
      status: 201,
      // `meta` só quando há aviso: uma resposta sem `meta` continua sem
      // `meta`, e o que muda é acrescentar, nunca esconder.
      ...(avisos.length > 0
        ? {
            meta: {
              avisos,
              ...(negocioExistente ? { negocio_aberto_existente: negocioExistente } : {}),
            },
          }
        : {}),
    });
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, { requestId });
    }
    throw err;
  }
}
