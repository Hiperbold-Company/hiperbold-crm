// @vitest-environment node
// lib/propostas/pdf-da-proposta.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TAMANHO_MAXIMO_DA_FOTO } from "@/lib/catalogo/fotos";

import type * as PdfDoDocumento from "./documento/pdf-do-documento";
import type { CampoFaltando } from "./documento/documento-da-proposta";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mocks: Record<string, any> = vi.hoisted(() => ({
  montarDocumentoDaProposta: vi.fn(),
  renderDocumentoPdf: vi.fn(),
  marcaDaOrganizacaoParaPdf: vi.fn(),
}));

const estado: { camposFaltando: CampoFaltando[] } = vi.hoisted(() => ({ camposFaltando: [] }));

vi.mock("./documento/documento-da-proposta", async (importOriginal) => {
  const original = (await importOriginal()) as Record<string, unknown>;
  return { ...original, montarDocumentoDaProposta: mocks.montarDocumentoDaProposta };
});
vi.mock("./documento/pdf-do-documento", () => ({ renderDocumentoPdf: mocks.renderDocumentoPdf }));
vi.mock("./marca-da-organizacao-para-pdf", () => ({
  marcaDaOrganizacaoParaPdf: mocks.marcaDaOrganizacaoParaPdf,
}));

/** DNS falso: público por padrão. */
const dns = vi.hoisted(() => ({ nomes: {} as Record<string, string> }));
vi.mock("node:dns/promises", () => {
  const lookup = async (host: string) => [{ address: dns.nomes[host] ?? "93.184.216.34", family: 4 }];
  return { lookup, default: { lookup } };
});

import { montarPdfDaProposta, type PropostaParaPdf } from "./pdf-da-proposta";

const ORG_ID = "22222222-2222-4222-8222-222222222222";

function propostaBase(slug: string | null): PropostaParaPdf {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    contact_id: "contato-1",
    titulo: "Site da imobiliária",
    versao: 1,
    condicoes: "50% no aceite",
    template_slug: slug,
    secoes_editadas: null,
    briefing_json: { project: { name: "Site da imobiliária" } },
    total_cents: 350000,
    moeda: "BRL",
    prazo_dias_uteis: 30,
    valid_until: "2026-12-31",
    created_at: "2026-09-26T00:00:00.000Z",
  };
}

