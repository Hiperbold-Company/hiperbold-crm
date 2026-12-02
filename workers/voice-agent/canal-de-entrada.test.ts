import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { idsDaLinhaDoCanal, uuidDoAudioSocketDeEntrada } from "./canal-de-entrada";

const FORMATO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("uuidDoAudioSocketDeEntrada", () => {
  it("é UUID válido para o AudioSocket, a partir do id nativo do Asterisk", () => {
    expect(uuidDoAudioSocketDeEntrada("1789081888.0")).toMatch(FORMATO_UUID);
  });

  it("o mesmo canal dá sempre o mesmo UUID — é o que permite voltar do evento para a linha", () => {
    expect(uuidDoAudioSocketDeEntrada("1789081888.0")).toBe(uuidDoAudioSocketDeEntrada("1789081888.0"));
  });

  it("canais diferentes dão UUIDs diferentes", () => {
    expect(uuidDoAudioSocketDeEntrada("1789081888.0")).not.toBe(uuidDoAudioSocketDeEntrada("1789081888.1"));
  });
});

describe("idsDaLinhaDoCanal", () => {
  it("cobre a feita (o próprio id) e a recebida (o derivado)", () => {
    expect(idsDaLinhaDoCanal("1789081888.0")).toEqual([
      "1789081888.0",
      uuidDoAudioSocketDeEntrada("1789081888.0"),
    ]);
  });
});

describe("o UUID não se reproduz sem o segredo", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("o hash sem segredo do mesmo channel.id não dá o UUID", () => {
    vi.stubEnv("VOICE_AUDIOSOCKET_SECRET", "segredo-do-voice-agent");
    const semSegredo = createHash("sha1").update("voice-agent/audiosocket-de-entrada:1789081888.0").digest("hex");
    const uuid = uuidDoAudioSocketDeEntrada("1789081888.0").replace(/-/g, "");
    expect(uuid.slice(0, 12)).not.toBe(semSegredo.slice(0, 12));
  });

  it("segredos diferentes dão UUIDs diferentes para o mesmo canal", () => {
    vi.stubEnv("VOICE_AUDIOSOCKET_SECRET", "segredo-a");
    const a = uuidDoAudioSocketDeEntrada("1789081888.0");
    vi.stubEnv("VOICE_AUDIOSOCKET_SECRET", "segredo-b");
    expect(uuidDoAudioSocketDeEntrada("1789081888.0")).not.toBe(a);
  });

  it("sem VOICE_AUDIOSOCKET_SECRET usa o INTERNAL_SECRET, e continua reencontrando o canal", () => {
    vi.stubEnv("VOICE_AUDIOSOCKET_SECRET", "");
    vi.stubEnv("INTERNAL_SECRET", "segredo-interno");
    const primeiro = uuidDoAudioSocketDeEntrada("1789081888.7");
    expect(primeiro).toMatch(FORMATO_UUID);
    expect(idsDaLinhaDoCanal("1789081888.7")).toContain(primeiro);
    vi.stubEnv("INTERNAL_SECRET", "outro-segredo");
    expect(uuidDoAudioSocketDeEntrada("1789081888.7")).not.toBe(primeiro);
  });
});
