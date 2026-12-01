/**
 * Leva 2, D1: "Pedir acesso" na tela 403. Cobre o motor (aviso por administrador,
 * e-mail, limite de 24 h por pessoa e tela), a rota (organização da sessão) e o botão.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;

const h = vi.hoisted(() => ({
  avisos: [] as Array<Record<string, unknown>>,
  admins: [] as Array<{ user_id: string }>,
  emailConfigurado: true,
  emailsDosAdmins: ["admin@x.com"] as string[],
  enviados: [] as Array<{ to: string; subject: string }>,
  auditorias: [] as Array<Record<string, unknown>>,
  filtrosDoAviso: [] as Array<[string, unknown]>,
  orgDaSessao: "org-SESSAO",
  rate: { allowed: true },
  chamadasDeAdminClient: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ audit: async (e: Record<string, unknown>) => void h.auditorias.push(e) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.exemplo.com/" } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/branding/saida", () => ({
  marcaDaSaida: async () => ({ nome: "Marca", accent: "#111", accentFg: "#fff", logoUrl: null }),
  NEUTROS_DE_SAIDA: { fundo: "#fff", texto: "#000", suave: "#666" },
}));
vi.mock("@/lib/cobranca/emails", () => ({ emailsDosAdmins: async () => h.emailsDosAdmins }));
vi.mock("@/lib/email/roteador", () => ({
  emailConfigurado: async () => h.emailConfigurado,
  sendEmail: async (a: { to: string; subject: string }) => {
    h.enviados.push({ to: a.to, subject: a.subject });
    return { ok: true, via: "smtp" };
  },
}));
vi.mock("@/lib/users/nome-do-atendente", () => ({
  nomesDosAtendentes: async () => new Map([["u-pedinte", "Joana"]]),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: async () => h.rate }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "u-pedinte", idioma: "pt-BR" },
    org: { orgId: h.orgDaSessao },
  }),
}));

/** Cliente admin em memória: só as tabelas e filtros que o motor usa. */
function bancoFalso() {
  return {
    from(tabela: string) {
      const filtros: Array<[string, unknown]> = [];
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "not", "order", "limit", "gte", "lte"]) {
        q[m] = (...a: unknown[]) => {
          filtros.push([m, a]);
          return q;
        };
      }
      q.insert = async (linhas: Linha[]) => {
        if (tabela === "agent_inbox_items") h.avisos.push(...linhas.map((l) => ({ ...l, created_at: new Date().toISOString() })));
        return { error: null };
      };
      q.maybeSingle = async () => ({ data: { display_name: "Clínica" }, error: null });
      q.then = (ok: (v: unknown) => unknown) => {
        if (tabela === "agent_inbox_items") {
          h.filtrosDoAviso.push(...filtros);
          const eq = Object.fromEntries(
            filtros.filter(([m]) => m === "eq").map(([, a]) => [(a as string[])[0], (a as unknown[])[1]]),
          );
          const gtes = filtros.filter(([m]) => m === "gte").map(([, a]) => a as [string, string]);
          const lte = filtros.find(([m]) => m === "lte")?.[1] as [string, string] | undefined;
          const achados = h.avisos.filter(
            (l) =>
              Object.entries(eq).every(([k, v]) => l[k] === v) &&
              gtes.every(([c, v]) => String(l[c]) >= v) &&
              (!lte || String(l[lte[0]]) <= lte[1]),
          );
          return ok({ data: achados, error: null });
        }
        return ok({ data: tabela === "user_organizations" ? h.admins : [], error: null });
      };
      return q;
    },
  };
}
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => bancoFalso() }));

import { POST } from "@/app/api/v1/access-requests/route";
import { PedirAcesso } from "@/components/redesign/PedirAcesso";
import { corpoDoPedidoSchema, pedirAcesso } from "@/lib/acesso/pedir-acesso";

const pedir = (tela: string, user = "u-pedinte", org = "org-A") =>
  pedirAcesso({
    admin: bancoFalso() as never,
    organizationId: org,
    userId: user,
    corpo: corpoDoPedidoSchema.parse({ tela }),
  });

