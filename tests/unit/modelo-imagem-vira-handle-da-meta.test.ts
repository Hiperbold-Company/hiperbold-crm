import { afterEach, describe, expect, it, vi } from "vitest";

import {
  caminhoNoNossoStorage,
  prepararCabecalhoParaMeta,
} from "@/lib/channels/meta/cabecalho-para-handle";
import { ErroDeModelosDaGraph } from "@/lib/channels/templates-graph";

/**
 * MODELO COM IMAGEM NO CABEÇALHO: A META EXIGE O HANDLE DO UPLOAD, NÃO UM LINK.
 *
 * ─── O que estava quebrado (medido na produção em 10/12/2026) ────────────────
 *
 * A tela subia a imagem para o NOSSO storage e mandava o link assinado em
 * `example.header_handle`. A Meta não baixa link nesse campo: ela exige o
 * identificador devolvido pela Resumable Upload API (`/{app_id}/uploads` e
 * depois `/{upload_id}`). Todo modelo com imagem criado pelo CRM era recusado.
 *
 * ─── O que este arquivo prova ────────────────────────────────────────────────
 *
 * 1. imagem do nosso storage, da MESMA organização, sobe pela Resumable Upload
 *    API e o `header_handle` vira o `h` que a Meta devolveu;
 * 2. link de OUTRA organização, de outro host ou de endereço interno é recusado
 *    SEM chamada de rede nenhuma (o link vem do corpo do pedido);
 * 3. o que já é handle, e componente sem imagem, passam intocados;
 * 4. imagem que veio da própria Meta (edição de modelo sincronizado) é baixada
 *    só dos hosts dela, sem seguir redirecionamento;
 * 5. recusa da Meta no upload sai como `ErroDeModelosDaGraph` com o status dela.
 *
 * Medir: `pnpm exec vitest run tests/unit/modelo-imagem-vira-handle-da-meta.test.ts`
 */

const SUPABASE = "https://projeto.supabase.co";
const ORG = "d500642e-ccde-46e6-90bd-94868f35c11a";
const OUTRA_ORG = "11111111-2222-3333-4444-555555555555";
const BASE = "https://graph.facebook.com/v23.0";
const TOKEN = "token-da-sessao";

const linkAssinado = (org: string, arquivo = "5f6010dc-e544-4ee7-bcf6-7f713897e40f.jpg") =>
  `${SUPABASE}/storage/v1/object/sign/whatsapp-media/${org}/templates/${arquivo}?token=abc.def`;

const cabecalho = (handle: string) => ({
  type: "HEADER",
  format: "IMAGE",
  example: { header_handle: [handle] },
});
const CORPO = { type: "BODY", text: "Olá, {{1}}!", example: { body_text: [["Ana"]] } };

const BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A Meta respondendo as três etapas do upload, na ordem. */
function metaQueAceita() {
  return vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.startsWith(`${BASE}/app`)) return json({ id: "APP-123" });
    if (u.startsWith(`${BASE}/APP-123/uploads`)) return json({ id: "upload:SESSAO-1" });
    if (u.startsWith(`${BASE}/upload:SESSAO-1`)) return json({ h: "4::HANDLE-DA-META" });
    throw new Error(`chamada inesperada: ${u}`);
  });
}

