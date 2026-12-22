import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AvisoSemSmtp } from "@/components/admin/AvisoSemSmtp";
import { LgpdRiskBanner } from "@/components/admin/lgpd/LgpdRiskBanner";
import { FaixaDaCobranca } from "@/components/cobranca/FaixaDaCobranca";
import type { AdminLgpdRequest } from "@/hooks/useAdminLGPDRequests";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const fechar = () => fireEvent.click(screen.getByRole("button", { name: "Fechar aviso" }));
const pedidos = (...lista: Array<[string, string]>) =>
  lista.map(([id, risk_level]) => ({ id, risk_level, status: "processing" })) as unknown as AdminLgpdRequest[];

describe.each([false, true])("aviso de e-mail sem configurar (visual novo: %s)", (ligado) => {
  const faixa = <ProvedorDoRedesign ligado={ligado}><AvisoSemSmtp /></ProvedorDoRedesign>;

  it("fecha e continua fechado ao trocar de tela", () => {
    const tela = render(faixa);
    fechar();
    expect(screen.queryByRole("status")).toBeNull();
    tela.unmount();
    render(faixa);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("com o armazenamento do navegador bloqueado, aparece e não quebra ao fechar", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("bloqueado");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("bloqueado");
    });
    render(faixa);
    fechar();
    expect(screen.getByRole("status")).toBeTruthy();
  });
});

it("LGPD: fechada volta quando entra pedido novo ou um deles vence", () => {
  const { rerender } = render(<LgpdRiskBanner requests={pedidos(["a", "at_risk"], ["b", "at_risk"])} />);
  fechar();
  expect(screen.queryByRole("alert")).toBeNull();
  rerender(<LgpdRiskBanner requests={pedidos(["b", "at_risk"], ["a", "at_risk"])} />);
  expect(screen.queryByRole("alert"), "a ordem da lista não é mudança").toBeNull();
  rerender(<LgpdRiskBanner requests={pedidos(["a", "expired"], ["b", "at_risk"])} />);
  expect(screen.getByRole("alert")).toBeTruthy();
});

describe("cobrança", () => {
  it.each([
    { tipo: "avise_o_admin" as const },
    { tipo: "atraso" as const, desde: null, link: null },
    { tipo: "teste_acabou" as const, desde: null },
  ])("urgente ($tipo) não tem como fechar", (faixa) => {
    render(<FaixaDaCobranca faixa={faixa} orgId="a" />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Fechar aviso" })).toBeNull();
  });

  it.each([
    { tipo: "cancelada" as const },
    { tipo: "cancelamento" as const, ate: "2026-12-30T12:00:00Z" },
    { tipo: "teste" as const, dias: 5 },
  ])("informativa ($tipo) fecha só na empresa em que foi fechada", (faixa) => {
    const { rerender } = render(<FaixaDaCobranca faixa={faixa} orgId="a" />);
    fechar();
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<FaixaDaCobranca faixa={faixa} orgId="b" />);
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("cancelada fechada não esconde o atraso que veio depois", () => {
    const { rerender } = render(<FaixaDaCobranca faixa={{ tipo: "cancelada" }} orgId="a" />);
    fechar();
    rerender(<FaixaDaCobranca faixa={{ tipo: "atraso", desde: null, link: null }} orgId="a" />);
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
