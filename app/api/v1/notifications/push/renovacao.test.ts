/**
 * PATCH /api/v1/notifications/push — o navegador trocou a inscrição e o service
 * worker avisa: a nova entra na MESMA empresa da antiga, só com linhas do próprio
 * usuário, e a antiga sai.
 *
 * Roda com: pnpm vitest run app/api/v1/notifications/push/renovacao.test.ts
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const NOVA = "https://fcm.googleapis.com/fcm/send/nova";
const ANTIGA = "https://fcm.googleapis.com/fcm/send/antiga";

type Linha = { endpoint: string; user_id: string; organization_id: string; p256dh?: string };
const estado = vi.hoisted(() => ({
  linhas: [] as Linha[],
  vapid: true,
  audit: vi.fn(),
  suporte: vi.fn(async (): Promise<Response | null> => null),
  papel: vi.fn(),
  erroAoApagar: null as { message: string } | null,
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: estado.suporte }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: estado.papel }));
vi.mock("@/lib/audit", () => ({ audit: estado.audit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/notifications/vapid", () => ({ vapidPronto: () => estado.vapid, vapidPublica: () => "pub" }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const filtros: Array<[string, unknown]> = [];
      const casa = (l: Linha) => filtros.every(([c, v]) => l[c as keyof Linha] === v);
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => {
          filtros.push([c, v]);
          return q;
        },
        maybeSingle: async () => ({ data: estado.linhas.find(casa) ?? null, error: null }),
        upsert: async (nova: Linha) => {
          estado.linhas = [...estado.linhas.filter((l) => l.endpoint !== nova.endpoint), nova];
          return { error: null };
        },
        delete: () => q,
        then: (resolver: (r: { error: unknown }) => unknown) => {
          if (!estado.erroAoApagar) estado.linhas = estado.linhas.filter((l) => !casa(l));
          return resolver({ error: estado.erroAoApagar });
        },
      };
      return q;
    },
  }),
}));

import { PATCH } from "./route";

const corpo = { endpoint: NOVA, keys: { p256dh: "k2", auth: "a2" }, endpoint_antigo: ANTIGA };
const renovar = (dados: unknown) =>
  PATCH(
    new NextRequest("http://localhost/api/v1/notifications/push", {
      method: "PATCH",
      body: typeof dados === "string" ? dados : JSON.stringify(dados),
    }),
  );
const daNova = () => estado.linhas.find((l) => l.endpoint === NOVA);

beforeEach(() => {
  estado.linhas = [];
  estado.vapid = true;
  estado.erroAoApagar = null;
  estado.audit.mockReset();
  estado.suporte.mockReset().mockResolvedValue(null);
  estado.papel.mockReset().mockResolvedValue({
    ok: true,
    user: { id: "u-ana", idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  });
});

describe("PATCH: renovação da inscrição pelo navegador", () => {
  it("a nova entra na empresa da antiga (não na aberta agora) e a antiga sai", async () => {
    estado.linhas = [{ endpoint: ANTIGA, user_id: "u-ana", organization_id: OUTRA_ORG }];
    expect((await renovar(corpo)).status).toBe(200);
    expect(estado.linhas).toHaveLength(1);
    expect(daNova()).toMatchObject({ user_id: "u-ana", organization_id: OUTRA_ORG, p256dh: "k2" });
  });

  it("inscrição antiga de OUTRO usuário: não herda a empresa e não apaga nada dele", async () => {
    const alheia = { endpoint: ANTIGA, user_id: "u-bia", organization_id: OUTRA_ORG };
    estado.linhas = [alheia];
    expect((await renovar(corpo)).status).toBe(200);
    expect(daNova()).toMatchObject({ user_id: "u-ana", organization_id: ORG });
    expect(estado.linhas).toContainEqual(alheia);
  });

  it("sem a antiga, mantém a empresa de quem já estava inscrito com o endpoint novo", async () => {
    estado.linhas = [{ endpoint: NOVA, user_id: "u-ana", organization_id: OUTRA_ORG }];
    expect((await renovar({ endpoint: NOVA, keys: corpo.keys })).status).toBe(200);
    expect(daNova()).toMatchObject({ organization_id: OUTRA_ORG, p256dh: "k2" });
  });

  it("mesmo endpoint nos dois campos (só as chaves mudaram): grava e não apaga", async () => {
    estado.linhas = [{ endpoint: NOVA, user_id: "u-ana", organization_id: ORG }];
    expect((await renovar({ ...corpo, endpoint_antigo: NOVA })).status).toBe(200);
    expect(daNova()).toMatchObject({ p256dh: "k2" });
  });

  it("falha ao apagar a antiga não derruba a renovação", async () => {
    estado.linhas = [{ endpoint: ANTIGA, user_id: "u-ana", organization_id: ORG }];
    estado.erroAoApagar = { message: "x" };
    expect((await renovar(corpo)).status).toBe(200);
    expect(daNova()).toBeTruthy();
  });

  it("audita a renovação sem endpoint nem chaves", async () => {
    await renovar(corpo);
    expect(estado.audit).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG, metadata: { channel: "web_push", motivo: "renovacao" } }),
    );
    expect(JSON.stringify(estado.audit.mock.calls)).not.toMatch(/fcm\.googleapis|"k2"|"a2"/);
  });

  it.each([
    ["serviço de push desconhecido", { ...corpo, endpoint: "https://fcm.googleapis.com.evil.tld/x" }, 422],
    ["chave grande demais", { ...corpo, keys: { p256dh: "x".repeat(129), auth: "a" } }, 422],
    ["JSON inválido", "{nao e json", 400],
    ["corpo acima de 8 KB", { ...corpo, lixo: "x".repeat(9 * 1024) }, 413],
  ])("%s: recusa e não grava", async (_nome, dados, status) => {
    expect((await renovar(dados)).status).toBe(status);
    expect(estado.linhas).toEqual([]);
  });

  it("sem sessão, em sessão de suporte ou sem VAPID: recusa e não grava", async () => {
    estado.papel.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await renovar(corpo)).status).toBe(401);
    estado.suporte.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await renovar(corpo)).status).toBe(403);
    estado.vapid = false;
    expect((await renovar(corpo)).status).toBe(503);
    expect(estado.linhas).toEqual([]);
  });
});
