/**
 * D-251 — as duas réguas puras da imagem da campanha que faltavam:
 *
 * - a LEGENDA: com imagem, o texto da campanha vira legenda, e a legenda do
 *   WhatsApp vai até 1024 caracteres. Uma regra só, usada pelo servidor e pela tela;
 * - o CAMINHO: `{org}/campanhas/{campanha}/{uuid}.{jpg|png}`, reconhecido só pela
 *   organização (quem encaminha a mensagem da campanha não conhece a campanha).
 */
import { describe, expect, it } from "vitest";

import { campanhaDoCaminhoDaImagem, legendaPassaDoTeto, TETO_DA_LEGENDA } from "./imagem";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const ARQUIVO = "44444444-4444-4444-8444-444444444444";

describe("legenda com imagem", () => {
  it("o teto é 1024", () => {
    expect(TETO_DA_LEGENDA).toBe(1024);
  });

  it("1024 passa; 1025 passa do teto", () => {
    expect(legendaPassaDoTeto("a".repeat(1024))).toBe(false);
    expect(legendaPassaDoTeto("a".repeat(1025))).toBe(true);
  });

  it("mede o texto sem os espaços das pontas (o mesmo trim do envio)", () => {
    expect(legendaPassaDoTeto(`   ${"a".repeat(1024)}\n\n`)).toBe(false);
    expect(legendaPassaDoTeto("")).toBe(false);
  });
});

describe("caminho da imagem da campanha", () => {
  const caminho = (nome = `${ARQUIVO}.jpg`, org = ORG, campanha = CAMPANHA) => `${org}/campanhas/${campanha}/${nome}`;

  it("devolve o id da campanha para o caminho que o servidor grava (jpg e png)", () => {
    expect(campanhaDoCaminhoDaImagem(caminho(), ORG)).toBe(CAMPANHA);
    expect(campanhaDoCaminhoDaImagem(caminho(`${ARQUIVO}.png`), ORG)).toBe(CAMPANHA);
  });

  it("caminho de OUTRA organização é recusado", () => {
    expect(campanhaDoCaminhoDaImagem(caminho(undefined, OUTRA_ORG), ORG)).toBeNull();
  });

  it("organização vazia nunca casa", () => {
    expect(campanhaDoCaminhoDaImagem(`/campanhas/${CAMPANHA}/${ARQUIVO}.jpg`, "")).toBeNull();
  });

  it.each([
    ["pasta da conversa", `${ORG}/${CAMPANHA}/${ARQUIVO}.jpg`],
    ["subpasta", `${ORG}/campanhas/${CAMPANHA}/sub/${ARQUIVO}.jpg`],
    ["segmento vazio (//)", `${ORG}/campanhas//${CAMPANHA}/${ARQUIVO}.jpg`],
    ["escape (..)", `${ORG}/campanhas/${CAMPANHA}/../${ARQUIVO}.jpg`],
    ["escape para outra organização", `${ORG}/campanhas/../../${OUTRA_ORG}/campanhas/${CAMPANHA}/${ARQUIVO}.jpg`],
    ["campanha que não é UUID", `${ORG}/campanhas/promo/${ARQUIVO}.jpg`],
    ["nome que não é UUID", `${ORG}/campanhas/${CAMPANHA}/foto.jpg`],
    ["extensão fora de jpg/png", `${ORG}/campanhas/${CAMPANHA}/${ARQUIVO}.gif`],
    ["percent-encoding", `${ORG}/campanhas/${CAMPANHA}/%2e%2e${ARQUIVO}.jpg`],
    ["barra invertida", `${ORG}/campanhas/${CAMPANHA}\\${ARQUIVO}.jpg`],
    ["caractere de controle", `${ORG}/campanhas/${CAMPANHA}/${ARQUIVO}.jpg\u0000`],
    ["pasta que não é campanhas", `${ORG}/leads/${CAMPANHA}/${ARQUIVO}.jpg`],
  ])("malformado (%s) é recusado", (_rotulo, path) => {
    expect(campanhaDoCaminhoDaImagem(path, ORG)).toBeNull();
  });
});
