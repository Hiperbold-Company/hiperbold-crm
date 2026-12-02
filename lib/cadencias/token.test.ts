import { afterEach, describe, expect, it, vi } from "vitest";

import { exigirSegredoDoLink, signCadenciaLink, VALIDADE_DO_PIXEL_SEGUNDOS, verifyCadenciaLink } from "./token";

const destinatario = { destinatario_id: "00000000-0000-4000-8000-000000000009" };
const corpoDe = (token: string) => JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString("utf8")) as Record<string, unknown>;

afterEach(() => vi.unstubAllEnvs());
describe("links de cadência separados por finalidade", () => {
  it("pixel não autoriza descadastro e descadastro não autoriza pixel", () => {
    vi.stubEnv("INTERNAL_SECRET", "segredo-sintetico-da-prova-cadencias");
    const abertura = signCadenciaLink(destinatario, "abertura");
    const descadastro = signCadenciaLink(destinatario, "descadastro");
    expect(verifyCadenciaLink(abertura, "abertura")).toEqual(destinatario);
    expect(verifyCadenciaLink(descadastro, "descadastro")).toEqual(destinatario);
    expect(verifyCadenciaLink(abertura, "descadastro")).toBeNull();
    expect(verifyCadenciaLink(descadastro, "abertura")).toBeNull();
  });
  it("o descadastro carrega só o id opaco do destinatário: nenhum id de inscrição, organização ou e-mail", () => {
    vi.stubEnv("INTERNAL_SECRET", "segredo-sintetico-da-prova-cadencias");
    expect(corpoDe(signCadenciaLink(destinatario, "descadastro"))).toEqual({ ...destinatario, finalidade: "descadastro" });
  });
  it("B2: o pixel carrega só o id opaco do destinatário e a validade", () => {
    vi.stubEnv("INTERNAL_SECRET", "segredo-sintetico-da-prova-cadencias");
    const agora = new Date("2026-12-01T12:00:00Z");
    expect(corpoDe(signCadenciaLink(destinatario, "abertura", agora))).toEqual({
      ...destinatario, exp: Math.floor(agora.getTime() / 1000) + VALIDADE_DO_PIXEL_SEGUNDOS, finalidade: "abertura",
    });
  });
  it("B1: o pixel expira em 90 dias; o descadastro não expira", () => {
    vi.stubEnv("INTERNAL_SECRET", "segredo-sintetico-da-prova-cadencias");
    const emitido = new Date("2026-01-01T00:00:00Z");
    const pixel = signCadenciaLink(destinatario, "abertura", emitido);
    expect(verifyCadenciaLink(pixel, "abertura", new Date("2026-03-31T00:00:00Z"))).toEqual(destinatario);
    expect(verifyCadenciaLink(pixel, "abertura", new Date("2026-04-02T00:00:00Z"))).toBeNull();
    expect(verifyCadenciaLink(signCadenciaLink(destinatario, "descadastro"), "descadastro")).toEqual(destinatario);
  });
  it("sem segredo não assina nem aceita o piso conhecido", () => {
    vi.stubEnv("INTERNAL_SECRET", "");
    vi.stubEnv("CADENCIA_LINK_SECRET", "");
    expect(() => signCadenciaLink(destinatario, "descadastro")).toThrow("cadencia_link_secret_missing");
    expect(() => exigirSegredoDoLink()).toThrow("cadencia_link_secret_missing");
    expect(verifyCadenciaLink("qualquer.assinatura", "descadastro")).toBeNull();
  });
});

describe("B5: segredo próprio dos links, com troca sem quebrar o que já foi enviado", () => {
  it("CADENCIA_LINK_SECRET assina; trocar o INTERNAL_SECRET (bearer dos crons) não invalida o link", () => {
    vi.stubEnv("INTERNAL_SECRET", "segredo-dos-crons-original-cadencias");
    vi.stubEnv("CADENCIA_LINK_SECRET", "segredo-proprio-dos-links-cadencias");
    const link = signCadenciaLink(destinatario, "descadastro");
    vi.stubEnv("INTERNAL_SECRET", "segredo-dos-crons-trocado-cadencias");
    expect(verifyCadenciaLink(link, "descadastro")).toEqual(destinatario);
  });
  it(".env antigo, sem a variável nova, segue assinando com o INTERNAL_SECRET", () => {
    vi.stubEnv("INTERNAL_SECRET", "segredo-dos-crons-original-cadencias");
    vi.stubEnv("CADENCIA_LINK_SECRET", "");
    const link = signCadenciaLink(destinatario, "descadastro");
    expect(verifyCadenciaLink(link, "descadastro")).toEqual(destinatario);
  });
  it("o segredo anterior é aceito só na verificação, nunca para assinar", () => {
    vi.stubEnv("INTERNAL_SECRET", "");
    vi.stubEnv("CADENCIA_LINK_SECRET", "segredo-antigo-dos-links-cadencias");
    const antigo = signCadenciaLink(destinatario, "descadastro");
    vi.stubEnv("CADENCIA_LINK_SECRET", "segredo-novo-dos-links-cadencias");
    expect(verifyCadenciaLink(antigo, "descadastro")).toBeNull();
    vi.stubEnv("CADENCIA_LINK_SECRET_ANTERIOR", "segredo-antigo-dos-links-cadencias");
    expect(verifyCadenciaLink(antigo, "descadastro")).toEqual(destinatario);
    const novo = signCadenciaLink(destinatario, "descadastro");
    vi.stubEnv("CADENCIA_LINK_SECRET_ANTERIOR", "");
    expect(verifyCadenciaLink(novo, "descadastro")).toEqual(destinatario);
    vi.stubEnv("CADENCIA_LINK_SECRET", "");
    expect(() => signCadenciaLink(destinatario, "descadastro")).toThrow("cadencia_link_secret_missing");
  });
});
