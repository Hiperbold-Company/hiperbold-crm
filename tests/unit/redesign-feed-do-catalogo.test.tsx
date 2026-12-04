import fs from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * Redesign do "Catálogo por feed" (Produtos): com a chave ligada o cartão e
 * suas partes levam `data-rd-catalogo`; desligada, nenhum atributo. O bloco
 * CSS "redesign: feed do catálogo" fica antes da onda 5.
 */
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ProvedorDeConfirmacao } from "@/components/ui/confirmar";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { FonteDoFeed } from "@/app/app/products/_fonte-do-feed";
import type { FonteDoFeedNaTela } from "@/lib/catalogo/fonte-do-feed";

const comFalha: FonteDoFeedNaTela = {
  url: "https://loja.com.br/feed.json?token=x",
  formato: "json",
  ultimaLeitura: "03/12/2026 10:00",
  ultimaLeituraRelativa: "há 2 horas",
  resumo: { criados: 12, atualizados: 30, desativados: 3, erros: 1 },
  falhasSeguidas: 2,
  ultimoErro: "HTTP 500",
};

function montar(ligado: boolean, fonte: FonteDoFeedNaTela | null, podeEditar = true) {
  return render(
    <ProvedorDoRedesign ligado={ligado}>
      {/* A tela pede confirmação ao desligar o feed: o provedor mora no layout do app. */}
      <ProvedorDeConfirmacao>
        <FonteDoFeed fonte={fonte} podeEditar={podeEditar} />
      </ProvedorDeConfirmacao>
    </ProvedorDoRedesign>,
  );
}
const marca = (id: string) => screen.getByTestId(id).getAttribute("data-rd-catalogo");

describe("ligado", () => {
  it("feed com dados e falha: cartão, selo, dados, contagens, falha e ações marcados", () => {
    montar(true, comFalha);
    expect(marca("fonte-do-feed")).toBe("feed");
    expect(marca("selo-do-feed")).toBe("feed-selo");
    expect(marca("estado-do-feed")).toBe("feed-dados");
    expect(marca("endereco-do-feed")).toBe("feed-endereco");
    expect(marca("ultima-leitura-do-feed")).toBe("feed-ultima");
    expect(marca("resumo-do-feed")).toBe("feed-contagens");
    expect(marca("falha-do-feed")).toBe("feed-falha");
    expect(marca("acoes-do-feed")).toBe("feed-acoes");
    expect(marca("url-do-feed")).toBe("feed-campo");
    expect(marca("formato-do-feed")).toBe("feed-campo");
  });

  it("sem feed e abaixo de gerente: vazio marcado e nenhuma ação", () => {
    montar(true, null, false);
    expect(marca("sem-feed")).toBe("feed-vazio");
    expect(screen.queryByTestId("acoes-do-feed")).toBeNull();
  });
});

describe("desligado", () => {
  it("nenhuma marca", () => {
    const { container } = montar(false, comFalha);
    expect(container.querySelector("[data-rd-catalogo]")).toBeNull();
  });
});

describe("globals.css", () => {
  it("o bloco do feed do catálogo existe, fecha e fica antes da onda 5", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    const ini = css.indexOf("/* redesign: feed do catálogo ─");
    const fim = css.indexOf("/* redesign: feed do catálogo — fim");
    const onda5 = css.indexOf("/* redesign: onda5 plataforma ─");
    expect(ini).toBeGreaterThan(0);
    expect(fim).toBeGreaterThan(ini);
    expect(onda5).toBeGreaterThan(fim);
    for (const linha of css.slice(ini, fim).split("\n").filter((l) => l.trim().startsWith("[data-"))) {
      expect(linha.trim().startsWith('[data-redesign="ligado"]')).toBe(true);
    }
  });
});
