import { describe, expect, it } from "vitest";

import { reenvioDaMensagem, type MensagemDoReenvio } from "./reenvio";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const CAMPANHA = "22222222-2222-4222-8222-222222222222";
const ARQUIVO = "33333333-3333-4333-8333-333333333333";
const agente = { userId: "eu", podeReenviarDeOutros: false };

const msg = (media_storage_path: string): MensagemDoReenvio => ({
  organization_id: ORG,
  conversation_id: "conv",
  direction: "outbound",
  sent_via: "user",
  sent_by_user_id: "eu",
  type: "image",
  body: "legenda",
  status: "failed",
  error_code: "channel_disabled",
  media_storage_path,
  metadata: {},
  updated_at: new Date().toISOString(),
});

describe("reenvio da imagem de campanha (D-251)", () => {
  it("⭐ imagem da campanha da MESMA organização pode ser reenviada", () => {
    expect(reenvioDaMensagem(msg(`${ORG}/campanhas/${CAMPANHA}/${ARQUIVO}.jpg`), agente)).toBe("seguro");
  });

  it("imagem da campanha de OUTRA organização: nenhum", () => {
    expect(reenvioDaMensagem(msg(`${OUTRA_ORG}/campanhas/${CAMPANHA}/${ARQUIVO}.jpg`), agente)).toBe("nenhum");
  });

  it("caminho com escape ou fora do formato da campanha: nenhum", () => {
    expect(reenvioDaMensagem(msg(`${ORG}/campanhas/${CAMPANHA}/../x/${ARQUIVO}.jpg`), agente)).toBe("nenhum");
    expect(reenvioDaMensagem(msg(`${ORG}/propostas/${ARQUIVO}.pdf`), agente)).toBe("nenhum");
  });

  it("CONTROLE: imagem da pasta da própria conversa segue reenviável", () => {
    expect(reenvioDaMensagem(msg(`${ORG}/conv/${ARQUIVO}.jpg`), agente)).toBe("seguro");
  });
});
