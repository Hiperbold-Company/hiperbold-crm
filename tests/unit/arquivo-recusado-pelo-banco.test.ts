/**
 * O BANCO RECUSOU O ARQUIVO (23514 na posse da mídia): é permanente, não canal fora.
 *
 * Roda o caminho real de saída (adapter → `sendTurnMessage` → ledger → handler) com um
 * `send_ledger` em memória e um PostgREST de mentira que devolve o erro no INSERT. O
 * gatilho em si é provado em `tests/invariants/mensagem-com-material.test.ts`; o que o
 * turno faz com a recusa, em `turno-que-termina-sem-resposta.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const aviso = vi.hoisted(() => vi.fn());
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: aviso, error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) },
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}), isServiceRoleConfigured: () => false }));

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { MOTIVO_ARQUIVO_RECUSADO } from "@/lib/agent-engine/agent/motivo-arquivo-recusado";
import { WahaChannelAdapter } from "@/lib/agent-engine/edge/channel/waha-adapter";
import { resultadoDoEnvioDoFollowup } from "@/lib/agent-engine/edge/crm/send-ledger";
import { SERVICE_BOUNDARY_SQL } from "@/lib/atendimento/fronteira-server";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const MATERIAL = "66666666-6666-4666-8666-666666666666";
const CAMINHO = `${ORG}/materiais/${MATERIAL}-abcdefab-1234-4abc-8def-1234567890ab.pdf`;
const TEXTO_CRU = "media_storage_path fora do prefixo organization_id/conversation_id";

const FRONTEIRA = { organization_id: ORG, contact_id: CONTATO, conversation_id: CONV, service_revision: 1, demanda_id: null, demanda_revision: null };
const ATENDIMENTO = { ...FRONTEIRA, status: "open", demanda_fechada_em: null };

type Erro = { code: string; message: string };

/** O `send_ledger` em memória: só o que `pgSendLedger` pergunta. */
function ledger() {
  const linhas: { id: string; seq: number; status: string; last_error: string | null; crm_message_id: string | null }[] = [];
  const query = vi.fn(async (sql: string, p: unknown[] = []) => {
    if (sql.includes("insert into send_ledger")) {
      if (linhas.some((l) => l.seq === p[3])) throw Object.assign(new Error("duplicado"), { code: "23505" });
      const nova = { id: `chave-${linhas.length + 1}`, seq: p[3] as number, status: "requested", last_error: null, crm_message_id: null };
      linhas.push(nova);
      return { rows: [{ id: nova.id }] };
    }
    if (sql.includes("select * from send_ledger")) return { rows: linhas.filter((l) => l.seq === p[2]) };
    if (sql.includes("select status,last_error from send_ledger")) return { rows: linhas };
    if (sql.includes("set id=gen_random_uuid()")) {
      const l = linhas.find((x) => x.seq === p[2])!;
      Object.assign(l, { id: `${l.id}-nova`, status: "requested", last_error: null });
      return { rows: [{ id: l.id }] };
    }
    if (sql.includes("set status=$3")) {
      Object.assign(linhas.find((l) => l.id === p[1])!, { status: p[2], last_error: p[4] });
      return { rows: [] };
    }
    if (sql.includes("set last_error = $2")) {
      Object.assign(linhas.find((l) => l.id === p[0])!, { last_error: p[1] });
      return { rows: [] };
    }
    if (sql.includes("from job_queue where id=$1")) return { rows: [{ kind: "operator_turn", payload: { service_boundary: FRONTEIRA } }] };
    if (sql === SERVICE_BOUNDARY_SQL) return { rows: [ATENDIMENTO] };
    return { rows: [] };
  });
  return { linhas, db: { query } as never };
}

/** O INSERT de `messages` responde `erro` enquanto `recusa(linha)` for verdade. */
function postgrest(erro: Erro | null, recusa: (linha: Record<string, unknown>) => boolean, jaGravadas: Record<string, unknown>[] = []) {
  const duble = criarDubleDoHandler({
    conversation: {
      id: CONV,
      organization_id: ORG,
      contact_id: CONTATO,
      channel_session_id: "44444444-4444-4444-8444-444444444444",
      is_group: false,
      group_chat_id: null,
      contacts: { phone_number: "+5531999998888", wa_identity: null, is_blocked: false },
      channel_sessions: { provider: "waha", waha_session_name: "default", status: "WORKING", archived_at: null },
    },
    mensagensIniciais: jaGravadas,
    rpcData: ATENDIMENTO,
  });
  const cliente = duble.supabase as unknown as { from: (t: string) => Record<string, unknown> };
  const original = cliente.from.bind(cliente);
  cliente.from = (tabela: string) => {
    const t = original(tabela);
    if (tabela !== "messages" || erro === null) return t;
    return {
      ...t,
      insert: (linha: Record<string, unknown>) =>
        recusa(linha)
          ? { select: () => ({ single: async () => ({ data: null, error: erro }) }) }
          : (t.insert as (l: unknown) => unknown)(linha),
    };
  };
  return duble;
}

const comArquivo = (linha: Record<string, unknown>) => linha.media_storage_path != null;
const base = { tenantId: ORG, leadId: CONTATO, jobId: "job-1", conversationId: CONV };
const arquivo = {
  ...base,
  seq: 1,
  body: "Segue o catálogo",
  materialId: MATERIAL,
  media: { storagePath: CAMINHO, mime: "application/pdf", type: "document" as const },
};