const chamadas = (f: ReturnType<typeof vi.fn>) =>
  f.mock.calls.map(([url, init]) => ({ url: String(url), init: (init ?? {}) as RequestInit }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("caminhoNoNossoStorage", () => {
  it("devolve o caminho do bucket quando o link é da MESMA organização", () => {
    expect(caminhoNoNossoStorage(linkAssinado(ORG), ORG, SUPABASE)).toBe(`${ORG}/templates/5f6010dc-e544-4ee7-bcf6-7f713897e40f.jpg`);
  });

  it("recusa link de outra organização, outro host ou caminho com '..'", () => {
    expect(caminhoNoNossoStorage(linkAssinado(OUTRA_ORG), ORG, SUPABASE)).toBeNull();
    expect(
      caminhoNoNossoStorage(linkAssinado(ORG).replace(SUPABASE, "https://outro.supabase.co"), ORG, SUPABASE),
    ).toBeNull();
    expect(
      caminhoNoNossoStorage(
        `${SUPABASE}/storage/v1/object/sign/whatsapp-media/${ORG}/templates/../../${OUTRA_ORG}/x.jpg?token=a`,
        ORG,
        SUPABASE,
      ),
    ).toBeNull();
    expect(
      caminhoNoNossoStorage(`${SUPABASE}/storage/v1/object/sign/whatsapp-media/${ORG}/conversa/x.jpg`, ORG, SUPABASE),
    ).toBeNull();
    expect(caminhoNoNossoStorage("não é url", ORG, SUPABASE)).toBeNull();
    // Dupla codificação: decodificada uma vez, ainda carrega `%2e%2e%2f`.
    expect(
      caminhoNoNossoStorage(
        `${SUPABASE}/storage/v1/object/sign/whatsapp-media/${ORG}/templates/%252e%252e%252f${OUTRA_ORG}%252fx.jpg`,
        ORG,
        SUPABASE,
      ),
    ).toBeNull();
    // Só o nome que a rota de upload gera: `{uuid}.{jpg|png}`.
    expect(caminhoNoNossoStorage(linkAssinado(ORG, "qualquer.jpg"), ORG, SUPABASE)).toBeNull();
  });
});

describe("prepararCabecalhoParaMeta", () => {
  it("⭐ imagem do nosso storage sobe pela Resumable Upload API e vira o handle da Meta", async () => {
    const fetchImpl = metaQueAceita();
    const baixar = vi.fn(async () => ({ bytes: BYTES, tipo: "image/jpeg" }));

    const saida = await prepararCabecalhoParaMeta({
      components: [cabecalho(linkAssinado(ORG)), CORPO],
      organizationId: ORG,
      token: TOKEN,
      base: BASE,
      supabaseUrl: SUPABASE,
      baixar,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    // Baixou do NOSSO bucket, pelo caminho — nunca buscando o link na rede.
    expect(baixar).toHaveBeenCalledWith(`${ORG}/templates/5f6010dc-e544-4ee7-bcf6-7f713897e40f.jpg`);

    const [app, sessao, envio] = chamadas(fetchImpl);
    expect(app!.url).toBe(`${BASE}/app`);
    expect((app!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);

    const u = new URL(sessao!.url);
    expect(`${u.origin}${u.pathname}`).toBe(`${BASE}/APP-123/uploads`);
    expect(u.searchParams.get("file_length")).toBe(String(BYTES.length));
    expect(u.searchParams.get("file_type")).toBe("image/jpeg");
    expect(sessao!.init.method).toBe("POST");
    expect((sessao!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);

    expect(envio!.url).toBe(`${BASE}/upload:SESSAO-1`);
    expect(envio!.init.method).toBe("POST");
    const h = envio!.init.headers as Record<string, string>;
    expect(h.Authorization).toBe(`OAuth ${TOKEN}`);
    expect(h.file_offset).toBe("0");
    expect(new Uint8Array(envio!.init.body as ArrayBuffer | Uint8Array)).toEqual(BYTES);

    expect(saida).toEqual([cabecalho("4::HANDLE-DA-META"), CORPO]);
  });

  it("⭐ link de OUTRA organização é recusado sem tocar a rede nem o storage", async () => {
    const fetchImpl = vi.fn();
    const baixar = vi.fn();

    await expect(
      prepararCabecalhoParaMeta({
        components: [cabecalho(linkAssinado(OUTRA_ORG)), CORPO],
        organizationId: ORG,
        token: TOKEN,
        base: BASE,
        supabaseUrl: SUPABASE,
        baixar,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/^meta_modelo_imagem_recusada/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(baixar).not.toHaveBeenCalled();
  });

  it("⭐ endereço interno ou host qualquer é recusado sem tocar a rede (o link vem do corpo)", async () => {
    for (const link of [
      "http://169.254.169.254/latest/meta-data/x.jpg",
      "https://exemplo.com/imagem.jpg",
      "http://scontent.whatsapp.net/v/x.jpg", // host da Meta, mas sem https
      "https://scontent.whatsapp.net.atacante.com/x.jpg",
    ]) {
      const fetchImpl = vi.fn();
      await expect(
        prepararCabecalhoParaMeta({
          components: [cabecalho(link)],
          organizationId: ORG,
          token: TOKEN,
          base: BASE,
          supabaseUrl: SUPABASE,
          baixar: vi.fn(),
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
        link,
      ).rejects.toThrow(/^meta_modelo_imagem_recusada/);
      expect(fetchImpl, link).not.toHaveBeenCalled();
    }
  });

  it("o que já é handle, e componente sem imagem, passam intocados e sem rede", async () => {
    const fetchImpl = vi.fn();
    const entrada = [
      cabecalho("4::JA-E-HANDLE"),
      { type: "HEADER", format: "TEXT", text: "Oi" },
      CORPO,
      { type: "FOOTER", text: "rodapé" },
    ];
    const saida = await prepararCabecalhoParaMeta({
      components: entrada,
      organizationId: ORG,
      token: TOKEN,
      base: BASE,
      supabaseUrl: SUPABASE,
      baixar: vi.fn(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(saida).toEqual(entrada);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("imagem que veio da própria Meta (edição) é baixada do host dela, sem seguir redirecionamento", async () => {
    const daMeta = "https://scontent.whatsapp.net/v/t61.29466-34/imagem.jpg?ccb=1";
    const aceita = metaQueAceita();
    const fetchImpl = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      if (String(url) === daMeta) return new Response(BYTES, { status: 200, headers: { "Content-Type": "image/jpeg" } });
      return aceita(url);
    });
    const baixar = vi.fn();

    const saida = await prepararCabecalhoParaMeta({
      components: [cabecalho(daMeta), CORPO],
      organizationId: ORG,
      token: TOKEN,
      base: BASE,
      supabaseUrl: SUPABASE,
      baixar,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const primeira = chamadas(fetchImpl)[0]!;
    expect(primeira.url).toBe(daMeta);
    expect(primeira.init.redirect).toBe("error");
    // O token da sessão não vai para o CDN.
    expect(JSON.stringify(primeira.init.headers ?? {})).not.toContain(TOKEN);
    expect(baixar).not.toHaveBeenCalled();
    expect(saida).toEqual([cabecalho("4::HANDLE-DA-META"), CORPO]);
  });

  it("⭐ recusa da Meta no upload sai como ErroDeModelosDaGraph com o status e a mensagem dela", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.startsWith(`${BASE}/app`)) return json({ id: "APP-123" });
      return json({ error: { message: "(#100) Invalid parameter", code: 100, type: "OAuthException" } }, 400);
    });

    const erro = await prepararCabecalhoParaMeta({
      components: [cabecalho(linkAssinado(ORG))],
      organizationId: ORG,
      token: TOKEN,
      base: BASE,
      supabaseUrl: SUPABASE,
      baixar: vi.fn(async () => ({ bytes: BYTES, tipo: "image/jpeg" })),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(ErroDeModelosDaGraph);
    expect((erro as ErroDeModelosDaGraph).status).toBe(400);
    expect((erro as ErroDeModelosDaGraph).message).toContain("Invalid parameter");
  });
});
