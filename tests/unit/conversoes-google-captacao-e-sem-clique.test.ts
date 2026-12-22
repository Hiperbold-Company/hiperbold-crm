/**
 * Clique de iPhone no formulário (gbraid/wbraid), IDs do Google Ads no webhook,
 * origem Google sem clique, "Hoje" no fuso da empresa e o sufixo da Meta.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { inicioDoPeriodo, lerHistorico, lerFiltros } from "@/lib/conversoes/historico";
import { lerAtribuicao } from "@/lib/conversoes/leitura-da-atribuicao";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { normalizarUtm } from "@/lib/leads/origem-do-site";
import { SUFIXO_META } from "@/lib/plataformas-de-anuncio/rastreio/contrato";
import { mapElementorPayload } from "@/lib/webhooks/elementor";
import { extrairAtribuicaoDoInbound, mapInboundPayload } from "@/lib/webhooks/inbound";

const mocks = vi.hoisted(() => ({ enviar: vi.fn(), admin: vi.fn(), credencial: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/plataformas-de-anuncio/credenciais", () => ({ lerCredencial: mocks.credencial }));
vi.mock("@/lib/plataformas-de-anuncio/registry", () => ({
  ehPlataformaConhecida: (p: string) => ["google_ads", "meta_ads"].includes(p),
  transporteDe: () => ({ enviar: mocks.enviar }),
}));
const { conversaoDeVendaHandler } = await import("@/lib/conversoes/envio.handler");

describe("formulário com clique de iPhone", () => {
  it.each(["gbraid", "wbraid"])("%s vira atribuição Google, sem virar gclid", (chave) => {
    const mapped = mapInboundPayload({ nome: "Ana", [chave]: "0AAAAAo-AbC" });
    expect(mapped.custom_fields).toEqual({});
    const atribuicao = extrairAtribuicaoDoInbound(mapped.source_metadata);
    expect(atribuicao).toMatchObject({ plataforma: "google_ads", sourceId: "0AAAAAo-AbC" });
    expect(atribuicao!.bruto.click_identifiers).toEqual({ [chave]: "0AAAAAo-AbC" });
  });
  it("só gclid mantém o retrato de antes", () => {
    expect(extrairAtribuicaoDoInbound({ gclid: "G1" })!.bruto).toEqual({ gclid: "G1" });
  });
  it("macro não resolvida não vira clique", () => {
    const mapped = mapInboundPayload({ gclid: "{gclid}" });
    expect(mapped.source_metadata).toEqual({});
    expect(extrairAtribuicaoDoInbound({ gclid: "{gclid}" })).toBeNull();
  });
});

describe("IDs do Google Ads no webhook", () => {
  it("vão para a origem, e o que não é número é descartado", () => {
    const mapped = mapInboundPayload({
      google_campaign_id: "123",
      google_adgroup_id: "{adgroupid}",
      google_customer_id: "123-456-7890",
    });
    expect(mapped.custom_fields).toEqual({});
    expect(mapped.source_metadata).toEqual({
      google_campaign_id: "123",
      google_customer_id: "1234567890",
    });
  });
  it("o Elementor segue a mesma regra", () => {
    const mapped = mapElementorPayload({
      fields: {
        google_ad_id: { id: "google_ad_id", type: "hidden", value: "77" },
        gbraid: { id: "gbraid", type: "hidden", value: "AbC" },
      },
    });
    expect(mapped.source_metadata).toMatchObject({ google_ad_id: "77", gbraid: "AbC" });
  });
});

describe("sufixo da Meta", () => {
  it("todos os parâmetros dele são lidos pela captura do site", () => {
    const chaves = [...new URLSearchParams(SUFIXO_META).keys()];
    const lidas = normalizarUtm(Object.fromEntries(chaves.map((c) => [c, "x"])));
    expect(Object.keys(lidas).sort()).toEqual([...chaves].sort());
  });
});

describe("Hoje no fuso da empresa", () => {
  const agora = new Date("2026-09-27T02:00:00Z"); // 26/09, 23h em Brasília
  it("começa na meia-noite da empresa", () => {
    expect(inicioDoPeriodo("hoje", agora, "America/Sao_Paulo")).toBe("2026-09-26T03:00:00.000Z");
    expect(inicioDoPeriodo("hoje", agora, "UTC")).toBe("2026-09-27T00:00:00.000Z");
  });
  it("o histórico lê o fuso da organização", async () => {
    const gte = vi.fn();
    const admin = {
      from: (tabela: string) => {
        const q: Record<string, unknown> = {};
        for (const m of ["select", "eq", "order", "range", "ilike", "in", "not"]) q[m] = () => q;
        q.gte = (...args: unknown[]) => (gte(...args), q);
        q.maybeSingle = async () => ({ data: { timezone: "America/Manaus" }, error: null });
        q.then = (ok: (v: unknown) => unknown) =>
          Promise.resolve({ data: [], error: null, count: 0, tabela }).then(ok);
        return q;
      },
    };
    await lerHistorico(admin as never, "org", lerFiltros({ periodo: "hoje" }), agora);
    expect(gte).toHaveBeenCalledWith("attempted_at", "2026-09-26T04:00:00.000Z");
  });
});

/** Contato e venda de um banco falso; o livro-razão guarda o que o handler grava. */
let contato: Record<string, unknown>;
let registros: Record<string, Record<string, unknown>>;
const admin = {
  from: (tabela: string) => {
    const filtros: Record<string, unknown> = {};
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => ((filtros[k] = v), q),
      maybeSingle: async () => ({
        data:
          tabela === "contacts"
            ? contato
            : tabela === "crm_leads"
              ? {
                  id: "lead",
                  status: "won",
                  value_cents: 100_00,
                  currency: "BRL",
                  closed_at: "2026-09-27T09:00:00.000Z",
                  contact_id: "contato",
                }
              : (registros[String(filtros.event_name)] ?? null),
        error: null,
      }),
      upsert: async (d: Record<string, unknown>) => {
        registros[String(d.event_name)] = { ...registros[String(d.event_name)], ...d };
        return { error: null };
      },
    };
    return q;
  },
};
const linha: EventRow = {
  id: "e",
  entity_id: "lead",
  entity_kind: "crm_lead",
  organization_id: "org",
  event_type: "lead.won",
  payload: {},
  metadata: {},
  attempts: 0,
  consumed_by: [],
  created_at: "2026-09-27T10:00:00.000Z",
};
const site = { ad_platform: "site", ad_source_id: null, utm_source: "google", utm_medium: "cpc" };
const comTelefone = (enviarTelefone: boolean) => ({
  ok: true,
  credencial: { google: { enviarTelefone, modoDeValorDaVenda: "obrigatorio" } },
});