beforeEach(() => {
  aviso.mockClear();
  vi.stubEnv("WAHA_API_BASE_URL", "");
  vi.stubEnv("WAHA_API_KEY", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("23514 com arquivo: recusa permanente", () => {
  it("o ledger termina `failed`, nada é gravado, e o texto seguinte reusa a posição com chave nova", async () => {
    const l = ledger();
    const duble = postgrest({ code: "23514", message: TEXTO_CRU }, comArquivo);
    const adapter = new WahaChannelAdapter(l.db, { supabase: duble.supabase } as never);

    expect(await adapter.send(arquivo)).toEqual({ kind: "unavailable", reason: MOTIVO_ARQUIVO_RECUSADO });
    expect(l.linhas).toMatchObject([{ seq: 1, status: "failed", last_error: MOTIVO_ARQUIVO_RECUSADO }]);
    expect(duble.mensagens).toHaveLength(0);
    const chaveRecusada = l.linhas[0]!.id;

    const texto = await adapter.send({ ...base, seq: 1, body: "O plano anual custa 100." });
    // Sem transporte configurado no teste a mensagem fica na fila: o que importa é que ela existe.
    expect(["sent", "queued"]).toContain(texto.kind);
    expect(duble.mensagens).toHaveLength(1);
    expect(l.linhas).toHaveLength(1);
    expect(l.linhas[0]).toMatchObject({ seq: 1, last_error: null });
    expect(l.linhas[0]!.id).not.toBe(chaveRecusada);
    expect(l.linhas[0]!.status).not.toBe("failed");
  });

  it("o aviso do log não leva caminho, texto do banco nem a mensagem", async () => {
    const duble = postgrest({ code: "23514", message: TEXTO_CRU }, comArquivo);
    await new WahaChannelAdapter(ledger().db, { supabase: duble.supabase } as never).send(arquivo);
    const linhas = JSON.stringify(aviso.mock.calls.filter(([m]) => m === "messages.send.media_recusada_pelo_banco"));
    expect(linhas).toContain('"permanente":true');
    expect(linhas).not.toMatch(/materiais|media_storage_path|catálogo|5531/);
  });

  it("para quem chama a API, 422 com frase própria e sem o texto do banco", async () => {
    const duble = postgrest({ code: "23514", message: TEXTO_CRU }, comArquivo);
    const erro = await sendMessageHandler(
      duble.supabase,
      { organization_id: ORG, actor: { type: "user", id: "u1" }, requestId: "r1" } as never,
      { conversation_id: CONV, type: "document", media_storage_path: `${ORG}/${CONV}/a.pdf`, media_mime: "application/pdf" } as never,
    ).catch((e: unknown) => e);
    expect(erro).toMatchObject({ status: 422, code: "media_recusada", message: "Não foi possível enviar o arquivo." });
  });

  it("replay em que a linha JÁ existe não é recusa permanente", async () => {
    const id = "77777777-7777-4777-8777-777777777777";
    const duble = postgrest({ code: "23514", message: TEXTO_CRU }, comArquivo, [{ id, organization_id: ORG, conversation_id: CONV, status: "queued" }]);
    const erro = await sendMessageHandler(
      duble.supabase,
      { organization_id: ORG, actor: { type: "user", id: "u1" }, requestId: "r1", internalMessageId: id } as never,
      { conversation_id: CONV, type: "document", media_storage_path: `${ORG}/${CONV}/a.pdf`, media_mime: "application/pdf" } as never,
    ).catch((e: unknown) => e);
    expect(erro).toMatchObject({ status: 500, code: "internal_error" });
    expect((erro as Error).message).not.toContain("media_storage_path");
  });
});

describe("qualquer outro erro continua transitório", () => {
  it.each([
    ["23514 sem arquivo", "23514", { ...base, seq: 1, body: "Oi" }],
    ["outro código com arquivo", "08006", arquivo],
  ])("%s: `CrmTransportError` e ledger `requested`", async (_n, code, envio) => {
    const l = ledger();
    const duble = postgrest({ code, message: "falhou" }, () => true);
    const adapter = new WahaChannelAdapter(l.db, { supabase: duble.supabase } as never);
    expect(await adapter.send(envio)).toEqual({ kind: "unavailable", reason: "CrmTransportError" });
    expect(l.linhas).toMatchObject([{ status: "requested", last_error: "falhou" }]);
  });
});

describe("passo de IA do follow-up que teve um arquivo recusado", () => {
  const ler = (rows: unknown[]) => resultadoDoEnvioDoFollowup({ query: vi.fn(async () => ({ rows })) } as never, ORG, "job-1");
  const recusado = { status: "failed", last_error: MOTIVO_ARQUIVO_RECUSADO };

  it("o texto saiu depois da recusa: o passo enviou", async () => {
    expect(await ler([recusado, { status: "accepted", last_error: null }])).toEqual({ kind: "sent" });
  });
  it("só a recusa: passo sem envio, sem re-tentar", async () => {
    expect((await ler([recusado])).kind).toBe("skipped");
  });
  it("controle: outra falha segue re-tentando", async () => {
    await expect(ler([{ status: "failed", last_error: "handler" }])).rejects.toThrow("followup_message_not_sent");
  });
});
