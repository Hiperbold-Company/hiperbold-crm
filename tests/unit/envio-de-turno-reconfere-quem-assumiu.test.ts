/**
 * A GUARDA ÚNICA NO INSTANTE DA ENTREGA — `sendTurnMessage` reconfere
 * `iaVetadaNoEnvio` imediatamente antes do ledger e do canal.
 *
 * O turno já conferia antes de chamar o canal, mas a síntese de voz roda DEPOIS
 * dessa conferência (segundos, no ElevenLabs), e o aviso de escalação nem
 * passava por ela. Aqui o banco é um dublê de SQL; quem decide é a guarda real
 * (`iaVetadaNoEnvio`), cuja leitura no banco é medida em
 * `tests/invariants/pessoa-assume-durante-o-turno.test.ts`. O que se mede:
 *
 *   1. a pessoa assume DURANTE a síntese → o áudio não sai (o handler não é chamado);
 *   2. a pessoa já assumiu antes da voz → nem a síntese é paga;
 *   3. o veto vira `unavailable` com o motivo próprio no adapter — nunca
 *      `blocked` (opt-out, cancela follow-ups) nem exceção (re-tentaria);
 *   4. o aviso de escalação (que chega por este mesmo caminho) é barrado e o
 *      desfecho diz por quê, sem `motivoCodigo` de falha de canal;
 *   5. a transferência do PRÓPRIO turno continua liberando o aviso;
 *   6. kind que não é turno da IA (`operator_turn`) nem consulta a guarda;
 *   7. `followup_turn` usa a régua do follow-up — medido em
 *      `followup-fixo-ve-o-dono-humano.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendMessageHandlerMock, resolverCaminhoDeVozMock } = vi.hoisted(() => ({
  sendMessageHandlerMock: vi.fn(),
  resolverCaminhoDeVozMock: vi.fn(),
}));

vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: sendMessageHandlerMock }));
// A cadeia de guardrails tem prova própria; aqui ela só repassa ao `send` — o que
// se mede é o que acontece DEPOIS dela, no canal real (`WahaChannelAdapter` →
// `sendTurnMessage`).
vi.mock("@/lib/agent-engine/guardrails/before-send", () => ({
  runBeforeSend: async (args: { send: (b: string) => Promise<unknown>; body: string }) => ({
    status: "sent",
    outcome: await args.send(args.body),
    trace: [],
  }),
}));
vi.mock("@/lib/agent-engine/edge/crm/send-voice", () => ({
  resolverCaminhoDeVoz: resolverCaminhoDeVozMock,
  registrarCustoDeVoz: vi.fn(),
  VozLedgerTerminalError: class VozLedgerTerminalError extends Error {},
}));

import { avisarLeadDaEscalacao } from "@/lib/agent-engine/agent/aviso-de-escalacao";
import { MOTIVO_PESSOA_ASSUMIU_A_CONVERSA } from "@/lib/agent-engine/agent/motivo-pessoa-assumiu";
import { WahaChannelAdapter } from "@/lib/agent-engine/edge/channel/waha-adapter";
import {
  PessoaAssumiuNoEnvioError,
  sendTurnMessage,
  type SendMessageInput,
} from "@/lib/agent-engine/edge/crm/send-message";

const FRONTEIRA = {
  organization_id: "org1",
  contact_id: "contact1",
  conversation_id: "conv1",
  service_revision: 1,
  demanda_id: null,
  demanda_revision: null,
};

/** O estado da conversa que a guarda lê. Mutável: o teste "assume" no meio. */
interface Estado {
  kind: string;
  handoff: boolean;
  dono: "user" | "ai" | null;
  doProprioTurno: boolean;
}

function banco(estado: Estado) {
  const sqls: string[] = [];
  const db = {
    query: vi.fn(async (sql: string) => {
      sqls.push(sql);
      if (sql.includes("from job_queue where id=$1")) {
        return { rows: [{ kind: estado.kind, payload: { service_boundary: FRONTEIRA } }], rowCount: 1 };
      }
      if (sql.includes("fn_autonomous_turn_revoked")) return { rows: [{ current: true }], rowCount: 1 };
      if (sql.includes("as handoff")) return { rows: [{ handoff: estado.handoff }], rowCount: 1 };
      if (sql.includes("conversation_assignment_events")) {
        return { rows: [{ do_proprio_turno: estado.doProprioTurno }], rowCount: 1 };
      }
      if (sql.includes("select v.assignee_kind")) return { rows: [{ assignee_kind: estado.dono }], rowCount: 1 };
      if (sql.includes("insert into send_ledger")) return { rows: [{ id: "ledger-1" }], rowCount: 1 };
      if (sql.includes("from messages")) return { rows: [], rowCount: 0 };
      if (sql.includes("organizations")) return { rows: [{ locale: "pt-BR" }], rowCount: 1 };
      return { rows: [{ ...FRONTEIRA, status: "open", demanda_fechada_em: null }], rowCount: 1 };
    }),
  };
  return { db, sqls };
}

const cfg = { supabase: {} as never };
const CLAIM = { worker_id: "w1", acquired_at: "2026-12-02T10:00:00.000Z" } as never;

const base: SendMessageInput = {
  tenantId: "org1",
  leadId: "contact1",
  jobId: "job1",
  jobClaim: CLAIM,
  seq: 1,
  conversationId: "conv1",
  body: "resposta da IA",
};

