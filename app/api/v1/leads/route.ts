import { requireSupportWrite } from "@/lib/impersonate/support";
import { recortarLinhaDaResposta } from "@/lib/campos/resposta-recortada";
import { leitorDoAtor } from "@/lib/campos/recorte-por-papel";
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
import { criadorNoModoOwn } from "@/lib/leads/dono-no-modo-own";
import {
  AVISO_NEGOCIO_ABERTO_EXISTENTE,
  negocioAbertoExistente,
} from "@/lib/leads/negocio-aberto-duplicado";
import { createLeadSchema, validateRequest, type CreateLeadInput } from "@/lib/schemas";
import { createAdminClient } from "@/lib/supabase/admin";

import { createLeadHandler } from "./_handler";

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
    (input.owner_user_id == null || input.owner_user_id === authz.actor.id) &&
    input.owner_agent_id == null
  ) {
    // A regra inteira (modo, carteira de colega, quem não recebe) é a mesma da importação e da
    // retomada: `lib/leads/dono-no-modo-own.ts`.
    try {
      const criador = await criadorNoModoOwn(createAdminClient(), {
        organizationId: authz.organizationId,
        userId: authz.actor.id,
        papel: authz.actor.role,
        requestId,
        idioma: authz.idioma,
      });
      // `null` explícito continua sendo pedido de criar sem dono, que a visibilidade recusa (403).
      const semMencionarDono = input.owner_user_id === undefined && input.owner_agent_id === undefined;
      // Pedir a si mesmo de responsável é o mesmo pedido que não dizer ninguém: confere a carteira também.
      if (criador && (semMencionarDono || input.owner_user_id != null || criador.naoRecebe)) {
        input = { ...input, owner_user_id: await criador.donoPara(input.contact_id) };
      }
    } catch (err) {
      if (err instanceof ApiError) return fail(err.code, err.message, err.status, { requestId });
      throw err;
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
