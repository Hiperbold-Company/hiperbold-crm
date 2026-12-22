/**
 * O detalhe da auditoria mostra o User Agent inteiro. Ele saía cortado com reticências, e o
 * `title` não alcança quem está no celular: é justamente o dado que diz de qual aparelho partiu.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const UA =
  "Mozilla/5.0 (Linux; Android 15; SM-S928B Build/AP3A.240905.015.A2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";

vi.mock("@/hooks/useAdminAuditEntry", () => ({
  useAdminAuditEntry: () => ({
    isLoading: false,
    isError: false,
    data: {
      data: {
        entry: {
          id: "e1",
          organization_id: null,
          action: "tenant.updated",
          actor_user_id: null,
          resource_type: null,
          resource_id: null,
          metadata: {},
          request_id: "req-1",
          created_at: "2026-12-21T12:00:00Z",
          acting_as_platform_admin: false,
          bypassed_rls: false,
          actor_ip: "203.0.113.7",
          actor_user_agent: UA,
        },
        tenant: null,
        actor: null,
      },
    },
  }),
}));

import { AuditDetailClient } from "@/app/admin/(protected)/audit/[entryId]/_client";

afterEach(cleanup);

it("o User Agent quebra em linhas, sem reticências", () => {
  render(<AuditDetailClient entryId="e1" />);
  const valor = screen.getByText(UA);
  expect(valor.className.split(/\s+/)).not.toContain("truncate");
  expect(valor.className).toContain("break-all");
});
