/**
 * A falha do banco nas etiquetas chega com frase nossa, sem o texto do banco. O agente de IA precisa
 * reconhecê-la como falha interna mesmo assim: lida como recusa, "Tente de novo" o faria repetir a ferramenta.
 */
import { expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { falhaInternaParaOModelo } from "@/lib/mcp/falha-interna";
import { adicionarEtiquetasAoContato } from "@/lib/tags/etiquetas-do-contato";

it("falha do banco ao gravar etiquetas: interna para o modelo, sem o texto do banco", async () => {
  const falha = { data: null, error: { message: "canceling statement due to statement timeout" } };
  const q = { select: () => q, eq: () => q, maybeSingle: async () => falha };

  const erro = await adicionarEtiquetasAoContato({
    supabase: { from: () => q } as never,
    organizationId: "org",
    contactId: "c1",
    tags: ["vip"],
  }).catch((e: unknown) => e);

  expect((erro as Error).message).toBe("Não foi possível ler ou gravar as etiquetas agora. Tente de novo.");
  expect(falhaInternaParaOModelo({ organizationId: "org", requestId: "r" }, "crm_manage_tags", erro)).toContain(
    "não repita a tentativa",
  );
});
