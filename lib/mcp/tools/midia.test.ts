/**
 * `crm_upload_conversation_media` — a ferramenta que faltava para o envio de
 * arquivo sem link público (#5836).
 *
 * O que se mede aqui, e por quê:
 *
 *  - o PDF válido devolve um `storage_path` que o ENVIO aceita — conferido pela
 *    régua real da posse (`isMediaPathOwnedBy`), não por prefixo de string;
 *  - tipo fora da allowlist e base64 inválido recusam ANTES de tocar o banco ou
 *    o storage (nada é gravado, nada é lido);
 *  - acima do teto recusa SEM decodificar: o `Buffer.from(..., "base64")` não
 *    chega a ser chamado com o conteúdo — um base64 de 300 MB não pode virar
 *    outro tanto de memória;
 *  - a conversa de OUTRA organização é `not_found` e nada sobe (a sabotagem que
 *    derruba este caso é remover o filtro de `organization_id`);
 *  - a ferramenta aparece no inventário servido pelo MCP, com a entrada de
 *    catálogo ao lado (a rota `/api/v1/mcp/tools` e o `tools/list`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { uploadMock } = vi.hoisted(() => ({
  uploadMock: vi.fn(async (_path: string, _bytes: Buffer, _opts?: unknown) => ({ error: null })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ upload: uploadMock }) } }),
}));

import { ApiError } from "@/lib/api/types";
import { allTools } from "@/lib/mcp/tools";
import { catalogEntry } from "@/lib/mcp/tools/catalog";
import { isMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";
import { MAX_MEDIA_BASE64_CHARS } from "@/lib/messaging/media/upload-da-conversa";
import type { McpContext } from "@/lib/mcp/types";

import { crmUploadConversationMedia, tipoPeloConteudo } from "./midia";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "99999999-9999-4999-8999-999999999999";
const CONVERSA_A = "44444444-4444-4444-8444-444444444444";
const CONVERSA_B = "55555555-5555-4555-8555-555555555555";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n", "latin1");

type LinhaDeConversa = { id: string; organization_id: string };

/**
 * O banco fake FILTRA de verdade, como o Postgres: `eq` restringe o conjunto e
 * `maybeSingle` devolve a linha só se todos os filtros casarem.
 *
 * Isto é o que dá dente ao caso "organização A na conversa de B": com um fake
 * que devolve `null` de olhos fechados, a remoção do filtro de
 * `organization_id` (a sabotagem) passaria despercebida — o teste estaria
 * medindo o próprio mock. Aqui, sem o filtro, a conversa de B é encontrada e o
 * upload começa: o caso (d) denuncia.
 */
function bancoDeConversas(linhas: LinhaDeConversa[]) {
  let filtros: Array<[string, unknown]> = [];
  const eq = vi.fn((coluna: string, valor: unknown) => {
    filtros.push([coluna, valor]);
    return { eq, maybeSingle };
  });
  const maybeSingle = vi.fn(async () => ({
    data: linhas.find((l) => filtros.every(([c, v]) => (l as Record<string, unknown>)[c] === v)) ?? null,
    error: null,
  }));
  const select = vi.fn(() => ({ eq, maybeSingle }));
  const from = vi.fn(() => {
    filtros = [];
    return { select };
  });
  return { supabase: { from } as unknown as McpContext["supabase"], from, select, eq, maybeSingle };
}

const contexto = (supabase: McpContext["supabase"], organizationId = ORG_A): McpContext =>
  ({
    organizationId,
    role: "agent",
    actor: { type: "api_token", id: "tok" },
    apiTokenId: "tok",
    tokenScopes: ["mcp:write"],
    requestId: "req-3956",
    supabase,
  }) as unknown as McpContext;

const pedido = (extra: Record<string, unknown> = {}) => ({
  conversation_id: CONVERSA_A,
  filename: "diagnostico.pdf",
  mime_type: "application/pdf",
  content_base64: PDF.toString("base64"),
  ...extra,
});

beforeEach(() => {
  uploadMock.mockClear();
  uploadMock.mockImplementation(async () => ({ error: null }));
});

