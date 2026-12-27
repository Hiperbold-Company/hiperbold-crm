import webpush from "web-push";

import { roleAtLeast, type Role } from "@/lib/auth/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";
import { env } from "@/lib/env";
import { endpointDePushPermitido } from "./endpoint-de-push";
import { vapidPronto, vapidPublica, vapidSubject } from "./vapid";
import { ehServicoDePushConhecido } from "./servicos-de-push";
import type { PushPayload } from "./push_payload";
import type { NotifyCategory } from "./prefs";
import { lerPushPorCategoria } from "./push-por-categoria";
import { lerTelaBloqueada, redigirParaATelaBloqueada } from "./tela-bloqueada";

type Admin = ReturnType<typeof createAdminClient>;

export type PushSubRow = {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

type Inscricao = PushSubRow & { user_id: string };

const NADA = { sent: 0, gone: 0 } as const;

/**
 * Quem tem vínculo ativo na organização — e, com `papelMinimo`, o papel que o
 * alcança. `null` quando a leitura falha: ninguém recebe.
 */
async function membrosAtivos(
  admin: Admin,
  organizationId: string,
  papelMinimo?: Role,
): Promise<Set<string> | null> {
  const { data, error } = await admin
    .from("user_organizations")
    .select("user_id, role")
    .eq("organization_id", organizationId)
    .is("revoked_at", null);
  if (error) {
    logger.warn("push_membros_ativos_falhou", { detail: error.message });
    return null;
  }
  const membros = (data ?? []) as Array<{ user_id: string; role: string | null }>;
  return new Set(
    membros.filter((m) => !papelMinimo || roleAtLeast(m.role, papelMinimo)).map((m) => m.user_id),
  );
}

/**
 * De `membros`, quem lê este aviso na Central. Quem decide é a policy da tabela, avaliada como cada pessoa por
 * `fn_quem_alcanca_o_aviso` (migration 1316) — a regra não é repetida aqui. Sem resposta do banco, só gerente ou
 * acima recebe: o aviso leva nome de cliente, e o atendente pode não ser o dele.
 */
async function quemAlcancaOAviso(
  admin: Admin,
  organizationId: string,
  avisoId: string,
  membros: ReadonlySet<string>,
): Promise<Set<string>> {
  const { data, error } = await admin.rpc("fn_quem_alcanca_o_aviso", {
    p_org: organizationId,
    p_aviso: avisoId,
    p_usuarios: [...membros],
  });
  if (error || !Array.isArray(data)) {
    logger.warn("push_alcance_do_aviso_falhou", {
      organization_id: organizationId,
      item_id: avisoId,
      detail: error?.message ?? "resposta sem lista",
    });
    const gestores = await membrosAtivos(admin, organizationId, "manager");
    return new Set([...membros].filter((id) => gestores?.has(id)));
  }
  return new Set(data as string[]);
}

/**
 * Quem DESLIGOU o push desta categoria (`push_por_categoria` no metadata da
 * pessoa, `./push-por-categoria.ts`). Uma leitura por pessoa distinta. Leitura
 * que falha conta como ligada: perder um aviso por falha de leitura é pior que
 * um aviso a mais.
 */
async function quemDesligouACategoria(
  admin: Admin,
  userIds: ReadonlyArray<string>,
  categoria: NotifyCategory,
): Promise<Set<string>> {
  const desligaram = new Set<string>();
  await Promise.all(
    [...new Set(userIds)].map(async (userId) => {
      try {
        const { data, error } = await admin.auth.admin.getUserById(userId);
        if (error) {
          logger.warn("push_preferencia_da_categoria_falhou", { categoria, detail: error.message });
          return;
        }
        if (lerPushPorCategoria(data.user?.user_metadata)[categoria] === false) desligaram.add(userId);
      } catch (err) {
        logger.warn("push_preferencia_da_categoria_falhou", {
          categoria,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }),
  );
  return desligaram;
}

/**
 * O FUNIL: todo push do produto sai daqui, e só daqui (vigiado por
 * `tests/unit/push-sai-so-pelo-funil.test.ts`). Só sai para inscrições de quem
 * tem vínculo ativo na organização (e o papel mínimo, quando pedido), e só para
 * serviço de push conhecido (`servicos-de-push.ts`). A regra de host mora no
 * envio, não só na rota de inscrição: vale para toda linha gravada, qualquer
 * que seja a origem. O conteúdo segue a opção da empresa sobre o que aparece
 * com a tela bloqueada (`./tela-bloqueada.ts`). Inscrição morta (404/410) é
 * apagada. Com `categoria`, quem desligou o push dela não recebe.
 */
async function enviarAsInscricoes(
  admin: Admin,
  organizationId: string,
  inscricoes: Inscricao[],
  payload: PushPayload,
  papelMinimo?: Role,
  categoria?: NotifyCategory,
  avisoDaCentral?: string,
): Promise<{ sent: number; gone: number }> {
  // `endpointDePushPermitido` (Hiperbold, D-097): além do host conhecido, só
  // https na porta padrão e sem credencial na URL — vale para linha antiga também.
  const conhecidas = inscricoes.filter(
    (i) => ehServicoDePushConhecido(i.endpoint) && endpointDePushPermitido(i.endpoint),
  );
  if (conhecidas.length === 0) return NADA;
  const membros = await membrosAtivos(admin, organizationId, papelMinimo);
  if (!membros) return NADA;
  let rows = conhecidas.filter((i) => membros.has(i.user_id));
  if (rows.length === 0) return NADA;
  if (avisoDaCentral) {
    const alcancam = await quemAlcancaOAviso(
      admin,
      organizationId,
      avisoDaCentral,
      new Set(rows.map((r) => r.user_id)),
    );
    rows = rows.filter((r) => alcancam.has(r.user_id));
    if (rows.length === 0) return NADA;
  }
  if (categoria) {
    const desligaram = await quemDesligouACategoria(
      admin,
      rows.map((r) => r.user_id),
      categoria,
    );
    rows = rows.filter((r) => !desligaram.has(r.user_id));
    if (rows.length === 0) return NADA;
  }

  const { modo, idioma } = await lerTelaBloqueada(admin, organizationId);
  const body = JSON.stringify(redigirParaATelaBloqueada(payload, modo, idioma));

  webpush.setVapidDetails(await vapidSubject(), vapidPublica()!, env.VAPID_PRIVATE_KEY.trim());

  let sent = 0;
  let gone = 0;

  await Promise.all(
    rows.map(async (row) => {
      try {
        await webpush.sendNotification(
          { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
          body,
        );
        sent += 1;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          gone += 1;
          await admin
            .from("push_subscriptions")
            .delete()
            .eq("id", row.id)
            .eq("organization_id", organizationId);
          return;
        }
        logger.warn("web_push_send_failed", { status: status ?? 0 });
      }
    }),
  );

  return { sent, gone };
}

export type DestinoDoPush = {
  soUsuario?: string;
  papelMinimo?: Role;
  /** A categoria do aviso: quem desligou o push dela não recebe. Ausente = sai para todos. */
  categoria?: NotifyCategory;
  /** O aviso da Central (`agent_inbox_items.id`) que originou o push: só recebe quem o lê na Central. */
  avisoDaCentral?: string;
};

/** Push às inscrições da organização — ou só às de `soUsuario`, e só a quem alcança `papelMinimo`. */
export async function enviarPushDaOrg(
  organizationId: string,
  payload: PushPayload,
  quem: DestinoDoPush = {},
  admin: Admin = createAdminClient(),
): Promise<{ sent: number; gone: number }> {
  if (!vapidPronto()) return NADA;

  let query = admin
    .from("push_subscriptions")
    .select("id, user_id, endpoint, p256dh, auth")
    .eq("organization_id", organizationId);
  if (quem.soUsuario) query = query.eq("user_id", quem.soUsuario);
  const { data, error } = await query;
  if (error) {
    logger.warn("push_subscriptions_list_failed", { detail: error.message });
    return NADA;
  }
  return enviarAsInscricoes(
    admin,
    organizationId,
    (data ?? []) as Inscricao[],
    payload,
    quem.papelMinimo,
    quem.categoria,
    quem.avisoDaCentral,
  );
}

export async function enviarPushAoUsuario(
  organizationId: string,
  userId: string,
  payload: PushPayload,
  categoria?: NotifyCategory,
): Promise<{ sent: number; gone: number }> {
  return enviarPushDaOrg(organizationId, payload, { soUsuario: userId, categoria });
}

/**
 * Push de mensagem recebida: só às inscrições de quem PODE VER a conversa.
 *
 * Quem decide é `fn_can_view_conversation` (a RLS de `conversations`), avaliada
 * para cada inscrito por `fn_push_inscricoes_que_veem_a_conversa` — a regra não
 * é repetida aqui. Falha na leitura não envia a ninguém.
 *
 * `soUsuarios` é a lista de quem DEVE ser avisado (`./destinatarios-da-mensagem.ts`);
 * ela só estreita o conjunto, nunca alarga além de quem pode ver.
 *
 * `categoria` vem por último para não deslocar o `admin` que os testes passam
 * na quinta posição; quem não tem `admin` próprio passa `undefined` ali.
 */
export async function enviarPushAQuemVeAConversa(
  organizationId: string,
  conversationId: string,
  payload: PushPayload,
  soUsuarios?: ReadonlyArray<string>,
  admin: Admin = createAdminClient(),
  categoria?: NotifyCategory,
): Promise<{ sent: number; gone: number }> {
  if (!vapidPronto() || soUsuarios?.length === 0) return NADA;
  const { data, error } = await admin.rpc("fn_push_inscricoes_que_veem_a_conversa", {
    p_org: organizationId,
    p_conversation: conversationId,
  });
  if (error) {
    logger.warn("push_subscriptions_visible_list_failed", { detail: error.message });
    return NADA;
  }
  // O admin client não é tipado pelo schema: a forma vem de `lib/database.types.ts`.
  const visiveis: Inscricao[] = data ?? [];
  const linhas = visiveis.filter((l) => !soUsuarios || soUsuarios.includes(l.user_id));
  return enviarAsInscricoes(admin, organizationId, linhas, payload, undefined, categoria);
}
