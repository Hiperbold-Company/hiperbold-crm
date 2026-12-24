import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { campanhasQuePrendem, contatosQueRecusaramMarketingNaPlataforma } from "./consulta-de-audiencia";

/**
 * O PostgREST corta toda resposta em `max_rows`: as recusas de marketing e os
 * destinatários das campanhas vivas precisam ser lidos até a página vazia.
 * A URL sai do `postgrest-js` de verdade; o dublê aplica o cursor e o corte.
 */
const ORG = "org-1";
const n = (i: number) => String(i).padStart(6, "0");

interface Destinatario {
  id: string;
  contact_id: string;
  campaign_id: string;
  created_at: string;
}

/** Todos no MESMO instante, como a preparação grava em lote: quem desempata é o `id`. */
const destinatarios = (quantos: number, campaignId = "c-nova", de = 0, quando = "2026-12-01T10:00:00Z") =>
  Array.from({ length: quantos }, (_, i): Destinatario => ({
    id: `r-${n(de + i)}`,
    contact_id: `k-${n(de + i)}`,
    campaign_id: campaignId,
    created_at: quando,
  }));

function banco(linhas: Destinatario[], opcoes: { maxRows?: number; falhaNaPagina?: number } = {}) {
  const maxRows = opcoes.maxRows ?? 1000;
  let paginas = 0;
  const responder = (corpo: unknown, status = 200) =>
    new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
  return createClient("http://127.0.0.1:54321", "x".repeat(200), {
    global: {
      fetch: async (entrada: RequestInfo | URL) => {
        const url = new URL(String(entrada));
        if (url.pathname.endsWith("/campaigns")) {
          return responder([
            { id: "c-antiga", name: "Antiga", status: "paused" },
            { id: "c-nova", name: "Nova", status: "draft" },
          ]);
        }
        paginas += 1;
        if (paginas === opcoes.falhaNaPagina) return responder({ message: "caiu" }, 500);
        let saida = [...linhas];
        const cursor = url.searchParams
          .getAll("or")
          .map((o) => /^\(created_at\.gt\.([^,]+),and\(created_at\.eq\.[^,]+,id\.gt\.([^)]+)\)\)$/.exec(o))
          .find(Boolean);
        if (cursor) {
          const [, quando, id] = cursor;
          saida = saida.filter((l) => l.created_at > quando! || (l.created_at === quando && l.id > id!));
        }
        if (url.searchParams.get("order") === "created_at.asc,id.asc") {
          saida.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
        }
        const limite = Number(url.searchParams.get("limit") ?? maxRows);
        return responder(saida.slice(0, Math.min(limite, maxRows)));
      },
    },
  });
}

describe("recusas de marketing na plataforma", () => {
  it("lê além das mil primeiras, mesmo com max_rows menor que a página", async () => {
    for (const maxRows of [1000, 300]) {
      const r = await contatosQueRecusaramMarketingNaPlataforma(banco(destinatarios(2_350), { maxRows }), ORG);
      expect(r.size).toBe(2_350);
      expect(r.has("k-002349")).toBe(true);
    }
  });

  it("erro na segunda página falha fechado", async () => {
    await expect(
      contatosQueRecusaramMarketingNaPlataforma(banco(destinatarios(1_500), { falhaNaPagina: 2 }), ORG),
    ).rejects.toThrow("caiu");
  });
});

describe("quem já está em campanha viva", () => {
  it("enxerga o contato cuja única linha vem depois da milésima", async () => {
    const presos = await campanhasQuePrendem(banco(destinatarios(2_350)), ORG);
    expect(presos.size).toBe(2_350);
    expect(presos.get("k-002349")?.id).toBe("c-nova");
  });

  it("a campanha mais antiga é a que prende, com as linhas dela em outra página", async () => {
    const linhas = [
      ...destinatarios(1_200, "c-nova", 0, "2026-12-02T10:00:00Z"),
      { id: "r-999999", contact_id: "k-000000", campaign_id: "c-antiga", created_at: "2026-12-01T10:00:00Z" },
    ];
    const presos = await campanhasQuePrendem(banco(linhas), ORG);
    expect(presos.get("k-000000")?.id).toBe("c-antiga");
  });

  it("erro na segunda página falha fechado", async () => {
    await expect(
      campanhasQuePrendem(banco(destinatarios(1_500), { falhaNaPagina: 2 }), ORG),
    ).rejects.toThrow("caiu");
  });
});
