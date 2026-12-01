/**
 * E32 — números do topo de /admin/cobranca (assinatura Hiperbold, billing_*).
 * A conta em si (receita menos estorno, só vencidas, só do mês) é do banco e é provada
 * em tests/invariants/leva2-numeros-da-cobranca.test.ts; aqui, o que o TypeScript faz com a resposta:
 * a janela do mês no fuso, moeda no valor, "—" quando falha e o guarda de platform admin.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const avisos = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/lib/logger", () => ({
  logger: { warn: (...a: unknown[]) => avisos.push(a), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { janelaDoMes, kpisDosNumeros, lerNumerosDaPlataforma } from "@/lib/cobranca/numeros-da-plataforma";

const BOM = {
  moeda: "BRL",
  recebido_cents: 150000,
  estornado_cents: 20000,
  receita_cents: 130000,
  inadimplencia_qtd: 3,
  inadimplencia_cents: 89100,
  cancelamentos_qtd: 2,
};

function adminCom(resposta: { data: unknown; error: { code?: string } | null } | Error) {
  const rpc = vi.fn(async () => {
    if (resposta instanceof Error) throw resposta;
    return resposta;
  });
  return { admin: { rpc } as never, rpc };
}

beforeEach(() => {
  avisos.length = 0;
});

describe("janelaDoMes (fuso padrão da instalação)", () => {
  it("o mês vira à meia-noite de São Paulo, não de UTC", () => {
    // 01/12 02:00 UTC ainda é 30/11 23:00 em São Paulo: continua novembro.
    const { inicio, fim } = janelaDoMes(new Date("2026-12-01T02:00:00Z"));
    expect(inicio.toISOString()).toBe("2026-11-01T03:00:00.000Z");
    expect(fim.toISOString()).toBe("2026-12-01T03:00:00.000Z");
  });

  it("fevereiro e dezembro fecham no mês seguinte", () => {
    const fev = janelaDoMes(new Date("2027-02-15T12:00:00Z"));
    expect(fev.inicio.toISOString()).toBe("2027-02-01T03:00:00.000Z");
    expect(fev.fim.toISOString()).toBe("2027-03-01T03:00:00.000Z");
    const dez = janelaDoMes(new Date("2026-12-15T12:00:00Z"));
    expect(dez.fim.toISOString()).toBe("2027-01-01T03:00:00.000Z");
  });
});

describe("lerNumerosDaPlataforma", () => {
  it("pede ao banco a janela do mês e devolve os números", async () => {
    const { admin, rpc } = adminCom({ data: BOM, error: null });
    const n = await lerNumerosDaPlataforma(admin, new Date("2026-12-10T12:00:00Z"));
    expect(rpc).toHaveBeenCalledWith("fn_cobranca_numeros_da_plataforma", {
      p_inicio: "2026-12-01T03:00:00.000Z",
      p_fim: "2027-01-01T03:00:00.000Z",
    });
    expect(n).toEqual({ moeda: "BRL", receitaCents: 130000, inadimplenciaQtd: 3, inadimplenciaCents: 89100, cancelamentosQtd: 2 });
  });

  it("aceita bigint vindo como texto", async () => {
    const { admin } = adminCom({ data: { ...BOM, receita_cents: "130000" }, error: null });
    expect((await lerNumerosDaPlataforma(admin, new Date()))?.receitaCents).toBe(130000);
  });

  it("erro do banco, resposta ilegível ou exceção viram null com aviso, sem lançar", async () => {
    for (const resposta of [{ data: null, error: { code: "42883" } }, { data: { lixo: 1 }, error: null }, new Error("rede")]) {
      avisos.length = 0;
      const { admin } = adminCom(resposta);
      await expect(lerNumerosDaPlataforma(admin, new Date())).resolves.toBeNull();
      expect(avisos).toHaveLength(1);
    }
  });
});

describe("kpisDosNumeros", () => {
  const t = (s: string) => s;

  it("mostra receita e inadimplência na moeda (valor e quantidade) e o total de cancelamentos", () => {
    const k = kpisDosNumeros({ moeda: "BRL", receitaCents: 130000, inadimplenciaQtd: 3, inadimplenciaCents: 89100, cancelamentosQtd: 2 }, t);
    expect(k.map((x) => x.rotulo)).toEqual(["Receita do mês (Hiperbold)", "Inadimplência (Hiperbold)", "Cancelamentos no mês (Hiperbold)"]);
    expect(k[0]!.valor).toMatch(/1\.300,00/);
    expect(k[1]!.valor).toMatch(/891,00.*\(3\)/);
    expect(k[2]!.valor).toBe("2");
  });

  it("a moeda do número manda no formato", () => {
    const k = kpisDosNumeros({ moeda: "USD", receitaCents: 5000, inadimplenciaQtd: 0, inadimplenciaCents: 0, cancelamentosQtd: 0 }, t);
    expect(k[0]!.valor).toMatch(/50,00|50\.00/);
    expect(k[0]!.valor).toMatch(/US\$|\$/);
  });

  it("sem leitura, os três são o travessão", () => {
    expect(kpisDosNumeros(null, t).map((x) => x.valor)).toEqual(["—", "—", "—"]);
  });
});

describe("página /admin/cobranca", () => {
  const rpc = vi.fn();
  const guarda = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    rpc.mockReset();
    guarda.mockReset();
    vi.doMock("@/lib/auth/requirePlatformAdmin", () => ({ requirePlatformAdmin: guarda }));
    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: () => ({
        rpc,
        from: () => {
          const b: Record<string, unknown> = {};
          b.select = () => b;
          b.order = () => b;
          b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
          return b;
        },
      }),
    }));
    vi.doMock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
    vi.doMock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => true }));
    vi.doMock("@/lib/cobranca/configuracao", () => ({ toleranciaDias: async () => 3 }));
    vi.doMock("@/lib/cobranca/visao-geral", () => ({
      lerVisaoGeral: async () => ({ modo: null, provedor: null, chaveLast4: null, urlDoWebhook: null }),
      montarChecklist: () => [],
      leituraAtrasada: () => false,
    }));
  });

  it("não-admin não alcança a página: o guarda recusa e nada é lido", async () => {
    guarda.mockRejectedValue(new Error("NEXT_REDIRECT"));
    const { default: Pagina } = await import("@/app/admin/(protected)/cobranca/page");
    await expect(Pagina({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("os números chegam ao topo da página", async () => {
    guarda.mockResolvedValue({ user: { user_metadata: {} } });
    rpc.mockResolvedValue({ data: BOM, error: null });
    const { default: Pagina } = await import("@/app/admin/(protected)/cobranca/page");
    const el = (await Pagina({ searchParams: Promise.resolve({}) })) as { props: { kpis: Array<{ rotulo: string; valor: string }> } };
    expect(el.props.kpis).toHaveLength(3);
    expect(el.props.kpis[2]!.valor).toBe("2");
  });

  it("falha na leitura dos números não derruba a página: travessões e aviso", async () => {
    guarda.mockResolvedValue({ user: { user_metadata: {} } });
    rpc.mockResolvedValue({ data: null, error: { code: "XX000" } });
    const { default: Pagina } = await import("@/app/admin/(protected)/cobranca/page");
    const el = (await Pagina({ searchParams: Promise.resolve({}) })) as { props: { kpis: Array<{ valor: string }> } };
    expect(el.props.kpis.map((k) => k.valor)).toEqual(["—", "—", "—"]);
  });
});