describe("crm_upload_conversation_media — o caminho do PDF válido", () => {
  it("devolve o storage_path que o ENVIO aceita, com nome, mime e tamanho do que foi gravado", async () => {
    const banco = bancoDeConversas([{ id: CONVERSA_A, organization_id: ORG_A }]);

    const saida = (await crmUploadConversationMedia.handler(
      pedido() as never,
      contexto(banco.supabase),
    )) as Record<string, unknown>;

    const caminho = saida.storage_path as string;
    // A régua é a MESMA do envio (`sendMessageHandler`), não um `startsWith` do teste.
    expect(isMediaPathOwnedBy(caminho, ORG_A, CONVERSA_A)).toBe(true);
    expect(caminho).toMatch(new RegExp(`^${ORG_A}/${CONVERSA_A}/out-[0-9a-f-]+\\.pdf$`));
    expect(saida).toMatchObject({
      media_filename: "diagnostico.pdf",
      media_mime: "application/pdf",
      media_size_bytes: PDF.length,
      kind: "document",
    });
    // O objeto gravado é o arquivo DECODIFICADO, no caminho devolvido.
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(uploadMock.mock.calls[0]?.[0]).toBe(caminho);
    expect(Buffer.compare(uploadMock.mock.calls[0]?.[1] as Buffer, PDF)).toBe(0);
  });

  it("confere a posse ANTES de subir: a consulta é por conversa E organização", async () => {
    const banco = bancoDeConversas([{ id: CONVERSA_A, organization_id: ORG_A }]);

    await crmUploadConversationMedia.handler(pedido() as never, contexto(banco.supabase));

    expect(banco.from).toHaveBeenCalledWith("conversations");
    // Duas igualdades: o id da conversa e a organização ativa (o filtro explícito
    // que vale também no ramo do token, onde a RLS sozinha devolveria zero linha).
    expect(banco.eq).toHaveBeenCalledWith("id", CONVERSA_A);
    expect(banco.eq).toHaveBeenCalledWith("organization_id", ORG_A);
  });

  it("organização A não sobe mídia na conversa de B: nada é gravado", async () => {
    // A conversa EXISTE no banco — pertence a B. O contexto é da organização A,
    // e o filtro explícito de `organization_id` é quem a esconde (no ramo do
    // token não há cookie de sessão, então a RLS sozinha não faria isso).
    const banco = bancoDeConversas([{ id: CONVERSA_B, organization_id: ORG_B }]);
    const ctx = contexto(banco.supabase, ORG_A);

    const erro = await crmUploadConversationMedia
      .handler(pedido({ conversation_id: CONVERSA_B }) as never, ctx)
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect(erro).toBeInstanceOf(ApiError);
    expect(erro).toMatchObject({ status: 404, code: "not_found" });
    expect((erro as Error).message).toMatch(/Conversa não encontrada/);
    expect(uploadMock).not.toHaveBeenCalled();
  });
});

