/**
 * META DE RECEITA EM R$ (Leva 2, A2/A8, migration 1029) — a parte que não precisa
 * de banco: a conta do progresso, a conversão do que o admin digita, a série
 * mensal completa e a barra no painel de Métricas.
 *
 * O que se cobra:
 *   · progresso = ganho / meta; passar da meta não vira falta negativa;
 *   · sem meta (nula, zero, inválida) NÃO há progresso — nem 0%;
 *   · a série tem SEMPRE 12 meses, com zero onde não houve venda;
 *   · a barra só aparece com meta E com o novo visual ligado.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MetaDoMesPanel } from "@/app/app/metrics/_components/MetaDoMesPanel";
import {
  centavosDoTexto,
  completarSerieMensal,
  fusoValido,
  primeiroDiaDoMesNoFuso,
  progressoDaReceita,
  textoDosCentavos,
} from "@/lib/metas/receita";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

afterEach(cleanup);

describe("progressoDaReceita", () => {
  it("progresso = ganho / meta, com o que falta", () => {
    const p = progressoDaReceita({ alvoCents: 1_000_000, realizadoCents: 250_000, moeda: "BRL" });
    expect(p).toEqual(
      expect.objectContaining({ percentual: 25, falta_cents: 750_000, atingida: false }),
    );
  });

  it("passou da meta: percentual acima de 100, falta zero, atingida", () => {
    const p = progressoDaReceita({ alvoCents: 100_000, realizadoCents: 130_000 });
    expect(p).toEqual(expect.objectContaining({ percentual: 130, falta_cents: 0, atingida: true }));
  });

  it.each([null, undefined, 0, -5, Number.NaN])("meta %s → sem progresso (nem 0%%)", (alvo) => {
    expect(progressoDaReceita({ alvoCents: alvo as number, realizadoCents: 500 })).toBeNull();
  });
});

describe("centavosDoTexto / textoDosCentavos", () => {
  it.each([
    ["12.500,50", 1_250_050],
    ["12500.5", 1_250_050],
    ["12500", 1_250_000],
    ["12.500", 1_250_000],
    ["0,99", 99],
    ["R$ 3.000,00", 300_000],
  ])("%s → %d centavos", (texto, esperado) => {
    expect(centavosDoTexto(texto)).toBe(esperado);
  });

  it.each(["", "abc", "0", "0,00", "-5"])("%s não é um valor positivo", (texto) => {
    expect(centavosDoTexto(texto)).toBeNull();
  });

  it("volta ao campo sem perder centavos", () => {
    expect(textoDosCentavos(1_250_050)).toBe("12500,50");
    expect(textoDosCentavos(1_250_000)).toBe("12500");
    expect(textoDosCentavos(null)).toBe("");
  });
});

describe("completarSerieMensal", () => {
  it("devolve 12 meses, do mais antigo ao mais novo, com zero onde não houve venda", () => {
    const serie = completarSerieMensal(
      [
        { mes: "2026-12-01", receita_cents: 700, meta_cents: 1000 },
        { mes: "2026-03-01", receita_cents: "300" },
      ],
      "2026-12-01",
    );
    expect(serie).toHaveLength(12);
    expect(serie[0]?.mes).toBe("2026-01-01");
    expect(serie[11]).toEqual({ mes: "2026-12-01", receita_cents: 700, meta_cents: 1000 });
    expect(serie.find((m) => m.mes === "2026-03-01")?.receita_cents).toBe(300);
    expect(serie.filter((m) => m.receita_cents === 0)).toHaveLength(10);
    expect(serie.filter((m) => m.meta_cents !== null)).toHaveLength(1);
  });

  it("atravessa a virada de ano", () => {
    const serie = completarSerieMensal([], "2026-02-01");
    expect(serie[0]?.mes).toBe("2025-03-01");
    expect(serie[11]?.mes).toBe("2026-02-01");
  });
});

describe("fuso do mês corrente", () => {
  it("o mês é o do fuso de quem olha (01h UTC de 1º de dezembro ainda é novembro em São Paulo)", () => {
    const instante = new Date("2026-12-01T01:00:00Z");
    expect(primeiroDiaDoMesNoFuso(instante, "America/Sao_Paulo")).toBe("2026-11-01");
    expect(primeiroDiaDoMesNoFuso(instante, "UTC")).toBe("2026-12-01");
  });

  it("fuso inexistente é recusado", () => {
    expect(fusoValido("America/Sao_Paulo")).toBe(true);
    expect(fusoValido("Marte/Olympus")).toBe(false);
  });
});

const META = progressoDaReceita({
  alvoCents: 1_000_000,
  realizadoCents: 250_000,
  moeda: "BRL",
})!;

function painel(ligado: boolean, metaReceita: typeof META | null) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ProvedorDoRedesign ligado={ligado}>
        <MetaDoMesPanel
          estado="vazio"
          periodo={null}
          metas={[]}
          podeConfigurar={false}
          valores={null}
          metaReceita={metaReceita}
        />
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

describe("MetaDoMesPanel — meta de receita", () => {
  it("com meta no novo visual: barra com ganho, meta, percentual e falta", () => {
    const { container } = painel(true, META);
    expect(container.querySelector('[data-meta-receita="barra"]')).not.toBeNull();
    expect(container.querySelector('[data-meta-receita="percentual"]')?.textContent).toBe("25%");
    expect((container.querySelector('[data-meta-receita="barra"]') as HTMLElement).style.width).toBe(
      "25%",
    );
    expect(container.querySelector('[data-meta-receita="realizado"]')?.textContent).toMatch(/2\.500,00/);
    expect(container.querySelector('[data-meta-receita="alvo"]')?.textContent).toMatch(/10\.000,00/);
    expect(container.querySelector('[data-meta-receita="falta"]')?.textContent).toMatch(/7\.500,00/);
  });

  it("sem meta de receita: nenhuma barra", () => {
    const { container } = painel(true, null);
    expect(container.querySelector('[data-meta-receita="bloco"]')).toBeNull();
    expect(screen.queryByText("Meta de receita")).toBeNull();
  });

  it("com a chave do redesign desligada: nenhuma barra, mesmo com meta", () => {
    const { container } = painel(false, META);
    expect(container.querySelector('[data-meta-receita="bloco"]')).toBeNull();
  });
});
