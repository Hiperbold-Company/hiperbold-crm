// @vitest-environment node
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * E27 — registro dos e-mails enviados (`email_send_log`). Mocka só as fronteiras: os dois
 * provedores de e-mail, a configuração, o banco (admin client) e a sessão. O roteador, o
 * registro, a poda e a rota são o código real.
 */
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";

const estado = vi.hoisted(() => ({
  smtp: { ok: true, error: undefined as string | undefined },
  insercoes: [] as Record<string, unknown>[][],
  erroDoInsert: null as { message: string } | null,
  insertLanca: false,
  ehAdmin: true,
  contagens: [] as Array<{ status: string; desde: string }>,
  linhas: [] as unknown[],
}));

vi.mock("@/lib/email/config", () => ({
  getSmtpConfig: async () => ({ host: "smtp.x", port: 587, fromEmail: "a@b.c" }),
}));
vi.mock("@/lib/email/smtp", () => ({
  isSmtpConfigured: () => true,
  sendEmail: vi.fn(async () =>
    estado.smtp.ok ? { ok: true, id: "m1" } : { ok: false, error: estado.smtp.error ?? "send_failed" },
  ),
}));
vi.mock("@/lib/email/resend", () => ({ isEmailConfigured: async () => false, sendEmail: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const consulta: Record<string, unknown> = {};
    consulta.select = () => consulta;
    consulta.eq = () => consulta;
    consulta.is = () => consulta;
    consulta.maybeSingle = async () => ({
      data: estado.ehAdmin ? { user_id: ADMIN_ID, scope: "full", mfa_required: false, revoked_at: null } : null,
      error: null,
    });
    return {
      auth: { getUser: async () => ({ data: { user: { id: ADMIN_ID, factors: [] } } }) },
      from: () => consulta,
    };
  },
}));
vi.mock("@/lib/auth/server", () => ({ mfaEmDividaEstrita: vi.fn(async () => false) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      expect(tabela).toBe("email_send_log");
      const filtros: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      q.insert = async (linhas: Record<string, unknown>[]) => {
        if (estado.insertLanca) throw new Error("banco fora do ar");
        estado.insercoes.push(linhas);
        return { error: estado.erroDoInsert };
      };
      q.select = (_c: string, opts?: { head?: boolean }) => {
        filtros.head = opts?.head;
        return q;
      };
      q.eq = (_c: string, v: string) => {
        filtros.status = v;
        return q;
      };
      q.gte = async (_c: string, v: string) => {
        estado.contagens.push({ status: String(filtros.status), desde: v });
        return { count: filtros.status === "falhou" ? 2 : 5, error: null };
      };
      const lista: Record<string, unknown> = {
        order: () => lista,
        limit: () => lista,
        or: () => lista,
        then: (res: (v: unknown) => unknown) => res({ data: estado.linhas, error: null }),
      };
      q.order = () => lista;
      return q;
    },
  }),
}));

import { sendEmail } from "@/lib/email/roteador";
import { mascararDestinatario } from "@/lib/email/log-de-envio";
import { podarLogDeEmailVencido } from "@/lib/email/log-de-envio-retencao";
import { GET } from "@/app/api/v1/admin/email-log/route";

const drenar = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  estado.smtp = { ok: true, error: undefined };
  estado.insercoes = [];
  estado.erroDoInsert = null;
  estado.insertLanca = false;
  estado.ehAdmin = true;
  estado.contagens = [];
  estado.linhas = [];
});
afterEach(() => vi.useRealTimers());