describe("crm_upload_conversation_media — recusas antes de gravar", () => {
  it("tipo fora da allowlist recusa (415) sem tocar o banco nem o storage", async () => {
    const banco = bancoDeConversas([{ id: CONVERSA_A, organization_id: ORG_A }]);

    const erro = await crmUploadConversationMedia
      .handler(pedido({ mime_type: "text/html" }) as never, contexto(banco.supabase))
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect(erro).toMatchObject({ status: 415, code: "unsupported_media_type" });
    // A posse é conferida antes do mime (a ORDEM da rota, preservada), mas o
    // que importa para o critério é que NADA é gravado.
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("base64 inválido recusa limpo (422), sem gravar arquivo truncado", async () => {
    // `Buffer.from(x, "base64")` é tolerante e descartaria o lixo em silêncio —
    // o arquivo chegaria truncado no aparelho do cliente. A forma é conferida antes.
    const banco = bancoDeConversas([{ id: CONVERSA_A, organization_id: ORG_A }]);

    for (const lixo of ["não é base64", "AAAAA", "AA=A"]) {
      const erro = await crmUploadConversationMedia
        .handler(pedido({ content_base64: lixo }) as never, contexto(banco.supabase))
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(erro, lixo).toMatchObject({ status: 422, code: "validation_failed" });
    }
    expect(banco.from).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("acima do teto recusa (413) SEM decodificar o conteúdo", async () => {
    const banco = bancoDeConversas([{ id: CONVERSA_A, organization_id: ORG_A }]);
    // Um caractere a mais que o teto, sem decodificar: ~14 MB de string, que
    // seria ~10,5 MB de Buffer se a conferência viesse depois.
    // Um bloco base64 acima do teto de caracteres: a contagem recusa antes de
    // o conteúdo virar Buffer (o teto de caracteres vem do teto de bytes).
    const gigante = "A".repeat(MAX_MEDIA_BASE64_CHARS + 4);
    const espiao = vi.spyOn(Buffer, "from");

    const erro = await crmUploadConversationMedia
      .handler(pedido({ content_base64: gigante }) as never, contexto(banco.supabase))
      .then(
        () => null,
        (e: unknown) => e,
      );

    expect(erro).toMatchObject({ status: 413, code: "payload_too_large" });
    expect((erro as Error).message).toMatch(/10MB/);
    // A prova de "sem decodificar": nenhuma chamada de decodificação base64.
    expect(espiao.mock.calls.some((args: unknown[]) => args[1] === "base64")).toBe(false);
    expect(banco.from).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
    espiao.mockRestore();
  });
});

describe("crm_upload_conversation_media — o que vai para a auditoria", () => {
  it("nem o conteúdo do documento nem o nome do arquivo entram no log", () => {
    const redigido = crmUploadConversationMedia.redigirParaAuditoria?.({
      conversation_id: CONVERSA_A,
      filename: "laudo-Maria-da-Silva.pdf",
      mime_type: "application/pdf",
      content_base64: PDF.toString("base64"),
    });

    const serializado = JSON.stringify(redigido ?? {});
    expect(serializado).not.toContain("Maria");
    expect(serializado).not.toContain(PDF.toString("base64"));
    expect(redigido).toMatchObject({ conversation_id: CONVERSA_A, mime_type: "application/pdf" });
  });
});

describe("crm_upload_conversation_media — inventário do MCP", () => {
  it("está no catálogo de ferramentas servido (tools/list) e tem entrada de catálogo", () => {
    const ferramenta = allTools.find((t) => t.name === "crm_upload_conversation_media");
    expect(ferramenta, "a ferramenta não está em allTools — o /api/mcp não a lista").toBeDefined();
    expect(ferramenta).toMatchObject({ category: "write", requiresRole: "agent", requiresScope: "mcp:write" });

    const entrada = catalogEntry("crm_upload_conversation_media");
    expect(entrada, "sem entrada em lib/mcp/tools/catalogo a tela não vê a capacidade").toBeDefined();
    // `critico` de propósito: o arquivo não é apagável pela tela e é o primeiro
    // passo de um envio — não nasce ligado com o pacote.
    expect(entrada).toMatchObject({ risco: "critico", category: "write" });
    expect(entrada?.rotulo.length ?? 0).toBeGreaterThan(0);
    expect(entrada?.explicacao.length ?? 0).toBeGreaterThan(40);
  });
});

describe("crm_upload_conversation_media — o tipo vem do conteúdo (fork Hiperbold)", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
  const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf-8");
  const HTML = Buffer.from("<!doctype html><html><body><script>alert(1)</script></body></html>", "utf-8");

  const recusa = async (extra: Record<string, unknown>) => {
    const banco = bancoDeConversas([{ id: CONVERSA_A, organization_id: ORG_A }]);
    return crmUploadConversationMedia
      .handler(pedido(extra) as never, contexto(banco.supabase))
      .then(
        () => null,
        (e: unknown) => e,
      );
  };

  it("SVG declarado como image/png é recusado (415) e nada é gravado", async () => {
    const erro = await recusa({ mime_type: "image/png", content_base64: SVG.toString("base64") });
    expect(erro).toMatchObject({ status: 415, code: "unsupported_media_type" });
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("HTML declarado como application/pdf é recusado (415) e nada é gravado", async () => {
    const erro = await recusa({ content_base64: HTML.toString("base64") });
    expect(erro).toMatchObject({ status: 415, code: "unsupported_media_type" });
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("PNG declarado como PDF é recusado: declarado e real precisam concordar", async () => {
    const erro = await recusa({ content_base64: PNG.toString("base64") });
    expect(erro).toMatchObject({ status: 415, code: "unsupported_media_type" });
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("PNG real declarado como image/png é gravado com o tipo farejado", async () => {
    const banco = bancoDeConversas([{ id: CONVERSA_A, organization_id: ORG_A }]);
    const saida = (await crmUploadConversationMedia.handler(
      pedido({ mime_type: "image/png", filename: "foto.png", content_base64: PNG.toString("base64") }) as never,
      contexto(banco.supabase),
    )) as { media_mime: string };
    expect(saida.media_mime).toBe("image/png");
    expect(uploadMock).toHaveBeenCalledTimes(1);
  });
});

describe("tipoPeloConteudo reconhece WebP e GIF (material da empresa)", () => {
  const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
  const GIF87 = Buffer.from("GIF87a\x01\x00\x01\x00", "latin1");
  const GIF89 = Buffer.from("GIF89a\x01\x00\x01\x00", "latin1");

  it("WebP pelo contêiner RIFF....WEBP, e RIFF de outra coisa não", () => {
    expect(tipoPeloConteudo(new Uint8Array(WEBP))).toBe("image/webp");
    const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WAVEfmt ")]);
    expect(tipoPeloConteudo(new Uint8Array(wav))).toBeNull();
    // Arquivo curto demais para ter o "WEBP" nos bytes 8-11.
    expect(tipoPeloConteudo(new Uint8Array(Buffer.from("RIFF")))).toBeNull();
  });

  it("GIF nas duas versões (GIF87a e GIF89a), e \"GIF8\" solto não", () => {
    expect(tipoPeloConteudo(new Uint8Array(GIF87))).toBe("image/gif");
    expect(tipoPeloConteudo(new Uint8Array(GIF89))).toBe("image/gif");
    expect(tipoPeloConteudo(new Uint8Array(Buffer.from("GIF8xa", "latin1")))).toBeNull();
  });

  it("a ferramenta do MCP segue fechada em PDF/PNG/JPEG: WebP e GIF reais são recusados (415)", async () => {
    for (const [mime, bytes] of [
      ["image/webp", WEBP],
      ["image/gif", GIF89],
    ] as const) {
      const banco = bancoDeConversas([{ id: CONVERSA_A, organization_id: ORG_A }]);
      const erro = await crmUploadConversationMedia
        .handler(pedido({ mime_type: mime, content_base64: bytes.toString("base64") }) as never, contexto(banco.supabase))
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(erro).toMatchObject({ status: 415, code: "unsupported_media_type" });
    }
    expect(uploadMock).not.toHaveBeenCalled();
  });
});
