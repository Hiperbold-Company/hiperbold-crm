/**
 * `resolverMidiaDoEncaminhamento` × a imagem da CAMPANHA (D-251).
 *
 * A mensagem de campanha com imagem não aponta para a pasta da conversa: o
 * objeto mora em `{org}/campanhas/{campanha}/{uuid}.jpg`. Encaminhar essa
 * mensagem recusava com `fora_da_conversa` ("mídia indisponível"), embora o
 * arquivo seja da mesma organização. Agora ele é copiado para a pasta da
 * conversa de destino, pelo mesmo caminho da mídia da conversa.
 *
 * A cópia é injetada (`copiar`): o que se mede é a decisão de posse e o
 * caminho de destino, não o Storage.
 */
import { describe, expect, it, vi } from "vitest";

// O Storage é o único dublê: `copiarObjetoNoStorage` roda de verdade sobre ele.
const storage = vi.hoisted(() => ({ erro: null as null | Record<string, unknown> }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: { from: () => ({ copy: async () => ({ data: storage.erro ? null : {}, error: storage.erro }) }) },
  }),
}));

import {
  copiarObjetoNoStorage,
  erroDeObjetoInexistente,
  resolverMidiaDoEncaminhamento,
  type MidiaDaOrigem,
} from "./midia-do-encaminhamento";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const ARQUIVO = "44444444-4444-4444-8444-444444444444";
const CONVERSA = "55555555-5555-4555-8555-555555555555";
const DESTINO = "66666666-6666-4666-8666-666666666666";

function origem(media_storage_path: string, organization_id = ORG): MidiaDaOrigem {
  return {
    organization_id,
    conversation_id: CONVERSA,
    media_url: null,
    media_storage_path,
    media_mime: "image/jpeg",
    metadata: {},
  };
}

describe("encaminhar a mensagem de campanha com imagem", () => {
  it("⭐ a imagem da campanha desta organização é copiada para a pasta do destino", async () => {
    const copiar = vi.fn(async () => true);
    const caminho = `${ORG}/campanhas/${CAMPANHA}/${ARQUIVO}.jpg`;
    const r = await resolverMidiaDoEncaminhamento(origem(caminho), DESTINO, copiar);
    expect(r).toEqual({
      tipo: "copia",
      media_storage_path: `${ORG}/${DESTINO}/${ARQUIVO}.jpg`,
      media_mime: "image/jpeg",
      media_filename: null,
    });
    expect(copiar).toHaveBeenCalledWith(caminho, `${ORG}/${DESTINO}/${ARQUIVO}.jpg`);
  });

  it("⭐ imagem de campanha de OUTRA organização continua recusada, sem copiar", async () => {
    const copiar = vi.fn(async () => true);
    const r = await resolverMidiaDoEncaminhamento(
      origem(`${OUTRA_ORG}/campanhas/${CAMPANHA}/${ARQUIVO}.jpg`),
      DESTINO,
      copiar,
    );
    expect(r).toEqual({ tipo: "fora_da_conversa" });
    expect(copiar).not.toHaveBeenCalled();
  });

  it("caminho de campanha malformado (subpasta, escape) continua recusado", async () => {
    const copiar = vi.fn(async () => true);
    for (const caminho of [
      `${ORG}/campanhas/${CAMPANHA}/sub/${ARQUIVO}.jpg`,
      `${ORG}/campanhas/${CAMPANHA}/../../${OUTRA_ORG}/x/${ARQUIVO}.jpg`,
      `${ORG}/campanhas/${CAMPANHA}/foto.jpg`,
    ]) {
      expect(await resolverMidiaDoEncaminhamento(origem(caminho), DESTINO, copiar), caminho).toEqual({
        tipo: "fora_da_conversa",
      });
    }
    expect(copiar).not.toHaveBeenCalled();
  });

  it("⭐ imagem da campanha que já foi apagada (Storage: não encontrado): `indisponivel`, não `falhou`", async () => {
    const r = await resolverMidiaDoEncaminhamento(
      origem(`${ORG}/campanhas/${CAMPANHA}/${ARQUIVO}.png`),
      DESTINO,
      async () => "inexistente",
    );
    expect(r).toEqual({ tipo: "indisponivel" });
  });

  it("erro passageiro do Storage na cópia da imagem da campanha: `falhou` (tente de novo)", async () => {
    const r = await resolverMidiaDoEncaminhamento(
      origem(`${ORG}/campanhas/${CAMPANHA}/${ARQUIVO}.png`),
      DESTINO,
      async () => false,
    );
    expect(r).toEqual({ tipo: "falhou" });
  });

  it("mídia da conversa que sumiu segue como antes (`falhou`)", async () => {
    const r = await resolverMidiaDoEncaminhamento(origem(`${ORG}/${CONVERSA}/msg.jpg`), DESTINO, async () => "inexistente");
    expect(r).toEqual({ tipo: "falhou" });
  });

  it("a proposta em PDF (`{org}/{proposta}.pdf`) continua fora da conversa", async () => {
    const copiar = vi.fn(async () => true);
    const r = await resolverMidiaDoEncaminhamento(origem(`${ORG}/${ARQUIVO}.pdf`), DESTINO, copiar);
    expect(r).toEqual({ tipo: "fora_da_conversa" });
    expect(copiar).not.toHaveBeenCalled();
  });

  it("a mídia da própria conversa segue copiada como antes", async () => {
    const copiar = vi.fn(async () => true);
    const r = await resolverMidiaDoEncaminhamento(origem(`${ORG}/${CONVERSA}/msg.jpg`), DESTINO, copiar);
    expect(r).toMatchObject({ tipo: "copia", media_storage_path: `${ORG}/${DESTINO}/msg.jpg` });
  });
});

