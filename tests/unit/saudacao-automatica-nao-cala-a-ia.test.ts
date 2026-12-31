import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O lead de anúncio escreve, o app WhatsApp Business responde sozinho 1 s depois
 * com a saudação, e o agente de IA tem de atender assim mesmo.
 *
 * A pausa, a regra do tempo, o gate do motor e a varredura são os REAIS: só o
 * banco é de memória. Trocar a pausa por um dublê faria este arquivo afirmar a
 * chamada, e não que a IA fala.
 */

vi.mock("@/lib/channels/contato-por-telefone", () => ({
  encontrarContatoPorTelefone: async () => null,
}));
vi.mock("@/lib/escalacao/numero-interno-de-aviso", () => ({
  ehNumeroInternoDeAviso: async () => false,
  registrarMensagemIgnorada: async () => undefined,
}));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));

import { inboundsNaoRespondidos } from "@/lib/agent-engine/agent/inbound-turn";
import { __test_fitToBudget } from "@/lib/agent-engine/edge/crm/get-lead-context";
import { decidirElegibilidade, normalizarInstante } from "@/lib/ai/elegibilidade/gate";
import {
  varrerSemResposta,
  type ConversaCandidata,
  type SemRespostaDb,
} from "@/lib/automacoes/varredura-sem-resposta";
import { ingestMetaEcho } from "@/lib/channels/meta/ingest";
import type { OutboundEchoEvent } from "@/lib/channels/meta/webhook";
import { ingestUazapiMensagem } from "@/lib/channels/uazapi/ingest";
import type { UazapiMensagemLida } from "@/lib/channels/uazapi/webhook";

const ORG = "org-1";
const CONV = "conversation-1";
const PERGUNTA = "quero falar com um atendente";
/** Instante do provedor da mensagem do lead. */
const T0 = new Date("2026-12-20T14:10:10.000Z");
const em = (ms: number) => new Date(T0.getTime() + ms);

type Linha = Record<string, unknown>;

function banco(silenciadaAte: string | null = null) {
  const conversa: Linha = {
    id: CONV,
    organization_id: ORG,
    contact_id: "contact-1",
    status: "open",
    assignee_kind: null,
    bot_silenced_until: silenciadaAte,
    last_inbound_at: T0.toISOString(),
    last_outbound_at: null,
  };
  const tabelas: Record<string, Linha[]> = {
    channel_sessions: [{ id: "session-1", organization_id: ORG, meta_phone_number_id: "phone-1" }],
    conversations: [conversa],
    contacts: [],
    organizations: [{ id: ORG, settings: {} }],
    messages: [
      {
        id: "entrada-1",
        organization_id: ORG,
        conversation_id: CONV,
        direction: "inbound",
        type: "text",
        body: PERGUNTA,
        sent_at: T0.toISOString(),
      },
    ],
  };
  const from = (tabela: string) => {
    const linhas = tabelas[tabela];
    if (!linhas) throw new Error(`tabela inesperada: ${tabela}`);
    let r = [...linhas];
    let patch: Linha | null = null;
    const fechar = () => {
      if (patch) for (const l of r) Object.assign(l, patch);
      return r;
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => ((r = r.filter((l) => l[c] === v)), q),
      is: (c: string, v: unknown) => ((r = r.filter((l) => (l[c] ?? null) === v)), q),
      in: (c: string, v: unknown[]) => ((r = r.filter((l) => v.includes(l[c]))), q),
      gte: (c: string, v: string) => ((r = r.filter((l) => String(l[c]) >= v)), q),
      lte: (c: string, v: string) => ((r = r.filter((l) => String(l[c]) <= v)), q),
      // A pausa manual só grava se o silêncio não aumentou desde a leitura.
      or: (filtro: string) => {
        const limite = /^bot_silenced_until\.is\.null,bot_silenced_until\.lt\."([^"]+)"$/.exec(filtro)?.[1];
        if (!limite) throw new Error(`filtro não modelado: ${filtro}`);
        r = r.filter((l) => {
          const atual = l.bot_silenced_until as string | null;
          return atual === null || (atual !== "infinity" && new Date(atual) < new Date(limite));
        });
        return q;
      },
      order: (c: string) => (r.sort((a, b) => String(a[c]).localeCompare(String(b[c]))), q),
      limit: (n: number) => ((r = r.slice(0, n)), q),
      insert: (l: Linha) => {
        const nova = { id: `saida-${linhas.length}`, ...l };
        linhas.push(nova);
        r = [nova];
        return q;
      },
      update: (p: Linha) => ((patch = p), q),
      maybeSingle: async () => ({ data: fechar()[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: fechar(), error: null }).then(ok),
    };
    return q;
  };
  const rpc = async (nome: string, args: Linha) => {
    if (nome === "fn_upsert_wa_contact") return { data: "contact-1", error: null };
    if (nome === "fn_upsert_wa_conversation") return { data: CONV, error: null };
    if (nome === "fn_mark_conversation_message")
      conversa[args.p_direction === "inbound" ? "last_inbound_at" : "last_outbound_at"] = args.p_at;
    return { data: null, error: null };
  };
  return {
    admin: { from, rpc } as unknown as SupabaseClient,
    conversa,
    saida: () => tabelas.messages!.find((m) => m.direction === "outbound")!,
    mensagens: tabelas.messages!,
  };
}
type Banco = ReturnType<typeof banco>;

