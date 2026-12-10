import { describe, expect, it } from "vitest";

import { fonteDoFeedNaTela, urlMascarada } from "@/lib/catalogo/fonte-do-feed";

/**
 * A URL DO FEED pode levar o token do sistema da revenda. Inteira só para quem
 * pode editar (`manager`+); abaixo disso a tela recebe só o host — e é o
 * SERVIDOR que mascara, então o token nem chega ao navegador de quem atende.
 */
const LINHA = {
  url: "https://usuario:senha@loja.com.br:8443/api/estoque.json?token=SEGREDO123",
  formato: "json",
  ultima_leitura_em: null,
  ultimo_resumo: null,
  falhas_seguidas: 0,
  ultimo_erro: null,
};
const formatarData = (iso: string) => iso;

describe("a URL do feed na tela", () => {
  it("abaixo de manager: só o host, sem token, caminho nem credencial", () => {
    const tela = fonteDoFeedNaTela(LINHA, { podeVerUrl: false, formatarData });

    expect(tela.url).toBe("loja.com.br:8443/••••");
    expect(tela.url).not.toContain("SEGREDO123");
    expect(tela.url).not.toContain("senha");
    expect(tela.url).not.toContain("estoque");
  });

  it("controle: manager+ vê a URL inteira (é quem a edita)", () => {
    expect(fonteDoFeedNaTela(LINHA, { podeVerUrl: true, formatarData }).url).toBe(LINHA.url);
  });

  it("URL ilegível vira a máscara, nunca o texto cru", () => {
    expect(urlMascarada("não é url ?token=x")).toBe("••••");
  });
});

describe("a última leitura na tela", () => {
  it("traz a data completa e a relativa, cada uma pelo seu formatador", () => {
    const tela = fonteDoFeedNaTela(
      { ...LINHA, ultima_leitura_em: "2026-12-03T10:00:00.000Z" },
      { podeVerUrl: true, formatarData: () => "03/12/2026 07:00", formatarRelativo: () => "há 2 horas" },
    );
    expect(tela.ultimaLeitura).toBe("03/12/2026 07:00");
    expect(tela.ultimaLeituraRelativa).toBe("há 2 horas");
  });

  it("nunca leu: as duas vêm nulas", () => {
    const tela = fonteDoFeedNaTela(LINHA, { podeVerUrl: true, formatarData });
    expect(tela.ultimaLeitura).toBeNull();
    expect(tela.ultimaLeituraRelativa).toBeNull();
  });

  it("preserva formato xml na tela", () => {
    const tela = fonteDoFeedNaTela({ ...LINHA, formato: "xml" }, { podeVerUrl: true, formatarData });
    expect(tela.formato).toBe("xml");
  });
});