describe("a resposta do Storage que quer dizer \"o objeto não existe\"", () => {
  it.each([
    [{ message: "Object not found", statusCode: "404" }, true],
    [{ message: "x", status: 404 }, true],
    [{ message: "Object not found" }, true],
    [{ message: "Object not found", statusCode: "404", status: 400 }, true],
    [{ message: "Bucket not found", statusCode: "404", status: 404 }, false],
    [{ message: "bucket not found", status: 404 }, false],
    [{ message: "not_found" }, false],
    [{ message: "fetch failed" }, false],
    [{ message: "Internal Server Error", statusCode: "500" }, false],
  ])("%o → %s", (erro, esperado) => {
    expect(erroDeObjetoInexistente(erro)).toBe(esperado);
  });
});

describe("a cópia de verdade sobre o erro do Storage (formato do StorageApiError)", () => {
  const imagem = () => origem(`${ORG}/campanhas/${CAMPANHA}/${ARQUIVO}.jpg`);

  it("⭐ \"Object not found\" (404) → indisponivel", async () => {
    storage.erro = { name: "StorageApiError", message: "Object not found", status: 400, statusCode: "404" };
    expect(await resolverMidiaDoEncaminhamento(imagem(), DESTINO, copiarObjetoNoStorage())).toEqual({ tipo: "indisponivel" });
  });

  it("⭐ \"Bucket not found\" (404) → falhou, nunca inexistente", async () => {
    storage.erro = { name: "StorageApiError", message: "Bucket not found", status: 404, statusCode: "404" };
    expect(await copiarObjetoNoStorage()("a", "b")).toBe(false);
    expect(await resolverMidiaDoEncaminhamento(imagem(), DESTINO, copiarObjetoNoStorage())).toEqual({ tipo: "falhou" });
  });

  it("erro 500 → falhou", async () => {
    storage.erro = { name: "StorageApiError", message: "Internal Server Error", status: 500, statusCode: "500" };
    expect(await resolverMidiaDoEncaminhamento(imagem(), DESTINO, copiarObjetoNoStorage())).toEqual({ tipo: "falhou" });
  });

  it("sem erro → copia", async () => {
    storage.erro = null;
    expect(await resolverMidiaDoEncaminhamento(imagem(), DESTINO, copiarObjetoNoStorage())).toMatchObject({ tipo: "copia" });
  });
});
