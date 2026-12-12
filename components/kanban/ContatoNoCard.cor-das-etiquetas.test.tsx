/**
 * Cartão do funil: cada etiqueta com a COR configurada (pedido do Filipe,
 * 10/12/2026). Usa o provider REAL das cores, com só a rede mockada: prova que a
 * cor chega ao chip e que N cartões fazem UMA leitura, não uma por cartão.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() =>
  vi.fn(async () => ({ data: [{ tag: "disqualified", cor: "#cf3716" }] })),
);
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { orgId: "org-1", role: "agent" } }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { ProvedorDeCoresDasEtiquetas } from "@/components/tags/CoresDasEtiquetas";
import { ContatoNoCard } from "./ContatoNoCard";

function montar(cartoes: string[][]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProvedorDeCoresDasEtiquetas>
        {cartoes.map((tags, i) => (
          <ContatoNoCard key={i} lead={{ tags, contact_links: [] }} linhas={["etiquetas"]} />
        ))}
      </ProvedorDeCoresDasEtiquetas>
    </QueryClientProvider>,
  );
}

describe("etiquetas com cor no cartão do funil", () => {
  it("a etiqueta com cor sai pintada; a sem cor fica no chip neutro", async () => {
    montar([["Disqualified", "sem-cor"]]);
    const comCor = await screen.findByText("Disqualified");
    // Chave canônica: a grafia do dado não precisa bater com a do vocabulário.
    await waitFor(() => expect(comCor.style.backgroundColor).toBe("rgb(207, 55, 22)"));
    expect(comCor.style.color).toBe("rgb(255, 255, 255)");
    expect(screen.getByText("sem-cor").style.backgroundColor).toBe("");
  });

  it("vários cartões fazem UMA leitura das cores, não uma por cartão", async () => {
    get.mockClear();
    montar([["disqualified"], ["disqualified"], ["disqualified"], ["outra"]]);
    await waitFor(() => expect(screen.getAllByText("disqualified")[0]?.style.backgroundColor).not.toBe(""));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("mais de 2 etiquetas: 2 chips e \"+N\", com todas no title", () => {
    const { container } = montar([["a", "b", "c", "d", "e"]]);
    const linha = container.querySelector('[data-linha-do-cartao="etiquetas"]')!;
    expect(linha.textContent).toContain("+3");
    expect(screen.queryByText("c")).toBeNull();
    expect(linha.getAttribute("title")).toBe("Tags: a · b · c · d · e");
  });
});
