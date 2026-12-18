/**
 * A regra do bloco "Origem" do negócio (`lib/leads/bloco-de-origem.ts`):
 *
 *  - a origem POR NEGÓCIO vem da mensagem que abriu o negócio, não do primeiro
 *    toque do contato;
 *  - sem dado do negócio, cai para o contato e diz "contato";
 *  - a cópia do contato em `crm_leads.source_metadata` (nascimento pela conversa)
 *    não passa por dado do negócio; o envio do formulário (`webhook_source_id`) passa;
 *  - campo vazio some; nada em lugar nenhum → `vazio`;
 *  - `mediaType` numérico (1/2) vira imagem/vídeo;
 *  - a miniatura só sai de `*.fbcdn.net` / `*.cdninstagram.com`.
 */
import { describe, expect, it } from "vitest";

import {
  miniaturaPermitida,
  tipoDeMidiaLegivel,
} from "@/lib/leads/atribuicao-de-anuncio";
import {
  comHierarquia,
  faltaNomeDoAnuncio,
  metadataEhDoNegocio,
  montarOrigemDoNegocio,
  type EntradaDaOrigem,
} from "@/lib/leads/bloco-de-origem";

const VAZIA: EntradaDaOrigem = {
  mensagem: null,
  metadataDoNegocio: {},
  camposDoNegocio: {},
  metadataDoContato: null,
};

/** O contato que chegou pelo anúncio A, meses atrás (primeiro toque). */
const CONTATO_ANUNCIO_A = {
  ad_platform: "meta_ads",
  ad_source_id: "clique-A",
  ad_id: "111",
  ad_title: "Anúncio A",
  ad_body: "Texto A",
  ad_source_url: "https://www.instagram.com/p/AAA/",
  ad_thumbnail_url: "https://scontent.cdninstagram.com/a.jpg",
  ad_captured_at: "2026-06-01T10:00:00Z",
  ad_raw: { mediaType: 2, sourceApp: "instagram" },
  utm_source: "ig",
};

describe("montarOrigemDoNegocio — por negócio vs. do contato", () => {
  it("o anúncio da mensagem que abriu o negócio vence o primeiro toque do contato", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      mensagem: {
        anuncio: {
          titulo: "Anúncio B",
          texto: "Texto B",
          ad_id: "222",
          url: "https://www.facebook.com/ads/B",
          miniatura: "https://scontent.xx.fbcdn.net/b.jpg",
          midia: "image",
          rede: "facebook",
        },
        ctwa_clid: "clique-B",
      },
      metadataDoContato: CONTATO_ANUNCIO_A,
    });
    expect(o.vazio).toBe(false);
    expect(o.anuncio).toMatchObject({
      de: "negocio",
      titulo: "Anúncio B",
      ad_id: "222",
      ctwa_clid: "clique-B",
      midia: "image",
      rede: "facebook",
      miniatura: "https://scontent.xx.fbcdn.net/b.jpg",
    });
  });

  it("sem dado do negócio, cai para o contato e diz que é do contato", () => {
    const o = montarOrigemDoNegocio({ ...VAZIA, metadataDoContato: CONTATO_ANUNCIO_A });
    expect(o.anuncio).toMatchObject({
      de: "contato",
      titulo: "Anúncio A",
      ad_id: "111",
      ctwa_clid: "clique-A",
      rede: "instagram",
      midia: "video",
    });
    expect(o.rastreio).toMatchObject({ de: "contato", utm_source: "ig" });
  });

  it("a CÓPIA do contato no source_metadata do negócio não vira dado do negócio", () => {
    // Nascimento pela conversa copia o source_metadata do contato para o negócio.
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      metadataDoNegocio: { ...CONTATO_ANUNCIO_A },
      metadataDoContato: CONTATO_ANUNCIO_A,
    });
    expect(o.anuncio?.de).toBe("contato");
    expect(o.rastreio?.de).toBe("contato");
  });

  it("a campanha de disparo no source_metadata do negócio não vira campanha de anúncio", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      metadataDoNegocio: { campaign_id: "c-interna", campaign_name: "Black Friday (disparo)" },
    });
    expect(o.vazio).toBe(true);
  });

  it("o envio do formulário (webhook_source_id) é dado do negócio", () => {
    const meta = { webhook_source_id: "w1", utm_source: "facebook", fbclid: "FB123", ad_id: "333", campaign_id: "999" };
    expect(metadataEhDoNegocio(meta)).toBe(true);
    const o = montarOrigemDoNegocio({ ...VAZIA, metadataDoNegocio: meta, metadataDoContato: CONTATO_ANUNCIO_A });
    expect(o.anuncio).toMatchObject({ de: "negocio", ad_id: "333", campanha_id: "999" });
    expect(o.rastreio).toMatchObject({ de: "negocio", utm_source: "facebook", fbclid: "FB123" });
  });

  it("procedência por GRUPO: UTMs do negócio e anúncio do contato aparecem juntos", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      camposDoNegocio: { utm_content: "Anúncio vídeo 3", utm_campaign: "Lançamento" },
      metadataDoContato: CONTATO_ANUNCIO_A,
    });
    expect(o.rastreio).toMatchObject({ de: "negocio", utm_content: "Anúncio vídeo 3", utm_campaign: "Lançamento" });
    expect(o.rastreio?.utm_source).toBeNull();
    expect(o.anuncio?.de).toBe("contato");
  });

  it("os campos do negócio vêm antes do envio do formulário", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      camposDoNegocio: { utm_source: "editado" },
      metadataDoNegocio: { webhook_source_id: "w1", utm_source: "capturado", gclid: "G1" },
    });
    expect(o.rastreio).toMatchObject({ utm_source: "editado", gclid: "G1" });
  });
});

