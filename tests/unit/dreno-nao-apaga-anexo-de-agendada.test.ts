/**
 * O dreno da fila de remoção confere de novo, na hora de apagar, se uma mensagem agendada ainda vai
 * enviar o arquivo (migration 1302): a linha entra na fila como órfã e a agendada pode nascer depois.
 * O pedido de anonimização continua apagando.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type Linha } from "@/tests/helpers/banco-em-memoria";

const h = vi.hoisted(() => ({ banco: null as unknown }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco }));

import { apagarAnexosAgendados } from "@/lib/lgpd/anexo-agendado";
import { MENSAGEM_REDIGIDA } from "@/lib/lgpd/cascata";
import { drainStorageRedactionQueue } from "@/lib/lgpd/storage-redaction-queue";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const OUTRA = "bbbbbbbb-0000-4000-8000-000000000002";
const CAMINHO = `${ORG}/conv-maria/contrato.pdf`;

let banco: ReturnType<typeof criarBancoEmMemoria>;
let removidos: string[];

const agendada = (extra: Linha = {}): Linha => ({
  id: "ag1", organization_id: ORG, conversation_id: "conv-maria", contact_id: "maria", body: "segue o contrato",
  template: null, status: "agendada", media_storage_path: CAMINHO, ...extra,
});
const fila = (extra: Linha = {}): Linha => ({
  id: "q1", organization_id: ORG, request_id: null, bucket: "whatsapp-media", object_path: CAMINHO, attempts: 0,
  status: "pending", enqueued_at: "2026-12-20T00:00:00Z", ...extra,
});
const linhaDaFila = () => banco.tabelas.storage_redaction_queue![0]!;

function montar(agendadas: Linha[], naFila: Linha[], leituraFora = false) {
  removidos = [];
  banco = criarBancoEmMemoria({
    conversations: [{ id: "conv-maria", organization_id: ORG, contact_id: "maria" }],
    scheduled_messages: agendadas,
    storage_redaction_queue: naFila,
  });
  const from = banco.from.bind(banco);
  h.banco = {
    from: (tabela: string) => {
      if (tabela !== "scheduled_messages" || !leituraFora) return from(tabela);
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "in", "limit"]) q[m] = () => q;
      q.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "timeout" } }).then(ok);
      return q;
    },
    storage: { from: () => ({ remove: async (c: string[]) => (removidos.push(...c), { error: null }) }) },
  };
}

beforeEach(() => vi.clearAllMocks());

describe("dreno × anexo de mensagem agendada", () => {
  it.each(["agendada", "enviando"])("órfão que uma mensagem %s ainda vai enviar: fica", async (status) => {
    montar([agendada({ status })], [fila()]);
    const stats = await drainStorageRedactionQueue();
    expect(removidos).toEqual([]);
    expect(linhaDaFila()).toMatchObject({ status: "skipped", error_message: "anexo_de_agendada_em_uso" });
    expect(stats).toMatchObject({ skipped: 1, deleted: 0 });
  });

  it.each(["enviada", "cancelada", "falhou"])("mensagem %s não segura o arquivo", async (status) => {
    montar([agendada({ status })], [fila()]);
    await drainStorageRedactionQueue();
    expect(removidos).toEqual([CAMINHO]);
  });

  it("a agendada de outra organização não segura o arquivo desta", async () => {
    montar([agendada({ organization_id: OUTRA })], [fila()]);
    await drainStorageRedactionQueue();
    expect(removidos).toEqual([CAMINHO]);
  });

  it("sem conseguir conferir: não apaga e a linha fica para a próxima rodada", async () => {
    montar([agendada()], [fila()], true);
    await drainStorageRedactionQueue();
    expect(removidos).toEqual([]);
    expect(linhaDaFila()).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("pedido de anonimização apaga mesmo com a agendada ainda apontando para o arquivo", async () => {
    montar([agendada()], [fila({ request_id: "pedido-1" })]);
    await drainStorageRedactionQueue();
    expect(removidos).toEqual([CAMINHO]);
  });

  it("anonimização pela ficha do contato (sem número de pedido) também apaga", async () => {
    montar([agendada({ status: "enviando" })], []);
    await apagarAnexosAgendados(banco as unknown as SupabaseClient, { organizationId: ORG, contactId: "maria", requestId: null });
    Object.assign(linhaDaFila(), { id: "q1" });
    await drainStorageRedactionQueue();
    expect(removidos).toEqual([CAMINHO]);
  });

  it("mensagem já anonimizada que ficou com o ponteiro não segura o arquivo", async () => {
    montar([agendada({ status: "enviando", body: MENSAGEM_REDIGIDA })], [fila()]);
    await drainStorageRedactionQueue();
    expect(removidos).toEqual([CAMINHO]);
  });
});
