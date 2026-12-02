/**
 * O CONTRATO ENTRE A TRAVA DO ENVIO E A TELA DA CAMPANHA.
 *
 * A rodada da campanha grava `send_failed` com o texto da mensagem como
 * detalhe; a tela reconhece o modo de teste do número por esse texto
 * (`codigoDaFalhaDoDestinatario`). Se alguém mudar a frase gravada em
 * `app/api/v1/messages/_handler.ts`, a explicação some da tela sem nenhum
 * erro — este teste prende as duas pontas no mesmo lugar.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  TEXTO_DO_ACESSO_NAO_VERIFICADO,
  TEXTO_DO_MODO_DE_TESTE,
} from "@/lib/channels/erro-da-plataforma";

const HANDLER = readFileSync(join(__dirname, "..", "..", "app/api/v1/messages/_handler.ts"), "utf8");

describe("a frase da trava do modo de teste é a que a tela reconhece", () => {
  it("o handler de envio grava exatamente o texto do modo de teste", () => {
    expect(HANDLER).toContain(JSON.stringify(TEXTO_DO_MODO_DE_TESTE));
  });

  it("o handler de envio grava exatamente o texto do acesso não verificado", () => {
    expect(HANDLER).toContain(JSON.stringify(TEXTO_DO_ACESSO_NAO_VERIFICADO));
  });
});
