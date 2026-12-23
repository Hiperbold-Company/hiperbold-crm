/**
 * RECURSOS OPCIONAIS NA ONDA 7 — igual ao protótipo v49 (RecursosOpcionais.dc.html): título e frase
 * novos, aviso do plano, grade de cartões com ícone, interruptor e rodapé com "Ajustar". Desligado,
 * a lista de sempre (LinhaDoRecurso, sem marca do redesign).
 *
 * Falta dado: "Ver planos"/"Disponível no Max" (o catálogo não sabe que recurso exige que plano) e
 * o "Onde aparece no menu" por recurso. O interruptor é SÓ LEITURA: quem liga é a tela do assunto,
 * menos em "Registrar venda", que não tem tela própria e o administrador liga ali mesmo.
 * NÃO prova a aparência.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const redesign = vi.hoisted(() => ({ ligado: false, plano: "Pro" as string | null }));
const sessao = vi.hoisted(() => ({ papel: "admin", support: null as unknown, settings: {} as Record<string, unknown> | null }));
const definir = vi.hoisted(() => vi.fn());
const reler = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/app/actions/settings/definirFuncaoOpcional", () => ({ definirFuncaoOpcional: definir }));
vi.mock("sonner", () => ({ toast }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...r }: { href: string; children: ReactNode }) => (
    <a href={href} {...r}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: reler }) }));
vi.mock("@/lib/redesign/chave", () => ({ redesignNaRequisicao: async () => redesign.ligado }));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u1", idioma: "pt-BR", is_platform_admin: false, support: sessao.support }),
  resolveActiveOrg: async () => ({ orgId: "o1", role: sessao.papel }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/recursos-opcionais/estado", () => ({
  fontesDaEmpresa: async () => ({ modulos: null, settings: sessao.settings, servidor: {}, telefonia: false }),
}));
vi.mock("@/lib/billing/planos/plano-da-organizacao", () => ({
  planoDaOrganizacao: async () => ({
    leituraFalhou: false,
    plano: redesign.plano ? { code: "pro", name: redesign.plano, version: 1 } : null,
    contrato: null,
    limites: {},
  }),
}));

import RecursosOpcionaisPage from "@/app/app/settings/recursos/page";

async function montar(ligado: boolean) {
  redesign.ligado = ligado;
  const ui = await RecursosOpcionaisPage();
  return render(ligado ? <div data-redesign="ligado">{ui}</div> : ui);
}

afterEach(() => {
  cleanup();
  Object.assign(sessao, { papel: "admin", support: null, settings: {} });
  vi.clearAllMocks();
});
const DA_TELA = "registrar_venda";

describe("Recursos opcionais — onda 7", () => {
  it("desligado: a lista de sempre, sem cartões nem marca do redesign", async () => {
    const { container } = await montar(false);
    expect(
      screen.getByText(
        "Tudo o que se liga e desliga, num lugar só. Os que têm interruptor se ligam aqui; nos outros, o botão Ajustar leva à tela de cada um.",
      ),
    ).toBeTruthy();
    expect(container.querySelector("[data-rd-ajustes]")).toBeNull();
    expect(container.querySelector("[data-rd-faixa]")).toBeNull();
    // Um interruptor só: o do recurso que se liga ali. Os outros continuam no "Ajustar".
    expect([...container.querySelectorAll('[role="switch"]')].map((s) => s.closest("li")?.getAttribute("data-recurso"))).toEqual([DA_TELA]);
    expect(screen.queryByText(/Seu plano atual/)).toBeNull();
    expect(container.querySelectorAll("li[data-recurso]").length).toBeGreaterThan(5);
  });

  it("ligado: frase do protótipo e aviso com o plano atual (sem inventar cadeado)", async () => {
    const { container } = await montar(true);
    expect(
      screen.getByText(
        "Ligue só o que a sua empresa usa. O que ficar desligado some do menu, e os dados continuam guardados.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Seu plano atual é o Pro.")).toBeTruthy();
    expect(container.textContent).not.toMatch(/Disponível no Max|Ver planos/);
  });

  it("ligado: cada recurso vira cartão da grade, com interruptor de leitura e o mesmo conjunto de recursos", async () => {
    const { container: antes } = await montar(false);
    const idsAntes = [...antes.querySelectorAll("li[data-recurso]")].map((l) => l.getAttribute("data-recurso"));
    cleanup();
    const { container } = await montar(true);
    const cartoes = [...container.querySelectorAll('li[data-rd-ajustes="cartao-cfg"]')] as HTMLElement[];
    // C14: a seção "Depende do plano" acrescenta 3 cartões de exibição (data-recurso "plano-*"), fora do catálogo.
    const ids = cartoes.map((c) => c.getAttribute("data-recurso"));
    expect(ids.filter((i) => !i?.startsWith("plano-"))).toEqual(idsAntes);
    expect(ids.filter((i) => i?.startsWith("plano-"))).toEqual(["plano-api", "plano-mcp", "plano-comentario_instagram"]);
    expect(container.querySelectorAll('ul[data-rd-ajustes="grade-cfg"]').length).toBe(4);
    const comInterruptor = cartoes.filter((c) => c.querySelector('[role="switch"]'));
    expect(comInterruptor.some((c) => c.getAttribute("data-recurso")?.startsWith("plano-"))).toBe(false);
    expect(comInterruptor.length).toBeGreaterThan(0);
    for (const c of comInterruptor) {
      const sw = within(c).getByRole("switch");
      expect(sw.getAttribute("aria-disabled")).toBe(c.getAttribute("data-recurso") === DA_TELA ? "false" : "true");
      expect(["true", "false"]).toContain(sw.getAttribute("aria-checked"));
    }
  });

  it("ligado: sem plano lido, o aviso não aparece", async () => {
    redesign.plano = null;
    try {
      await montar(true);
      expect(screen.queryByText(/Seu plano atual/)).toBeNull();
    } finally {
      redesign.plano = "Pro";
    }
  });
});

describe.each([
  ["clássica", false],
  ["redesign", true],
])("Registrar venda se liga na própria tela — aparência %s", (_nome, ligado) => {
  const linha = (container: HTMLElement) => container.querySelector<HTMLElement>(`li[data-recurso="${DA_TELA}"]`)!;

  it("admin: o teclado aciona, a action recebe a função e o novo estado", async () => {
    definir.mockResolvedValue({ ok: true, ligado: true });
    const { container } = await montar(ligado);
    const chave = within(linha(container)).getByRole("switch", { name: "Registrar venda" });
    expect(chave.getAttribute("aria-checked")).toBe("false");
    expect(within(linha(container)).queryByRole("link")).toBeNull();
    chave.focus();
    expect(document.activeElement).toBe(chave);
    await userEvent.keyboard(" ");
    expect(definir.mock.calls).toEqual([[{ id: DA_TELA, ligado: true }]]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Opção salva."));
    expect(chave.getAttribute("aria-checked")).toBe("true");
  });

  it("ligado no banco: desenha ligado e o clique desliga", async () => {
    sessao.settings = { crm: { registrar_venda: true } };
    definir.mockResolvedValue({ ok: true, ligado: false });
    const { container } = await montar(ligado);
    const chave = within(linha(container)).getByRole("switch");
    expect(chave.getAttribute("aria-checked")).toBe("true");
    await userEvent.click(chave);
    expect(definir).toHaveBeenCalledWith({ id: DA_TELA, ligado: false });
  });

  it("enquanto salva fica ocupado e não aceita outro clique; na falha, volta e avisa", async () => {
    let responder: (r: unknown) => void = () => {};
    definir.mockReturnValue(new Promise((r) => (responder = r)));
    const { container } = await montar(ligado);
    const chave = within(linha(container)).getByRole("switch");
    await userEvent.click(chave);
    await waitFor(() => expect(chave.getAttribute("aria-busy")).toBe("true"));
    await userEvent.click(chave);
    expect(definir).toHaveBeenCalledTimes(1);
    responder({ ok: false, error: "forbidden_role" });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Só um administrador da organização pode mudar esta opção."));
    expect(chave.getAttribute("aria-checked")).toBe("false");
  });

  it("a rede cai no meio: volta, avisa e relê o que ficou gravado, sem derrubar a tela", async () => {
    definir.mockRejectedValue(new Error("fetch failed"));
    reler.mockClear();
    const { container } = await montar(ligado);
    const chave = within(linha(container)).getByRole("switch");
    await userEvent.click(chave);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Não consegui salvar agora."));
    expect(chave.getAttribute("aria-checked")).toBe("false");
    expect(reler).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["gerente", { papel: "manager" }],
    ["suporte só leitura", { support: { status: "active", access_mode: "support_readonly", organization_id: "o1" } }],
  ])("%s vê o estado e não consegue trocar", async (_quem, quem) => {
    Object.assign(sessao, quem, { settings: { crm: { registrar_venda: true } } });
    const { container } = await montar(ligado);
    const alvo = linha(container);
    const chave = within(alvo).queryByRole("switch");
    if (ligado) {
      expect(chave?.getAttribute("aria-checked")).toBe("true");
      expect(chave?.getAttribute("aria-disabled")).toBe("true");
      await userEvent.click(chave!);
    } else {
      expect(chave).toBeNull();
      expect(within(alvo).getByText("Ligado")).toBeTruthy();
    }
    expect(definir).not.toHaveBeenCalled();
  });

  it("os outros recursos seguem só leitura: clicar neles não chama nada", async () => {
    const { container } = await montar(ligado);
    for (const s of container.querySelectorAll<HTMLElement>(`li:not([data-recurso="${DA_TELA}"]) [role="switch"]`)) s.click();
    expect(definir).not.toHaveBeenCalled();
  });

  it("settings que não deu para ler: sem interruptor, para não ligar às cegas", async () => {
    sessao.settings = null;
    const { container } = await montar(ligado);
    expect(within(linha(container)).queryByRole("switch")).toBeNull();
    expect(within(linha(container)).getByText("Não consegui ler agora")).toBeTruthy();
  });
});
