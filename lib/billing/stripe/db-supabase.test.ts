import { describe, expect, it, vi } from "vitest";

import { dbDaStripePlanos } from "./db-supabase";

describe("dbDaStripePlanos.nomeDaOrganizacao", () => {
  it("lê display_name (organizations não tem coluna name) e cai no id sem nome", async () => {
    const select = vi.fn();
    const admin = (linha: unknown) =>
      ({
        from: () => ({
          select: (c: string) => {
            select(c);
            return { eq: () => ({ maybeSingle: async () => ({ data: linha, error: null }) }) };
          },
        }),
      }) as unknown as Parameters<typeof dbDaStripePlanos>[0];
    expect(await dbDaStripePlanos(admin({ display_name: " Imobiliária Exemplo " })).nomeDaOrganizacao("org-1")).toBe("Imobiliária Exemplo");
    expect(select).toHaveBeenCalledWith("display_name");
    expect(await dbDaStripePlanos(admin(null)).nomeDaOrganizacao("org-1")).toBe("org-1");
  });
});
