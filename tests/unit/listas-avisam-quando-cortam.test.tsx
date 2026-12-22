import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { listPeopleHandler } from "@/lib/crm-b2b/people-handler";
import { CompaniesListClient } from "@/app/app/companies/_client";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

afterEach(() => vi.unstubAllGlobals());

function bancoCom(total: number) {
  let teto = 0;
  const q = {
    select: () => q,
    eq: () => q,
    order: () => q,
    limit: (n: number) => {
      teto = n;
      return q;
    },
    then: (ok: (v: unknown) => unknown) =>
      ok({ data: Array.from({ length: Math.min(total, teto) }, (_, i) => ({ id: String(i) })), error: null }),
  };
  return { from: () => q };
}

describe("lista cortada diz que há mais", () => {
  it.each([
    { total: 50, has_more: false },
    { total: 51, has_more: true },
  ])("pessoas: com $total no banco, has_more é $has_more", async ({ total, has_more }) => {
    const r = await listPeopleHandler(bancoCom(total) as never, { organization_id: "org", requestId: "r" } as never);
    expect(r.people).toHaveLength(50);
    expect(r.has_more).toBe(has_more);
  });

  it("a tela de empresas mostra o aviso quando o servidor diz que há mais", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ data: [], meta: { has_more: true } }) })));
    render(<CompaniesListClient />);
    expect(await screen.findByText(/Há mais empresas/)).toBeTruthy();
  });
});