describe("montarOrigemDoNegocio — campos vazios somem", () => {
  it("sem nada em lugar nenhum: vazio, sem grupo", () => {
    expect(montarOrigemDoNegocio(VAZIA)).toEqual({ anuncio: null, rastreio: null, vazio: true });
  });

  it("strings em branco, null e objetos não contam como dado", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      camposDoNegocio: { utm_source: "   ", utm_medium: null, gclid: { x: 1 } },
      metadataDoContato: { ad_platform: "", utm_campaign: "" },
    });
    expect(o.vazio).toBe(true);
  });

  it("só UTMs: sem grupo de anúncio, e só as chaves preenchidas", () => {
    const o = montarOrigemDoNegocio({ ...VAZIA, camposDoNegocio: { utm_source: "google", utm_medium: "cpc" } });
    expect(o.anuncio).toBeNull();
    expect(o.rastreio).toEqual({
      de: "negocio",
      utm_source: "google",
      utm_medium: "cpc",
      utm_campaign: null,
      utm_content: null,
      utm_term: null,
      fbclid: null,
      gclid: null,
      pagina: null,
    });
  });

  it("origem de site no contato entra como rastreamento, não como anúncio", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      metadataDoContato: { ad_platform: "site", utm_source: "newsletter", page_url: "https://loja.exemplo/oferta" },
    });
    expect(o.anuncio).toBeNull();
    expect(o.rastreio).toMatchObject({ de: "contato", utm_source: "newsletter", pagina: "https://loja.exemplo/oferta" });
  });

  it("página que não é https não aparece", () => {
    const o = montarOrigemDoNegocio({ ...VAZIA, camposDoNegocio: { page_url: "javascript:alert(1)", utm_source: "x" } });
    expect(o.rastreio?.pagina).toBeNull();
  });

  it("clique capturado na página não vira ctwa_clid", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      metadataDoContato: { ...CONTATO_ANUNCIO_A, ad_click_source: "site" },
    });
    expect(o.anuncio?.ctwa_clid).toBeNull();
  });
});

describe("tipo de mídia legível", () => {
  it("o número do protocolo vira palavra: 2 = vídeo, 1 = imagem", () => {
    expect(tipoDeMidiaLegivel(2)).toBe("video");
    expect(tipoDeMidiaLegivel(1)).toBe("image");
    expect(tipoDeMidiaLegivel("2")).toBe("video");
  });
  it("texto em qualquer caixa; desconhecido e 0 viram null", () => {
    expect(tipoDeMidiaLegivel("VIDEO")).toBe("video");
    expect(tipoDeMidiaLegivel("image")).toBe("image");
    expect(tipoDeMidiaLegivel(0)).toBeNull();
    expect(tipoDeMidiaLegivel("carrossel")).toBeNull();
    expect(tipoDeMidiaLegivel(undefined)).toBeNull();
  });
  it("contato antigo da UAZAPI: o número só no payload cru vira vídeo no bloco", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      metadataDoContato: { ad_platform: "meta_ads", ad_id: "1", ad_raw: { mediaType: 1 } },
    });
    expect(o.anuncio?.midia).toBe("image");
  });
});

