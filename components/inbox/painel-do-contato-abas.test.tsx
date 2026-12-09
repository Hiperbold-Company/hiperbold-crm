/**
 * A casca do painel do contato (oficial #5472): topo fixo, quatro abas, módulo
 * desligado some, aba sem bloco some, e o celular não esconde nada.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { PainelDoContatoAbas } from "@/components/inbox/painel-do-contato-abas";
import {
  ABAS_DO_CONTATO,
  LUGAR_DO_BLOCO,
  blocosDaAba,
  blocosDoTopo,
  contarBlocosPorAba,
} from "@/lib/inbox/abas-do-contato";
import { MODULOS_DA_LATERAL, modulosPadrao, type IdModuloDaLateral } from "@/lib/inbox/modulos-da-lateral";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

const conteudo = Object.fromEntries(
  MODULOS_DA_LATERAL.map((id) => [id, <p key={id}>{`bloco ${id}`}</p>]),
) as Record<IdModuloDaLateral, React.ReactNode>;

function montar(modulos = modulosPadrao(), destaques?: Parameters<typeof PainelDoContatoAbas>[0]["destaques"]) {
  return render(
    <PainelDoContatoAbas
      topo={<div>topo</div>}
      identidade={<div>identidade</div>}
      modulos={modulos}
      conteudo={conteudo}
      destaques={destaques}
    />,
  );
}

describe("mapa das abas", () => {
  it("todo módulo do catálogo mora em exatamente um lugar; só a carteira é do topo", () => {
    expect(Object.keys(LUGAR_DO_BLOCO).sort()).toEqual([...MODULOS_DA_LATERAL].sort());
    expect(blocosDoTopo()).toEqual(["carteira"]);
    const total = Object.values(contarBlocosPorAba()).reduce((a, b) => a + b, 0);
    expect(total).toBe(MODULOS_DA_LATERAL.length);
    expect(ABAS_DO_CONTATO.map((a) => a.id)).toEqual(["resumo", "negocio", "atividade", "acervo"]);
    expect(blocosDaAba("resumo")).toEqual(["contato", "anotacoes", "tags-do-contato"]);
  });
});

describe("PainelDoContatoAbas", () => {
  it("o topo leva título, identidade e carteira; as quatro abas existem", () => {
    montar();
    const topo = screen.getByTestId("inbox-topo-do-contato");
    expect(within(topo).getByText("topo")).toBeTruthy();
    expect(within(topo).getByText("identidade")).toBeTruthy();
    expect(within(topo).getByText("bloco carteira")).toBeTruthy();
    expect(screen.getAllByRole("tab").map((el) => el.textContent)).toEqual([
      "Resumo",
      "Negócio",
      "Atividade",
      "Acervo",
    ]);
  });

  it("só o painel ativo aparece a partir de lg; os outros levam lg:hidden (no celular todos aparecem)", async () => {
    montar();
    const paineis = screen.getAllByRole("tabpanel", { hidden: true });
    expect(paineis).toHaveLength(4);
    const oculto = (aba: string) => document.querySelector(`[data-aba="${aba}"]`)!.className.includes("lg:hidden");
    expect(oculto("resumo")).toBe(false);
    expect(oculto("acervo")).toBe(true);
    await userEvent.click(screen.getByRole("tab", { name: "Acervo" }));
    expect(oculto("acervo")).toBe(false);
    expect(oculto("resumo")).toBe(true);
  });

  it("módulo desligado não aparece em aba nenhuma, e aba sem bloco some", () => {
    const modulos = modulosPadrao().map((m) => (m.id === "acervo" ? { ...m, visivel: false } : m));
    montar(modulos);
    expect(screen.queryByText("bloco acervo")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Acervo" })).toBeNull();
    expect(document.querySelector('[data-aba="acervo"]')).toBeNull();
  });

  it("a ordem da pessoa vale dentro da aba", () => {
    const base = modulosPadrao();
    const ordem = [...base].sort((a, b) => (a.id === "tags-do-contato" ? -1 : b.id === "tags-do-contato" ? 1 : 0));
    montar(ordem);
    const ids = [...document.querySelectorAll('[data-aba="resumo"] [data-modulo]')].map((e) => e.getAttribute("data-modulo"));
    expect(ids[0]).toBe("tags-do-contato");
  });

  it("o destaque abre a aba e a carteira desligada some do topo", () => {
    const modulos = modulosPadrao().map((m) => (m.id === "carteira" ? { ...m, visivel: false } : m));
    montar(modulos, { resumo: <section>negocio em destaque</section> });
    expect(within(document.querySelector('[data-aba="resumo"]') as HTMLElement).getByText("negocio em destaque")).toBeTruthy();
    expect(screen.queryByText("bloco carteira")).toBeNull();
  });
});
