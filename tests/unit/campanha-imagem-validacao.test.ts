/**
 * Campanha com imagem: as réguas puras que o upload, o PATCH da campanha e o envio usam.
 *
 * - o tipo vem dos BYTES do arquivo, nunca do `type` que o navegador declara (um .exe renomeado
 *   para .jpg chega com `image/jpeg`);
 * - o caminho da imagem mora em `{org}/campanhas/{campanha}/…` e não escapa desse prefixo: um
 *   caminho de outra organização ou de outra campanha é recusado no PATCH e no envio.
 */
import { describe, expect, it } from "vitest";

import { detectarImagem, MIMES_DA_IMAGEM_DA_CAMPANHA, TETO_DA_IMAGEM_BYTES } from "@/lib/campanhas/imagem";
import { isCampaignMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const OUTRA_CAMPANHA = "44444444-4444-4444-8444-444444444444";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const GIF = new TextEncoder().encode("GIF89a....");
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

describe("detectarImagem", () => {
  it("⭐ reconhece JPEG e PNG pelos bytes", () => {
    expect(detectarImagem(JPEG)).toBe("image/jpeg");
    expect(detectarImagem(PNG)).toBe("image/png");
  });

  it("⭐ recusa o resto (GIF, SVG, executável, vazio, curto demais)", () => {
    expect(detectarImagem(GIF)).toBeNull();
    expect(detectarImagem(SVG)).toBeNull();
    expect(detectarImagem(EXE)).toBeNull();
    expect(detectarImagem(new Uint8Array())).toBeNull();
    expect(detectarImagem(new Uint8Array([0xff, 0xd8]))).toBeNull();
  });

  it("vocabulário e teto: só JPG/PNG, até 5 MB (o limite da Meta para imagem)", () => {
    expect([...MIMES_DA_IMAGEM_DA_CAMPANHA].sort()).toEqual(["image/jpeg", "image/png"]);
    expect(TETO_DA_IMAGEM_BYTES).toBe(5 * 1024 * 1024);
  });
});

describe("isCampaignMediaPathOwnedBy", () => {
  it("⭐ aceita o caminho da própria campanha", () => {
    expect(isCampaignMediaPathOwnedBy(`${ORG}/campanhas/${CAMPANHA}/abc.jpg`, ORG, CAMPANHA)).toBe(true);
  });

  it("⭐ recusa caminho de outra organização ou de outra campanha", () => {
    expect(isCampaignMediaPathOwnedBy(`${OUTRA_ORG}/campanhas/${CAMPANHA}/abc.jpg`, ORG, CAMPANHA)).toBe(false);
    expect(isCampaignMediaPathOwnedBy(`${ORG}/campanhas/${OUTRA_CAMPANHA}/abc.jpg`, ORG, CAMPANHA)).toBe(false);
  });

  it("⭐ recusa escape do prefixo (`..`, `%2e`, barra dupla, barra invertida)", () => {
    for (const p of [
      `${ORG}/campanhas/${CAMPANHA}/../${OUTRA_CAMPANHA}/abc.jpg`,
      `${ORG}/campanhas/${CAMPANHA}/%2e%2e/abc.jpg`,
      `${ORG}/campanhas/${CAMPANHA}//abc.jpg`,
      `${ORG}/campanhas/${CAMPANHA}/a\\b.jpg`,
      `${ORG}/campanhas/${CAMPANHA}`,
      `${ORG}/campanhas/${CAMPANHA}/`,
    ]) {
      expect(isCampaignMediaPathOwnedBy(p, ORG, CAMPANHA), p).toBe(false);
    }
  });

  it("caminho de conversa não serve de imagem de campanha", () => {
    expect(isCampaignMediaPathOwnedBy(`${ORG}/conversa-1/abc.jpg`, ORG, CAMPANHA)).toBe(false);
  });
});