const eco = (enviadaEm: Date, extra: Partial<OutboundEchoEvent> = {}): OutboundEchoEvent => ({
  kind: "outbound_echo",
  wabaId: "waba-1",
  phoneNumberId: "phone-1",
  externalId: "wamid.ECO",
  to: "5519999999999",
  sentAt: enviadaEm,
  type: "text",
  text: "Olá! Já vamos te atender.",
  media: null,
  ...extra,
});

/** O que o drain e o turno perguntam antes de falar. */
function motivoDoMotor(b: Banco, agora: Date): string {
  const d = decidirElegibilidade({
    orgStatus: "active",
    canalDesativado: false,
    modo: "open",
    forceHuman: false,
    contatoInterno: false,
    contatoDaEquipe: false,
    aiOptOut: false,
    botSilencedUntil: normalizarInstante(b.conversa.bot_silenced_until as string | null),
    assigneeKind: null,
    aiAuthorizedAt: null,
    preGoLiveAtivo: false,
    numeroDeTesteAutorizado: false,
    agora,
    ttlMs: 1_000,
  });
  return d.permite ? "fala" : d.motivo;
}

beforeEach(() => {
  vi.useFakeTimers({ now: em(3_000) });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("canal oficial: o eco do app", () => {
  it("saudação 1 s depois da primeira mensagem: marcada, e a IA segue liberada", async () => {
    const b = banco();
    await ingestMetaEcho(b.admin, eco(em(1_000)), { organizationId: ORG });

    expect(b.saida()).toMatchObject({
      sent_via: "external_device",
      metadata: { from_business_app: true, resposta_automatica_do_app: true },
    });
    expect(b.conversa).not.toHaveProperty("last_handoff_at");
    expect(motivoDoMotor(b, em(10_000))).toBe("fala");
  });

  it("resposta de pessoa, 20 s depois: pausa como sempre", async () => {
    const b = banco();
    await ingestMetaEcho(b.admin, eco(em(20_000)), { organizationId: ORG });

    expect(b.saida().metadata).not.toHaveProperty("resposta_automatica_do_app");
    expect(motivoDoMotor(b, em(30_000))).toBe("conversa_silenciada");
  });

  it("foto 1 s depois é de pessoa: pausa", async () => {
    const b = banco();
    await ingestMetaEcho(b.admin, eco(em(1_000), { type: "image", text: null }), {
      organizationId: ORG,
    });
    expect(motivoDoMotor(b, em(10_000))).toBe("conversa_silenciada");
  });

  it("conversa já em atendimento humano: o prazo renova e o silêncio não é encurtado", async () => {
    const curto = banco(em(600_000).toISOString());
    await ingestMetaEcho(curto.admin, eco(em(1_000)), { organizationId: ORG });
    expect(curto.conversa.bot_silenced_until).toBe(em(3_000 + 3_600_000).toISOString());

    const formal = banco("infinity");
    await ingestMetaEcho(formal.admin, eco(em(1_000)), { organizationId: ORG });
    expect(formal.conversa.bot_silenced_until).toBe("infinity");
  });

  it("silêncio antigo, já vencido, não conta como atendimento em curso", async () => {
    const b = banco(em(-3_600_000).toISOString());
    await ingestMetaEcho(b.admin, eco(em(1_000)), { organizationId: ORG });
    expect(motivoDoMotor(b, em(10_000))).toBe("fala");
  });
});

describe("canal por QR code (uazapi)", () => {
  const msg = (extra: Partial<UazapiMensagemLida>): UazapiMensagemLida => ({
    direction: "outbound",
    viaApi: false,
    externalId: "3EB0AAAA1111",
    chatId: "5519999999999@s.whatsapp.net",
    phone: "+5519999999999",
    lid: null,
    displayName: null,
    text: "Olá! Já vamos te atender.",
    tipo: "text",
    mime: null,
    sentAt: em(1_000).toISOString(),
    quotedExternalId: null,
    anuncio: null,
    ...extra,
  });
  const ingerir = async (extra: Partial<UazapiMensagemLida> = {}) => {
    const b = banco();
    await ingestUazapiMensagem(b.admin, {
      organizationId: ORG,
      channelSessionId: "session-1",
      msg: msg(extra),
    });
    return b;
  };

  it("saudação do aparelho não pausa", async () => {
    const b = await ingerir();
    expect(b.saida().metadata).toMatchObject({ resposta_automatica_do_app: true });
    expect(motivoDoMotor(b, em(10_000))).toBe("fala");
  });

  it.each([
    ["pessoa no aparelho, 20 s depois", { sentAt: em(20_000).toISOString() }],
    ["outro SISTEMA respondendo pela API em 1 s", { viaApi: true }],
    ["sem o instante do provedor", { sentAt: null }],
  ])("%s: pausa", async (_nome, extra) => {
    expect(motivoDoMotor(await ingerir(extra), em(30_000))).toBe("conversa_silenciada");
  });
});

describe("depois da pausa: a saudação não conta como resposta", () => {
  const pendentes = (b: Banco) => {
    const historico = b.mensagens.map((m) => ({
      media_url: null,
      media_storage_path: null,
      media_mime: null,
      media_derived_text: null,
      metadata: null,
      ...m,
      sent_at: new Date(String(m.sent_at)),
    }));
    const contexto = __test_fitToBudget({} as never, historico as never, 10_000, "America/Sao_Paulo", true);
    return inboundsNaoRespondidos(contexto.messages);
  };

  it("o turno ainda ouve o que o lead escreveu antes da saudação", async () => {
    const b = banco();
    await ingestMetaEcho(b.admin, eco(em(1_000)), { organizationId: ORG });
    expect(pendentes(b)).toEqual([PERGUNTA]);
  });

  it("a resposta de uma pessoa continua fechando a pergunta", async () => {
    const b = banco();
    await ingestMetaEcho(b.admin, eco(em(20_000)), { organizationId: ORG });
    expect(pendentes(b)).toEqual([]);
  });
});

describe('automação "contato sem resposta, 30 min"', () => {
  /** A varredura real, com a janela do banco aplicada sobre a conversa gravada. */
  async function iniciadasEm(b: Banco, agora: Date): Promise<number> {
    const db: SemRespostaDb = {
      automacoesArmadas: async () => [
        {
          id: "ptr-1",
          organization_id: ORG,
          active_version_id: "v1",
          gatilhos: [{ kind: "no_reply", after_minutes: 30, only_if_last_was_outbound: true }],
        },
      ],
      modoLeitura: async () => false,
      conversasCandidatas: async (_o, desde, ate) => {
        const c = b.conversa as unknown as ConversaCandidata;
        return c.last_outbound_at >= desde && c.last_outbound_at <= ate ? [c] : [];
      },
      ultimasSaidas: async () => new Map([[CONV, { id: "saida-1", pointer_id: null }]]),
      jaIniciadas: async () => new Set(),
      iniciar: async () => ({ resultado: "iniciada", enrollment_id: "e" }),
    };
    return (await varrerSemResposta(db, agora)).iniciadas;
  }
  const MIN = 60_000;

  it.each([
    ["1 s depois da entrada", 1_000],
    ["no mesmo segundo da entrada", 0],
  ])("saudação %s: sai aos 30 min contados dela, não aos 61", async (_nome, atraso) => {
    const b = banco();
    await ingestMetaEcho(b.admin, eco(em(atraso)), { organizationId: ORG });
    expect(await iniciadasEm(b, em(atraso + 30 * MIN - 1_000))).toBe(0);
    expect(await iniciadasEm(b, em(atraso + 30 * MIN))).toBe(1);
  });

  it("a IA respondeu depois da saudação: os 30 min contam da resposta dela", async () => {
    const b = banco();
    await ingestMetaEcho(b.admin, eco(em(1_000)), { organizationId: ORG });
    b.conversa.last_outbound_at = em(20_000).toISOString();
    expect(await iniciadasEm(b, em(30 * MIN + 1_000))).toBe(0);
    expect(await iniciadasEm(b, em(30 * MIN + 20_000))).toBe(1);
  });

  it("pessoa atendendo: aos 30 min a automação segue calada, como hoje", async () => {
    const b = banco();
    await ingestMetaEcho(b.admin, eco(em(20_000)), { organizationId: ORG });
    expect(await iniciadasEm(b, em(31 * MIN))).toBe(0);
  });
});
