/**
 * D-172 NO V2: o aviso de coexistência do cartão do número oficial reaproveita a `nota` dos diálogos
 * (aviso informativo), e o cartão ganha `secao`/`secao-titulo`. Desligado, nenhuma marca. O bloco CSS
 * "redesign: d172 coexistência" fica antes dos blocos da onda 5. NÃO prova a aparência: jsdom não pinta.
 */
import fs from "node:fs";
import path from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const getMock = vi.fn();
vi.mock("@/lib/api/client", () => ({ apiClient: { get: (...a: unknown[]) => getMock(...a), post: vi.fn() } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: () => undefined }));
vi.mock("sonner", () => ({ toast: { success: () => undefined, error: () => undefined } }));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: async () => undefined }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { NumeroOficialCard } from "@/components/connections/NumeroOficialCard";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const coexistencia = {
  data: { disponivel: true, status: "PENDING", codeVerificationStatus: "VERIFIED", precisaRegistrar: true, coexistencia: true },
};

function montar(ligado: boolean) {
  getMock.mockResolvedValue(coexistencia);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProvedorDoRedesign ligado={ligado}>
        <NumeroOficialCard />
      </ProvedorDoRedesign>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
});

describe("D-172 no v2 — aviso de coexistência", () => {
  it("ligado: o aviso é a `nota` dos diálogos (com o ícone) e o cartão é uma `secao`", async () => {
    montar(true);
    const aviso = await screen.findByTestId("numero-em-coexistencia");
    expect(aviso.getAttribute("data-rd-dialogos")).toBe("nota");
    expect(aviso.querySelector(":scope > svg")).not.toBeNull();
    expect(screen.getByTestId("numero-oficial").getAttribute("data-rd-dialogos")).toBe("secao");
    expect(screen.getByText("Número na Meta").getAttribute("data-rd-dialogos")).toBe("secao-titulo");
    expect(screen.queryByText("Registrar número")).toBeNull();
  });

  it("desligado: o mesmo aviso, sem marca nenhuma", async () => {
    const { container } = montar(false);
    await screen.findByTestId("numero-em-coexistencia");
    expect(container.querySelector("[data-rd-dialogos]")).toBeNull();
  });

  it("o bloco CSS fica antes da onda 5 e só pinta sob a chave ligada", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    const ini = css.indexOf("/* redesign: d172 coexistência ───");
    const fim = css.indexOf("/* redesign: d172 coexistência — fim");
    expect(ini).toBeGreaterThan(-1);
    expect(fim).toBeGreaterThan(ini);
    expect(fim).toBeLessThan(css.indexOf("/* redesign: onda5 plataforma ───"));
    const regras = css.slice(ini, fim).split("\n").filter((l) => /\{\s*$/.test(l));
    expect(regras.length).toBeGreaterThan(0);
    for (const r of regras) expect(r.startsWith('[data-redesign="ligado"]')).toBe(true);
  });
});
