import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PareamentoPorSessao } from "./PareamentoPorSessao";

/** A sessão que não sai de STARTING: a janela girava para sempre, sem saída (oficial 1.146). */
let status = "STARTING";

beforeEach(() => {
  status = "STARTING";
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ data: { status } }), { status: 200 })),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const passar = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

function montar(podeForcarNaEspera?: boolean) {
  const forcar = vi.fn(async () => {});
  render(
    <PareamentoPorSessao
      sessionId="s1"
      podeForcarNaEspera={podeForcarNaEspera}
      onConnected={() => {}}
      onForcePair={forcar}
    />,
  );
  return forcar;
}

describe("pareamento parado em STARTING", () => {
  it("antes de 30 s espera; depois oferece novo QR, que só descarta o pareamento com confirmação", async () => {
    const forcar = montar();
    await passar(27_000);
    expect(screen.getByText("Preparando o código…")).toBeInTheDocument();
    await passar(4_000);
    fireEvent.click(screen.getByRole("button", { name: "Gerar novo QR" }));
    expect(forcar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await passar(0);
    expect(forcar).toHaveBeenCalledWith("s1");
    // Nova espera, novo prazo.
    expect(screen.getByText("Preparando o código…")).toBeInTheDocument();
  });

  it("quem não pode descartar o pareamento só vê o aviso", async () => {
    montar(false);
    await passar(31_000);
    expect(screen.getByText(/está demorando mais que o normal/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Gerar novo QR" })).toBeNull();
  });

  it("o QR que chega depois do prazo aparece, no lugar do aviso", async () => {
    montar();
    await passar(31_000);
    status = "SCAN_QR_CODE";
    await passar(3_000);
    expect(screen.queryByText(/não subiu no tempo esperado/)).toBeNull();
    expect(screen.getByAltText("QR Code para conectar WhatsApp")).toBeInTheDocument();
  });
});
