/**
 * POST /api/v1/notifications/push/test — o aviso de teste vai SÓ aos aparelhos
 * da pessoa da sessão (o funil real roda; só o `web-push` e o banco são dublês).
 *
 * Roda com: npx vitest run app/api/v1/notifications/push/test/route.test.ts
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";

const estado = vi.hoisted(() => ({
  vapid: true,
  enviados: [] as Array<{ endpoint: string; body: string }>,
  audit: vi.fn(),
  limite: { allowed: true },
  tabelas: {} as Record<string, Array<Record<string, unknown>>>,
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    user: { id: "u-ana", idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  })),
}));
vi.mock("@/lib/audit", () => ({ audit: estado.audit }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn(async () => estado.limite) }));
vi.mock("@/lib/notifications/vapid", () => ({
  vapidPronto: () => estado.vapid,
  vapidPublica: () => "pub",
  vapidSubject: async () => "mailto:a@b.c",
}));
vi.mock("@/lib/notifications/tela-bloqueada", async (orig) => ({
  ...(await orig<typeof import("@/lib/notifications/tela-bloqueada")>()),
  lerTelaBloqueada: async () => ({ modo: "tudo", idioma: "pt-BR" }),
}));
vi.mock("@/lib/env", () => ({ env: { VAPID_PRIVATE_KEY: "priv" } }));
vi.mock("web-push", () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: vi.fn(async (sub: { endpoint: string }, body: string) => {
      estado.enviados.push({ endpoint: sub.endpoint, body });
    }),
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const filtros: Array<[string, unknown]> = [];
      const q = {
        select: () => q,
        delete: () => q,
        eq: (c: string, v: unknown) => {
          filtros.push([c, v]);
          return q;
        },
        is: () => q,
        then: (ok: (v: unknown) => unknown) =>
          ok({
            data: (estado.tabelas[tabela] ?? []).filter((l) => filtros.every(([c, v]) => l[c] === v)),
            error: null,
          }),
      };
      return q;
    },
  }),
}));

import { POST } from "./route";

beforeEach(() => {
  estado.vapid = true;
  estado.enviados = [];
  estado.audit.mockReset();
  estado.limite = { allowed: true };
  estado.tabelas = {
    user_organizations: [
      { organization_id: ORG, user_id: "u-ana", role: "agent", revoked_at: null },
      { organization_id: ORG, user_id: "u-bia", role: "agent", revoked_at: null },
    ],
    push_subscriptions: [
      { id: "1", organization_id: ORG, user_id: "u-ana", endpoint: "https://fcm.googleapis.com/fcm/send/ana-1", p256dh: "k", auth: "a" },
      { id: "2", organization_id: ORG, user_id: "u-ana", endpoint: "https://fcm.googleapis.com/fcm/send/ana-2", p256dh: "k", auth: "a" },
      { id: "3", organization_id: ORG, user_id: "u-bia", endpoint: "https://fcm.googleapis.com/fcm/send/bia-1", p256dh: "k", auth: "a" },
      { id: "4", organization_id: "outra-org", user_id: "u-ana", endpoint: "https://fcm.googleapis.com/fcm/send/ana-outra", p256dh: "k", auth: "a" },
    ],
  };
});

describe("POST /api/v1/notifications/push/test", () => {
  it("envia só aos aparelhos de quem está na sessão, na organização da sessão", async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { sent: number } }).data.sent).toBe(2);
    expect(estado.enviados.map((e) => e.endpoint).sort()).toEqual([
      "https://fcm.googleapis.com/fcm/send/ana-1",
      "https://fcm.googleapis.com/fcm/send/ana-2",
    ]);
    expect(estado.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "notification_prefs.push_test_sent",
        actorUserId: "u-ana",
        organizationId: ORG,
        metadata: { channel: "web_push", enviados: 2 },
      }),
    );
  });

  it("sem aparelho inscrito: 200 com sent 0 e nada enviado", async () => {
    estado.tabelas.push_subscriptions = [];
    const res = await POST();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { sent: number } }).data.sent).toBe(0);
    expect(estado.enviados).toEqual([]);
  });

  it("sem VAPID: 503 com mensagem clara, nada enviado, sem auditoria", async () => {
    estado.vapid = false;
    const res = await POST();
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("unavailable");
    expect(body.error.message).toMatch(/não estão configurados/);
    expect(estado.enviados).toEqual([]);
    expect(estado.audit).not.toHaveBeenCalled();
  });

  it("acima do limite: 429 com Retry-After, nada enviado", async () => {
    estado.limite = { allowed: false };
    const res = await POST();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(estado.enviados).toEqual([]);
    expect(estado.audit).not.toHaveBeenCalled();
  });
});