describe("envio grava o log", () => {
  it("grava o destinatário mascarado, sem endereço completo nem corpo", async () => {
    const r = await sendEmail({
      to: "maria.silva@empresa.com",
      subject: "Assunto secreto",
      html: "<p>corpo secreto</p>",
      organizationId: ORG_ID,
      kind: "convite",
    });
    await drenar();
    expect(r.ok).toBe(true);
    expect(estado.insercoes).toHaveLength(1);
    const linha = estado.insercoes[0]![0]!;
    expect(linha).toMatchObject({
      organization_id: ORG_ID,
      kind: "convite",
      to_masked: "m***@empresa.com",
      status: "enviado",
      error_code: null,
      provider: "smtp",
    });
    const texto = JSON.stringify(estado.insercoes);
    expect(texto).not.toContain("maria.silva");
    expect(texto).not.toContain("corpo secreto");
    expect(texto).not.toContain("Assunto secreto");
  });

  it("e-mail da instalação (sem empresa) grava organization_id null e tipo 'outro'", async () => {
    await sendEmail({ to: "x@y.com", subject: "s", html: "h" });
    await drenar();
    expect(estado.insercoes[0]![0]).toMatchObject({ organization_id: null, kind: "outro" });
  });

  it("falha do provedor grava status falhou com o código do erro", async () => {
    estado.smtp = { ok: false, error: "sender_rejected" };
    const r = await sendEmail({ to: "x@y.com", subject: "s", html: "h" });
    await drenar();
    expect(r.ok).toBe(false);
    expect(estado.insercoes[0]![0]).toMatchObject({ status: "falhou", error_code: "sender_rejected" });
  });

  it("falha ao gravar o log (erro ou exceção) nunca impede nem altera o envio", async () => {
    estado.erroDoInsert = { message: "boom" };
    expect((await sendEmail({ to: "x@y.com", subject: "s", html: "h" })).ok).toBe(true);
    estado.erroDoInsert = null;
    estado.insertLanca = true;
    const r = await sendEmail({ to: "x@y.com", subject: "s", html: "h" });
    await drenar();
    expect(r).toMatchObject({ ok: true, id: "m1", via: "smtp" });
  });

  it("mascara cada destinatário de uma lista", () => {
    expect(mascararDestinatario("ab@c.com")).toBe("a***@c.com");
  });
});

describe("GET /api/v1/admin/email-log", () => {
  it("só platform admin: quem não é recebe recusa e nada é lido", async () => {
    estado.ehAdmin = false;
    const res = await GET(new NextRequest("http://x/api/v1/admin/email-log"));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(estado.contagens).toHaveLength(0);
  });

  it("KPIs contam as janelas de 7 e de 30 dias, enviados e falhas", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
    const res = await GET(new NextRequest("http://x/api/v1/admin/email-log"));
    const corpo = (await res.json()) as { meta: { kpis: Record<string, number> } };
    expect(res.status).toBe(200);
    expect(corpo.meta.kpis).toEqual({ enviados_7d: 5, falhas_7d: 2, enviados_30d: 5, falhas_30d: 2 });
    const desdes = estado.contagens.map((c) => `${c.status}:${c.desde}`).sort();
    expect(desdes).toEqual(
      [
        "enviado:2026-11-24T12:00:00.000Z",
        "falhou:2026-11-24T12:00:00.000Z",
        "enviado:2026-11-01T12:00:00.000Z",
        "falhou:2026-11-01T12:00:00.000Z",
      ].sort(),
    );
  });

  it("cursor inválido é 400", async () => {
    const res = await GET(new NextRequest("http://x/api/v1/admin/email-log?cursor=lixo"));
    expect(res.status).toBe(400);
  });
});

describe("poda de 90 dias", () => {
  it("apaga só o vencido, em lotes, com corte de 90 dias", async () => {
    const agora = Date.parse("2026-12-01T00:00:00.000Z");
    const cortes: string[] = [];
    const apagados: string[][] = [];
    const r = await podarLogDeEmailVencido(
      {
        async vencidos(antesDe) {
          cortes.push(antesDe);
          return { data: cortes.length === 1 ? [{ id: "a" }, { id: "b" }] : [], error: null };
        },
        async apagar(ids) {
          apagados.push(ids);
          return { data: ids.length, error: null };
        },
      },
      agora,
    );
    expect(cortes[0]).toBe(new Date(agora - 90 * 86_400_000).toISOString());
    expect(apagados).toEqual([["a", "b"]]);
    expect(r).toMatchObject({ emails_log_apagados: 2, emails_log_tem_resto: false, retencao_emails_log_dias: 90 });
  });
});