const comVoz: SendMessageInput = {
  ...base,
  voz: {
    textoOriginal: "resposta da IA",
    apiKey: "k",
    voiceId: "v",
    formato: "mp3",
    upload: async () => "path",
  } as never,
};

beforeEach(() => {
  sendMessageHandlerMock.mockReset().mockResolvedValue({ id: "msg1", status: "sent" });
  resolverCaminhoDeVozMock.mockReset();
});

describe("sendTurnMessage — a pessoa que assume no meio não recebe a fala da IA", () => {
  it("controle: conversa livre, a mensagem sai", async () => {
    const { db } = banco({ kind: "inbound_turn", handoff: false, dono: "ai", doProprioTurno: false });
    const r = await sendTurnMessage(db as never, cfg, base);
    expect(r.kind).toBe("sent");
    expect(sendMessageHandlerMock).toHaveBeenCalledTimes(1);
  });

  // SABOTAGEM: tirar a segunda chamada de `vetarSeUmaPessoaAssumiu` (a de depois da voz).
  it("⭐ a pessoa assume DURANTE a síntese de voz: o áudio não sai", async () => {
    const estado: Estado = { kind: "inbound_turn", handoff: false, dono: "ai", doProprioTurno: false };
    const { db } = banco(estado);
    resolverCaminhoDeVozMock.mockImplementation(async () => {
      // Os segundos do ElevenLabs: a atendente clica "Assumir" agora.
      estado.dono = "user";
      return { mediaStoragePath: "org1/conv1/voz.mp3", mimeType: "audio/mpeg", caracteres: 10, sintetizouAgora: true };
    });

    await expect(sendTurnMessage(db as never, cfg, comVoz)).rejects.toBeInstanceOf(PessoaAssumiuNoEnvioError);
    expect(resolverCaminhoDeVozMock).toHaveBeenCalledTimes(1);
    expect(sendMessageHandlerMock).not.toHaveBeenCalled();
  });

  it("a pessoa já tinha assumido antes da voz: nem a síntese é paga", async () => {
    const { db } = banco({ kind: "inbound_turn", handoff: true, dono: "user", doProprioTurno: false });
    await expect(sendTurnMessage(db as never, cfg, comVoz)).rejects.toBeInstanceOf(PessoaAssumiuNoEnvioError);
    expect(resolverCaminhoDeVozMock).not.toHaveBeenCalled();
    expect(sendMessageHandlerMock).not.toHaveBeenCalled();
  });

  // `followup_turn` usa a régua do follow-up (`isLeadInHandoff`, sem dono): o
  // envio dele é medido em `followup-fixo-ve-o-dono-humano.test.ts` (aqui ele
  // exigiria a agenda do fluxo).
  it("a resposta de caso passa pela mesma guarda", async () => {
    const { db } = banco({ kind: "case_reply_turn", handoff: false, dono: "user", doProprioTurno: false });
    await expect(sendTurnMessage(db as never, cfg, base)).rejects.toBeInstanceOf(PessoaAssumiuNoEnvioError);
    expect(sendMessageHandlerMock).not.toHaveBeenCalled();
  });

  it("kind que não é turno da IA (`operator_turn`) nem consulta a guarda", async () => {
    const { db, sqls } = banco({ kind: "operator_turn", handoff: true, dono: "user", doProprioTurno: false });
    const r = await sendTurnMessage(db as never, cfg, base);
    expect(r.kind).toBe("sent");
    expect(sqls.some((s) => s.includes("as handoff"))).toBe(false);
  });
});

describe("WahaChannelAdapter — o veto é desfecho, não falha nem opt-out", () => {
  it("vira `unavailable` com o motivo próprio", async () => {
    const { db } = banco({ kind: "inbound_turn", handoff: false, dono: "user", doProprioTurno: false });
    const adapter = new WahaChannelAdapter(db as never, cfg);
    expect(await adapter.send(base)).toEqual({ kind: "unavailable", reason: MOTIVO_PESSOA_ASSUMIU_A_CONVERSA });
  });
});

describe("aviso de escalação — passa pela guarda pelo mesmo caminho", () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
  const ids = { tenantId: "org1", leadId: "contact1", conversationId: "conv1", channelSessionId: "s1", jobId: "job1", jobClaim: CLAIM };

  async function avisar(estado: Estado) {
    const { db } = banco(estado);
    const channel = new WahaChannelAdapter(db as never, cfg);
    return avisarLeadDaEscalacao(db as never, ids, {
      motivo: "pediu_humano",
      channel,
      optedOutThisTurn: false,
      now: new Date("2026-12-02T15:00:00Z"),
      log,
      sleep: async () => {},
    } as never);
  }

  // SABOTAGEM: tirar a guarda de `sendTurnMessage` → o aviso sai por cima da atendente.
  it("uma pessoa assumiu antes do aviso sair: o aviso não sai e o desfecho diz por quê", async () => {
    const desfecho = await avisar({ kind: "inbound_turn", handoff: false, dono: "user", doProprioTurno: false });
    expect(sendMessageHandlerMock).not.toHaveBeenCalled();
    expect(desfecho).toEqual({ avisado: false, porque: MOTIVO_PESSOA_ASSUMIU_A_CONVERSA });
  });

  it("a transferência é do PRÓPRIO turno e ninguém escreveu depois: o aviso sai", async () => {
    const desfecho = await avisar({ kind: "inbound_turn", handoff: false, dono: "user", doProprioTurno: true });
    expect(sendMessageHandlerMock).toHaveBeenCalledTimes(1);
    expect(desfecho).toEqual({ avisado: true });
  });
});