describe("miniatura só dos servidores de imagem da Meta", () => {
  it.each([
    "https://scontent.xx.fbcdn.net/v/t1/a.jpg",
    "https://fbcdn.net/a.jpg",
    "https://scontent-gru1-1.cdninstagram.com/a.jpg",
    "https://cdninstagram.com/a.jpg",
  ])("aceita %s", (url) => {
    expect(miniaturaPermitida(url)).toBe(url);
  });

  it.each([
    "https://fbcdn.net.evil.com/a.jpg",
    "https://evilfbcdn.net/a.jpg",
    "https://cdn.example/a.jpg",
    "http://scontent.xx.fbcdn.net/a.jpg",
    "javascript:alert(1)",
    "",
    null,
  ])("recusa %s", (url) => {
    expect(miniaturaPermitida(url)).toBeNull();
  });

  it("o bloco não leva miniatura de host recusado", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      metadataDoContato: { ...CONTATO_ANUNCIO_A, ad_thumbnail_url: "https://rastreador.exemplo/pixel.gif" },
    });
    expect(o.anuncio?.miniatura).toBeNull();
    expect(o.anuncio?.titulo).toBe("Anúncio A");
  });
});

describe("mídia e rede do mesmo anúncio", () => {
  const MENSAGEM_ANTIGA = { anuncio: { titulo: "Anúncio A", texto: null, ad_id: "111" }, ctwa_clid: null };

  it("mesmo anúncio: mídia e rede vêm do contato, o resto segue do negócio, o clique não se empresta", () => {
    const o = montarOrigemDoNegocio({ ...VAZIA, mensagem: MENSAGEM_ANTIGA, metadataDoContato: CONTATO_ANUNCIO_A });
    expect(o.anuncio).toMatchObject({ de: "negocio", ad_id: "111", midia: "video", rede: "instagram", ctwa_clid: null });
  });

  it("anúncio diferente: nada vem do contato", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      mensagem: { anuncio: { titulo: "B", texto: null, ad_id: "222" }, ctwa_clid: null },
      metadataDoContato: CONTATO_ANUNCIO_A,
    });
    expect(o.anuncio).toMatchObject({ de: "negocio", ad_id: "222", midia: null, rede: null });
  });

  it("a rede não é deduzida do link: sem o app no payload, fica sem rede", () => {
    const o = montarOrigemDoNegocio({
      ...VAZIA,
      metadataDoContato: { ...CONTATO_ANUNCIO_A, ad_raw: { mediaType: 2 } },
    });
    expect(o.anuncio?.url).toBe("https://www.instagram.com/p/AAA/");
    expect(o.anuncio?.rede).toBeNull();
  });
});

describe("rede e nomes", () => {
  it("a hierarquia completa nomes e ids sem sobrescrever o que veio gravado", () => {
    const base = montarOrigemDoNegocio({
      ...VAZIA,
      metadataDoNegocio: { webhook_source_id: "w", ad_id: "1", campaign_name: "Gravada" },
    });
    expect(faltaNomeDoAnuncio(base)).toBe(true);
    const o = comHierarquia(base, {
      adName: "Vídeo 3",
      adsetId: "55",
      adsetName: "Público frio",
      campaignId: "77",
      campaignName: "Da plataforma",
    });
    expect(o.anuncio).toMatchObject({
      ad_nome: "Vídeo 3",
      conjunto_id: "55",
      conjunto_nome: "Público frio",
      campanha_id: "77",
      campanha_nome: "Gravada",
    });
    expect(faltaNomeDoAnuncio(o)).toBe(false);
  });

  it("sem ad_id não há o que perguntar à plataforma", () => {
    const o = montarOrigemDoNegocio({ ...VAZIA, camposDoNegocio: { utm_source: "x" } });
    expect(faltaNomeDoAnuncio(o)).toBe(false);
  });
});