describe("venda do Google sem clique", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registros = {};
    contato = { phone_number: "+5531999998888", source_metadata: site };
    mocks.admin.mockReturnValue(admin);
    mocks.enviar.mockResolvedValue({ tipo: "ok" });
    mocks.credencial.mockResolvedValue(comTelefone(true));
  });

  it("sai pelo telefone, uma vez só", async () => {
    await conversaoDeVendaHandler.handle(linha);
    await conversaoDeVendaHandler.handle(linha);
    expect(mocks.enviar).toHaveBeenCalledTimes(1);
    expect(mocks.enviar).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        cliqueDeOrigem: "",
        identificadoresGoogle: undefined,
        telefone: "5531999998888",
        eventoId: "lead:Purchase",
      }),
    );
  });

  it("sem o envio do telefone ligado, não envia e diz por quê", async () => {
    mocks.credencial.mockResolvedValue(comTelefone(false));
    await conversaoDeVendaHandler.handle(linha);
    expect(mocks.enviar).not.toHaveBeenCalled();
    expect(registros.Purchase).toMatchObject({
      status: "skipped",
      reason: "google_sem_clique_sem_telefone",
    });
  });

  it.each([
    ["utm_source sozinho", { ad_platform: "site", utm_source: "google" }, {}],
    ["origem deduzida pelo horário", { ...site, origem_inferida_por: "horario" }, {}],
    ["campaign_id é também da Meta", { ad_platform: "site", campaign_id: "1" }, {}],
    ["contato anonimizado", site, { is_anonymized: true }],
    ["contato bloqueado", site, { is_blocked: true }],
    ["contato pessoal", site, { is_personal: true }],
    ["recusou marketing", site, { consent: { marketing: { declined_at: "2026-01-01" } } }],
  ])("não atribui: %s", async (_nome, source_metadata, extra) => {
    contato = { phone_number: "+5531999998888", source_metadata, ...extra };
    expect(await lerAtribuicao(admin as never, "org", "contato")).toMatchObject({
      temAtribuicao: false,
    });
  });
});