beforeEach(() => {
  h.avisos = [];
  h.admins = [{ user_id: "adm-1" }, { user_id: "adm-2" }, { user_id: "u-pedinte" }];
  h.emailConfigurado = true;
  h.enviados = [];
  h.auditorias = [];
  h.filtrosDoAviso = [];
  h.rate = { allowed: true };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("pedirAcesso (motor)", () => {
  it("cria um aviso por administrador (menos o próprio pedinte), manda e-mail e audita", async () => {
    const r = await pedir("/app/settings/tags");
    expect(r).toMatchObject({ status: "enviado", email: "enviado" });
    expect(h.avisos).toHaveLength(2);
    expect(h.avisos.every((a) => a.kind === "other" && a.organization_id === "org-A")).toBe(true);
    expect(h.avisos.every((a) => a.ref_kind === "access_request")).toBe(true);
    expect(h.avisos.map((a) => a.para_user_id).sort()).toEqual(["adm-1", "adm-2"]);
    expect(h.enviados).toHaveLength(1);
    expect(h.enviados[0]!.subject).toContain("Joana");
    expect(h.auditorias).toHaveLength(1);
    expect(h.auditorias[0]).toMatchObject({ action: "access.requested", organizationId: "org-A", actorUserId: "u-pedinte" });
  });

  it("o segundo pedido da mesma pessoa pela mesma tela em 24 h não duplica nem reenvia", async () => {
    await pedir("/app/settings/tags");
    const antes = h.avisos.length;
    const r = await pedir("/app/settings/tags?aba=2#x");
    expect(r).toEqual({ status: "ja_pedido" });
    expect(h.avisos).toHaveLength(antes);
    expect(h.enviados).toHaveLength(1);
    expect(h.auditorias).toHaveLength(1);
  });

  it("variar o texto da tela (caixa, barra final, query) não contorna o limite", async () => {
    await pedir("/app/settings/tags");
    for (const v of ["/APP/Settings/Tags", "/app/settings/tags/", "/app/settings/tags?x=1", "/app/settings/tags#y"]) {
      expect(await pedir(v)).toEqual({ status: "ja_pedido" });
    }
    expect(h.avisos).toHaveLength(2);
  });

  it("no máximo 5 telas por pessoa por 24 h; a 6ª é limite_diario e nada é gravado", async () => {
    for (let i = 0; i < 5; i++) expect((await pedir(`/app/t${i}`)).status).toBe("enviado");
    const antes = h.avisos.length;
    expect(await pedir("/app/t5")).toEqual({ status: "limite_diario" });
    expect(h.avisos).toHaveLength(antes);
    expect((await pedir("/app/t5", "u-outro")).status).toBe("enviado");
  });

  it("e-mail aos administradores: um por pessoa a cada 24 h, o aviso na Central continua por pedido", async () => {
    const a = await pedir("/app/a");
    const b = await pedir("/app/b");
    expect(a).toMatchObject({ status: "enviado", email: "enviado" });
    expect(b).toMatchObject({ status: "enviado", email: "ja_enviado" });
    expect(h.avisos).toHaveLength(4);
    expect(h.enviados).toHaveLength(1);
    await pedir("/app/a", "u-outro");
    expect(h.enviados).toHaveLength(2);
  });

  it("outra tela, ou outra pessoa, pode pedir", async () => {
    await pedir("/app/settings/tags");
    expect((await pedir("/app/settings/metas")).status).toBe("enviado");
    expect((await pedir("/app/settings/tags", "u-outro")).status).toBe("enviado");
  });

  it("depois de 24 h pode pedir de novo", async () => {
    await pedir("/app/settings/tags");
    for (const a of h.avisos) a.created_at = new Date(Date.now() - 25 * 3600_000).toISOString();
    expect((await pedir("/app/settings/tags")).status).toBe("enviado");
  });

  it("sem e-mail configurado ainda cria o aviso, sem erro", async () => {
    h.emailConfigurado = false;
    const r = await pedir("/app/settings/tags");
    expect(r).toMatchObject({ status: "enviado", email: "nao_configurado" });
    expect(h.avisos.length).toBeGreaterThan(0);
    expect(h.enviados).toHaveLength(0);
  });

  it("sem administrador a avisar, não cria nada", async () => {
    h.admins = [];
    expect(await pedir("/app/settings/tags")).toEqual({ status: "sem_administrador" });
    expect(h.avisos).toHaveLength(0);
  });

  it("a tela é só caminho interno: URL de fora e // são recusados", () => {
    expect(corpoDoPedidoSchema.safeParse({ tela: "https://mau.com/x" }).success).toBe(false);
    expect(corpoDoPedidoSchema.safeParse({ tela: "//mau.com" }).success).toBe(false);
    expect(corpoDoPedidoSchema.parse({ tela: "/app/x?a=1" }).tela).toBe("/app/x");
    for (const ruim of ["/app/x y", "/app//x", "/app/x%20y", "/app/a.b", "/appx", "/login"]) {
      expect(corpoDoPedidoSchema.safeParse({ tela: ruim }).success, ruim).toBe(false);
    }
    expect(corpoDoPedidoSchema.parse({ tela: "/App/Team/" }).tela).toBe("/app/team");
  });
});

describe("POST /api/v1/access-requests", () => {
  const req = (corpo: unknown) =>
    new Request("http://x/api/v1/access-requests", { method: "POST", body: JSON.stringify(corpo) }) as never;

  it("a organização vem da sessão, mesmo que o corpo traga outra", async () => {
    const res = await POST(req({ tela: "/app/settings/tags", organization_id: "org-OUTRA" }));
    expect(res.status).toBe(201);
    expect(h.avisos.length).toBeGreaterThan(0);
    expect(h.avisos.every((a) => a.organization_id === "org-SESSAO")).toBe(true);
    expect(h.auditorias[0]).toMatchObject({ organizationId: "org-SESSAO" });
  });

  it("repetir devolve 200 ja_pedido; corpo inválido, 400; teto, 429", async () => {
    await POST(req({ tela: "/app/a" }));
    const de_novo = await POST(req({ tela: "/app/a" }));
    expect(de_novo.status).toBe(200);
    expect((await de_novo.json()).data.status).toBe("ja_pedido");
    expect((await POST(req({ tela: "http://fora" }))).status).toBe(400);
    for (let i = 0; i < 5; i++) await POST(req({ tela: `/app/d${i}` }));
    const teto = await POST(req({ tela: "/app/d9" }));
    expect(teto.status).toBe(429);
    expect((await teto.json()).error.code).toBe("daily_limit_reached");
    h.rate = { allowed: false };
    expect((await POST(req({ tela: "/app/b" }))).status).toBe(429);
  });
});

describe("botão Pedir acesso", () => {
  const respostaCom = (status: number, corpo: unknown) =>
    vi.fn(async () => new Response(JSON.stringify(corpo), { status }));

  it("mostra 'Pedido enviado' depois de pedir", async () => {
    const f = respostaCom(201, { data: { status: "enviado" } });
    vi.stubGlobal("fetch", f);
    render(<PedirAcesso />);
    fireEvent.click(screen.getByRole("button", { name: "Pedir acesso" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Pedido enviado"));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/access-requests");
    expect(JSON.parse(init.body as string)).toEqual({ tela: "/app" });
  });

  it("mostra 'Você já pediu nas últimas 24 h' quando a rota diz ja_pedido", async () => {
    vi.stubGlobal("fetch", respostaCom(200, { data: { status: "ja_pedido" } }));
    render(<PedirAcesso />);
    fireEvent.click(screen.getByRole("button", { name: "Pedir acesso" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Você já pediu nas últimas 24 h"));
  });

  it("falha mostra o erro e mantém o botão para tentar de novo", async () => {
    vi.stubGlobal("fetch", respostaCom(500, { error: { message: "Não foi possível enviar o pedido agora." } }));
    render(<PedirAcesso />);
    fireEvent.click(screen.getByRole("button", { name: "Pedir acesso" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Não foi possível"));
    expect(screen.getByRole("button", { name: "Pedir acesso" })).toBeTruthy();
  });
});
