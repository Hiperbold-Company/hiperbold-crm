/**
 * LGPD NO ADMIN: O PEDIDO RECUSADO NÃO ABRE A FAIXA DE RISCO (#6740).
 *
 * O `LgpdRiskBanner` filtrando `new Set(["completed", "failed"])` tratava o
 * `refused` como aberto e mostrava a faixa para um pedido que já terminou.
 * Agora a faixa lê `STATUS_ENCERRADOS_SET`, derivado de `STATUS_ENCERRADOS`.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => texto,
}));

import { LgpdRiskBanner } from "@/components/admin/lgpd/LgpdRiskBanner";
import type { AdminLgpdRequest } from "@/hooks/useAdminLGPDRequests";
import { STATUS_ENCERRADOS_SET } from "@/lib/lgpd/status-encerrados";
import { STATUS_ENCERRADOS } from "@/lib/lgpd/types";

function pedido(overrides: Partial<AdminLgpdRequest> = {}): AdminLgpdRequest {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    organization_id: "22222222-2222-4222-8222-222222222222",
    request_type: "redact",
    status: "received",
    received_at: "2026-10-01T12:00:00.000Z",
    due_at: "2026-10-05T00:00:00.000Z",
    completed_at: null,
    contact_id: null,
    external_customer_id: null,
    attempts: 0,
    emergency: false,
    scope: "contact",
    error_message: null,
    tenant_name: "Organização Teste",
    tenant_slug: "org-teste",
    risk_level: "ok",
    ...overrides,
  };
}

afterEach(cleanup);

describe("LGPD no admin: pedido recusado não entra em risco", () => {
  it("STATUS_ENCERRADOS_SET deriva de STATUS_ENCERRADOS", () => {
    expect([...STATUS_ENCERRADOS_SET].sort()).toEqual([...STATUS_ENCERRADOS].sort());
    expect(STATUS_ENCERRADOS_SET.has("refused")).toBe(true);
  });

  it("pedido recusado com prazo em risco não abre a faixa", () => {
    const { container } = render(
      <LgpdRiskBanner requests={[pedido({ status: "refused", risk_level: "at_risk" })]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("controle: pedido aberto em risco continua abrindo a faixa", () => {
    render(<LgpdRiskBanner requests={[pedido({ status: "received", risk_level: "at_risk" })]} />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});