function montarAdmin(imagemUrl: string | null = null) {
  return {
    from: vi.fn((tabela: string) => {
      if (tabela === "crm_proposal_items") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: async () => ({
                  data: [
                    {
                      descricao: "Site institucional",
                      quantidade: 1,
                      preco_unitario_cents: 350000,
                      desconto_cents: 0,
                      product_id: imagemUrl ? "prod-1" : null,
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (tabela === "contacts") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { name: "Maria", display_name: "Maria", email: null, phone_number: null },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (tabela === "catalog_products") {
        return {
          select: () => ({
            eq: () => ({ in: async () => ({ data: [{ id: "prod-1", imagem_url: imagemUrl }], error: null }) }),
          }),
        };
      }
      throw new Error(`tabela inesperada no mock: ${tabela}`);
    }),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  estado.camposFaltando = [];
  mocks.montarDocumentoDaProposta.mockImplementation(
    async (_db: unknown, _org: string, proposta: PropostaParaPdf) => {
      if (!proposta.template_slug) return null;
      return {
        modelo: { slug: proposta.template_slug },
        secoes: [{ id: "resumo", body: "Projeto: [a definir]", faltantes: [] }],
        pendencias: estado.camposFaltando.map((c) => c.caminho),
        camposFaltando: estado.camposFaltando,
      };
    },
  );
  mocks.marcaDaOrganizacaoParaPdf.mockResolvedValue({ appName: "Loja X", accentHex: "#111111", logoUrl: null });
  mocks.renderDocumentoPdf.mockImplementation(async () => Buffer.from("%PDF-1.4 proposta"));
});

describe("montarPdfDaProposta", () => {
  it("sem permitirPendencias, campo faltando recusa com o motivo", async () => {
    estado.camposFaltando = [
      { caminho: "project.name", rotulo: "Nome do projeto", onde: "briefing", secoes: ["resumo"] },
    ];
    const resultado = await montarPdfDaProposta(montarAdmin() as never, ORG_ID, propostaBase("site"), {
      numero: 1,
      ano: 2026,
      t: (texto: string) => texto,
    });
    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.motivo).toContain("Faltam 1 campo(s)");
    expect(mocks.renderDocumentoPdf).not.toHaveBeenCalled();
  });

  it("com permitirPendencias, campo faltando devolve ok", async () => {
    estado.camposFaltando = [
      { caminho: "project.name", rotulo: "Nome do projeto", onde: "briefing", secoes: ["resumo"] },
    ];
    const resultado = await montarPdfDaProposta(montarAdmin() as never, ORG_ID, propostaBase("site"), {
      numero: 1,
      ano: 2026,
      t: (texto: string) => texto,
      permitirPendencias: true,
    });
    expect(resultado.ok).toBe(true);
    if (resultado.ok) expect(resultado.buffer.length).toBeGreaterThan(0);
    expect(mocks.renderDocumentoPdf).toHaveBeenCalled();
  });

  it("sem modelo recusa nos dois casos", async () => {
    const admin = montarAdmin() as never;
    const semOpcao = await montarPdfDaProposta(admin, ORG_ID, propostaBase(null), {
      numero: null,
      ano: null,
      t: (texto: string) => texto,
    });
    expect(semOpcao.ok).toBe(false);
    if (!semOpcao.ok) expect(semOpcao.motivo).toContain("modelo da proposta");

    const comOpcao = await montarPdfDaProposta(admin, ORG_ID, propostaBase(null), {
      numero: null,
      ano: null,
      t: (texto: string) => texto,
      permitirPendencias: true,
    });
    expect(comOpcao.ok).toBe(false);
    if (!comOpcao.ok) expect(comOpcao.motivo).toContain("modelo da proposta");
    expect(mocks.renderDocumentoPdf).not.toHaveBeenCalled();
  });
});

describe("a foto do item é baixada aqui, com a guarda, e o PDF recebe os bytes", () => {
  // PNG 1x1 válido: o renderizador de verdade precisa conseguir abri-lo.
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const EM_BYTES = `data:image/png;base64,${PNG.toString("base64")}`;
  const URL_DA_FOTO = "https://cdn.exemplo.com/foto.png";

  afterEach(() => {
    dns.nomes = {};
    vi.unstubAllGlobals();
  });

  async function fotoNoPdf(imagemUrl: string, rede: typeof fetch) {
    const spy = vi.fn(rede);
    vi.stubGlobal("fetch", spy);
    const r = await montarPdfDaProposta(montarAdmin(imagemUrl) as never, ORG_ID, propostaBase("site"), {
      numero: 1,
      ano: 2026,
      t: (texto: string) => texto,
    });
    // A foto nunca barra o envio.
    expect(r.ok).toBe(true);
    return { foto: mocks.renderDocumentoPdf.mock.calls[0][0].itens[0].imagemUrl as string | null, spy };
  }

  it("foto pública entra em bytes, inclusive depois de um desvio público", async () => {
    expect((await fotoNoPdf(URL_DA_FOTO, async () => new Response(PNG))).foto).toBe(EM_BYTES);
    mocks.renderDocumentoPdf.mockClear();
    const { foto } = await fotoNoPdf(URL_DA_FOTO, async (alvo) =>
      String(alvo) === URL_DA_FOTO
        ? new Response(null, { status: 302, headers: { location: "https://img.exemplo.com/f.png" } })
        : new Response(PNG),
    );
    expect(foto).toBe(EM_BYTES);
  });

  it("nome público que resolve para IP interno: item sem foto e nenhuma requisição", async () => {
    dns.nomes = { "cdn.exemplo.com": "169.254.169.254" };
    const { foto, spy } = await fotoNoPdf(URL_DA_FOTO, async () => new Response(PNG));
    expect(foto).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("desvio para a rede interna: item sem foto, e o endereço interno não é buscado", async () => {
    const { foto, spy } = await fotoNoPdf(
      URL_DA_FOTO,
      async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } }),
    );
    expect(foto).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("arquivo acima do teto, que não é imagem ou queda de rede: item sem foto", async () => {
    const casos: Array<typeof fetch> = [
      async () => new Response(Buffer.concat([PNG, Buffer.alloc(TAMANHO_MAXIMO_DA_FOTO)])),
      async () => new Response("<html>"),
      async () => Promise.reject(new Error("caiu")),
    ];
    for (const caso of casos) {
      mocks.renderDocumentoPdf.mockClear();
      expect((await fotoNoPdf(URL_DA_FOTO, caso)).foto).toBeNull();
    }
  });

  it("o renderizador de verdade desenha a foto recebida em bytes", async () => {
    const { renderDocumentoPdf } = await vi.importActual<typeof PdfDoDocumento>(
      "./documento/pdf-do-documento",
    );
    const pdf = (imagemUrl: string | null) =>
      renderDocumentoPdf({
        titulo: "P", numero: 1, ano: 2026, versao: 1, destinatario: { nome: "Maria" }, secoes: [],
        itens: [{ descricao: "Item", quantidade: 1, precoUnitarioCents: 100, descontoCents: 0, imagemUrl }],
        totalCents: 100, moeda: "BRL", validUntil: null, condicoes: null,
        marca: { app_name: "Loja", accent_hex: null, logoUrl: null },
      });
    expect((await pdf(EM_BYTES)).includes("/Subtype /Image")).toBe(true);
    expect((await pdf(null)).includes("/Subtype /Image")).toBe(false);
  });
});
