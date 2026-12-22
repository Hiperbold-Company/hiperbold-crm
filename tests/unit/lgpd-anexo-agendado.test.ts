/**
 * A anonimização apaga também o arquivo da mensagem agendada (migration 1302).
 * Banco em memória que aplica os filtros de verdade.
 */
import { readFileSync } from "node:fs";

import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";

import { criarBancoEmMemoria, type Linha } from "@/tests/helpers/banco-em-memoria";
import { apagarAnexosAgendados } from "@/lib/lgpd/anexo-agendado";
import { MENSAGEM_REDIGIDA } from "@/lib/lgpd/cascata";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const OUTRA = "bbbbbbbb-0000-4000-8000-000000000002";
const alvo = { organizationId: ORG, contactId: "maria", requestId: null };

const linha = (id: string, extra: Linha = {}): Linha => ({
  id,
  organization_id: ORG,
  conversation_id: "conv-maria",
  contact_id: "maria",
  body: "Oi Maria",
  template: null,
  status: "agendada",
  media_storage_path: `${ORG}/conv-maria/${id}.pdf`,
  media_filename: "RG da Maria.pdf",
  media_mime: "application/pdf",
  media_size_bytes: 10,
  ...extra,
});

let banco: ReturnType<typeof criarBancoEmMemoria>;
let filaFora = false;
const agendada = (id: string) => banco.tabelas.scheduled_messages!.find((l) => l.id === id)!;
const naFila = () => banco.tabelas.storage_redaction_queue!.map((l) => l.object_path);

beforeEach(() => {
  filaFora = false;
  banco = criarBancoEmMemoria(
    {
      conversations: [{ id: "conv-maria", organization_id: ORG, contact_id: "maria" }],
      scheduled_messages: [
        linha("pendente"),
        linha("so-pela-conversa", { contact_id: null, status: "enviada" }),
        linha("vizinho", { contact_id: "joao", conversation_id: "conv-joao" }),
        linha("de-fora", { organization_id: OUTRA }),
        linha("caminho-alheio", { media_storage_path: `${OUTRA}/x/y.pdf` }),
      ],
      storage_redaction_queue: [],
    },
    { aoEscrever: { storage_redaction_queue: () => (filaFora ? { message: "fila fora" } : null) } },
  );
});

describe("apagarAnexosAgendados", () => {
  it("enfileira o arquivo e tira caminho e nome da linha; a pendente é cancelada", async () => {
    expect(await apagarAnexosAgendados(banco as unknown as SupabaseClient, alvo)).toBe(3);
    expect(naFila()).toEqual([`${ORG}/conv-maria/pendente.pdf`, `${ORG}/conv-maria/so-pela-conversa.pdf`]);
    expect(agendada("pendente")).toMatchObject({
      media_storage_path: null,
      media_filename: null,
      media_mime: null,
      media_size_bytes: null,
      body: MENSAGEM_REDIGIDA,
      status: "cancelada",
    });
    expect(agendada("so-pela-conversa")).toMatchObject({ media_filename: null, status: "enviada" });
  });

  it("não toca no vizinho nem na outra empresa; caminho alheio perde o ponteiro e não vai à fila", async () => {
    await apagarAnexosAgendados(banco as unknown as SupabaseClient, alvo);
    expect(agendada("vizinho").media_storage_path).toBe(`${ORG}/conv-maria/vizinho.pdf`);
    expect(agendada("de-fora").status).toBe("agendada");
    expect(agendada("caminho-alheio").media_storage_path).toBeNull();
    expect(naFila()).not.toContain(`${OUTRA}/x/y.pdf`);
  });

  it("fila fora do ar: lança e o ponteiro fica, para o arquivo não se perder", async () => {
    filaFora = true;
    await expect(apagarAnexosAgendados(banco as unknown as SupabaseClient, alvo)).rejects.toThrow("não enfileirado");
    expect(agendada("pendente").media_storage_path).toBe(`${ORG}/conv-maria/pendente.pdf`);
  });

  it("repetir não faz nada", async () => {
    await apagarAnexosAgendados(banco as unknown as SupabaseClient, alvo);
    expect(await apagarAnexosAgendados(banco as unknown as SupabaseClient, alvo)).toBe(0);
  });
});

describe("os dois caminhos de anonimizar chamam a limpeza", () => {
  it.each(["app/api/v1/lgpd/anonymize/route.ts", "lib/lgpd/redact-cascade.ts"])("%s", (arquivo) => {
    expect(readFileSync(arquivo, "utf8")).toMatch(/await apagarAnexosAgendados\(/);
  });
});
