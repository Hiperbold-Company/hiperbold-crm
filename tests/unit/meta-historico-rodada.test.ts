/**
 * D-172 item 2: a RODADA que importa um lote do histórico do app WhatsApp Business.
 *
 * O banco é um dublê em memória (só `messages` e `channel_sessions`, mais as RPCs); o que se prova
 * é o que a rodada grava e o que ela NÃO chama:
 *   - conversas viram linhas `historico_importado`, encerradas pela RPC importada, sem duplicar o
 *     que já existe pelo `external_id`;
 *   - a mídia que chega depois completa o marcador `aguardando_meta` e pede a persistência;
 *   - a recusa da empresa não grava nada;
 *   - titular apagado a pedido não volta;
 *   - NENHUMA chamada ao caminho ao vivo (`ingestMetaInbound`/`ingestMetaEcho`), à pausa da IA nem
 *     ao carimbo da conversa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const vivo = vi.hoisted(() => ({
  ingestMetaInbound: vi.fn(),
  ingestMetaEcho: vi.fn(),
  pausar: vi.fn(),
  marcar: vi.fn(),
}));
vi.mock("@/lib/channels/meta/ingest", () => ({
  ingestMetaInbound: vivo.ingestMetaInbound,
  ingestMetaEcho: vivo.ingestMetaEcho,
}));
vi.mock("@/lib/escalacao/atendimento-manual", () => ({ pausarIaPorAtendimentoManual: vivo.pausar }));
vi.mock("@/lib/channels/marcar-conversa", () => ({ marcarConversaComMensagem: vivo.marcar }));
vi.mock("@/lib/channels/contato-por-telefone", () => ({ encontrarContatoPorTelefone: async () => null }));
vi.mock("@/lib/escalacao/numero-interno-de-aviso", () => ({ ehNumeroInternoDeAviso: async () => false }));
vi.mock("@/lib/logger", () => ({ logger: { info: () => undefined, warn: () => undefined, error: () => undefined } }));

import {
  ROTULO_DA_MIDIA_DO_HISTORICO,
  processarLoteDoHistorico,
  umPorOrganizacao,
} from "@/lib/channels/meta/historico-rodada";

interface Linha {
  id: string;
  organization_id: string;
  external_id: string;
  conversation_id: string;
  [k: string]: unknown;
}

const banco = {
  mensagens: [] as Linha[],
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  apagado: false as unknown,
};

function adminFalso(): SupabaseClient {
  const from = (tabela: string) => {
    const filtros: Array<[string, string, unknown]> = [];
    let operacao: "select" | "insert" | "update" = "select";
    let carga: unknown = null;
    const casa = (l: Record<string, unknown>) =>
      filtros.every(([op, col, v]) => (op === "in" ? (v as unknown[]).includes(l[col]) : l[col] === v));
    const executar = () => {
      if (tabela === "channel_sessions") {
        return { data: { id: "s1", meta_phone_number_id: "pn-1" }, error: null };
      }
      if (operacao === "insert") {
        const linhas = (Array.isArray(carga) ? carga : [carga]) as Linha[];
        if (linhas.some((l) => banco.mensagens.some((m) => m.external_id === l.external_id))) {
          return { data: null, error: { code: "23505", message: "duplicate" } };
        }
        const gravadas = linhas.map((l) => ({ ...l, id: `m-${banco.mensagens.length + Math.random()}` }));
        banco.mensagens.push(...gravadas);
        return { data: gravadas, error: null };
      }
      if (operacao === "update") {
        for (const m of banco.mensagens.filter(casa)) Object.assign(m, carga);
        return { data: null, error: null };
      }
      return { data: banco.mensagens.filter(casa), error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      insert: (linhas: unknown) => {
        operacao = "insert";
        carga = linhas;
        return q;
      },
      update: (patch: unknown) => {
        operacao = "update";
        carga = patch;
        return q;
      },
      eq: (col: string, v: unknown) => (filtros.push(["eq", col, v]), q),
      in: (col: string, v: unknown) => (filtros.push(["in", col, v]), q),
      is: () => q,
      limit: () => q,
      maybeSingle: async () => {
        const r = executar();
        const d = r.data;
        return { data: Array.isArray(d) ? (d[0] ?? null) : d, error: r.error };
      },
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(executar()).then(ok, ko),
    };
    return q;
  };
  const rpc = async (nome: string, args: Record<string, unknown>) => {
    banco.rpcs.push({ nome, args });
    if (nome === "fn_titular_apagado_a_pedido") return { data: banco.apagado, error: null };
    if (nome === "fn_upsert_wa_contact") return { data: "c1", error: null };
    if (nome === "fn_upsert_wa_conversation_importada") return { data: "conv1", error: null };
    return { data: null, error: null };
  };
  return { from, rpc } as unknown as SupabaseClient;
}

const metadata = { display_phone_number: "15550783881", phone_number_id: "pn-1" };
const lote = (payload: unknown) => ({
  id: "lote-1",
  organization_id: "org-1",
  channel_session_id: "s1",
  phone_number_id: "pn-1",
  payload,
});
const longe = () => ({ prazo: Date.now() + 60_000 });

const conversas = {
  metadata,
  history: [
    {
      metadata: { phase: 0, chunk_order: 1, progress: 100 },
      threads: [
        {
          id: "5511988887777",
          context: { wa_id: "5511988887777" },
          messages: [
            { from: "15550783881", id: "wamid.A", timestamp: "1739230955", type: "text", text: { body: "Olá" } },
            { from: "15550783881", id: "wamid.B", timestamp: "1739230970", type: "media_placeholder" },
            {
              from: "5511988887777",
              from_user_id: "BR.1",
              id: "wamid.C",
              timestamp: "1739230971",
              type: "text",
              text: { body: "Obrigado" },
            },
          ],
        },
      ],
    },
  ],
};

beforeEach(() => {
  banco.mensagens.length = 0;
  banco.rpcs.length = 0;
  banco.apagado = false;
  for (const f of Object.values(vivo)) f.mockReset();
});

function semCaminhoAoVivo() {
  expect(vivo.ingestMetaInbound).not.toHaveBeenCalled();
  expect(vivo.ingestMetaEcho).not.toHaveBeenCalled();
  expect(vivo.pausar).not.toHaveBeenCalled();
  expect(vivo.marcar).not.toHaveBeenCalled();
}

describe("processarLoteDoHistorico · conversas", () => {
  it("⭐ cada mensagem vira linha historico_importado, na conversa importada, sem o caminho ao vivo", async () => {
    const r = await processarLoteDoHistorico(adminFalso(), lote(conversas), longe());
    expect(r).toMatchObject({ estado: "processado", tipo: "conversas", progresso: 100 });
    expect(r.contagem).toMatchObject({ conversas: 1, gravadas: 3, existentes: 0 });

    const porId = Object.fromEntries(banco.mensagens.map((m) => [m.external_id, m]));
    expect(porId["wamid.A"]).toMatchObject({
      organization_id: "org-1",
      conversation_id: "conv1",
      channel_session_id: "s1",
      direction: "outbound",
      status: "sent",
      sent_via: "external_device",
      body: "Olá",
      metadata: { historico_importado: "true", from_business_app: true },
    });
    expect(porId["wamid.B"]).toMatchObject({
      type: "text",
      body: ROTULO_DA_MIDIA_DO_HISTORICO,
      metadata: { historico_importado: "true", media_status: "aguardando_meta" },
    });
    expect(porId["wamid.C"]).toMatchObject({ direction: "inbound", status: "delivered", body: "Obrigado" });
    expect(porId["wamid.C"]!.metadata).toEqual({ historico_importado: "true" });

    const conversa = banco.rpcs.find((c) => c.nome === "fn_upsert_wa_conversation_importada");
    expect(conversa?.args).toMatchObject({ p_org: "org-1", p_contact: "c1", p_session: "s1" });
    expect(banco.rpcs.some((c) => c.nome === "fn_upsert_wa_conversation")).toBe(false);
    expect(banco.rpcs.some((c) => c.nome === "emit_event")).toBe(false);
    semCaminhoAoVivo();
  });

  it("⭐ repetir o mesmo lote (reentrega ou rodada retomada) não duplica nada", async () => {
    await processarLoteDoHistorico(adminFalso(), lote(conversas), longe());
    const r = await processarLoteDoHistorico(adminFalso(), lote(conversas), longe());
    expect(banco.mensagens).toHaveLength(3);
    expect(r.contagem).toMatchObject({ gravadas: 0, existentes: 3 });
  });

  it("⭐ titular apagado a pedido (LGPD) não volta: nem contato, nem linha", async () => {
    banco.apagado = true;
    const r = await processarLoteDoHistorico(adminFalso(), lote(conversas), longe());
    expect(r.contagem).toMatchObject({ ignoradas: 3, gravadas: 0 });
    expect(banco.mensagens).toHaveLength(0);
    expect(banco.rpcs.some((c) => c.nome === "fn_upsert_wa_contact")).toBe(false);
  });

  it("a pergunta do titular sem resposta booleana para o lote (falha fechada)", async () => {
    banco.apagado = null;
    await expect(processarLoteDoHistorico(adminFalso(), lote(conversas), longe())).rejects.toThrow(
      /fn_titular_apagado_a_pedido/,
    );
    expect(banco.mensagens).toHaveLength(0);
  });

  it("prazo esgotado: devolve incompleto sem gravar (a rodada seguinte retoma)", async () => {
    const r = await processarLoteDoHistorico(adminFalso(), lote(conversas), { prazo: Date.now() - 1 });
    expect(r.estado).toBe("incompleto");
    expect(r.estado === "incompleto" && r.proximo).toBe(0);
    expect(banco.mensagens).toHaveLength(0);
  });

  it("⭐ retoma de `inicio`: as conversas já feitas não são relidas, e o lote termina", async () => {
    const duas = {
      metadata,
      history: [
        {
          metadata: { phase: 0, chunk_order: 1, progress: 100 },
          threads: [
            ...conversas.history[0]!.threads,
            {
              id: "5511977776666",
              context: { wa_id: "5511977776666" },
              messages: [
                { from: "5511977776666", id: "wamid.D", timestamp: "1739231000", type: "text", text: { body: "Oi" } },
              ],
            },
          ],
        },
      ],
    };
    const r = await processarLoteDoHistorico(adminFalso(), lote(duas), { prazo: Date.now() + 60_000, inicio: 1 });
    expect(r.estado).toBe("processado");
    expect(banco.mensagens.map((m) => m.external_id)).toEqual(["wamid.D"]);
  });
});

describe("umPorOrganizacao · uma organização não monopoliza a rodada", () => {
  it("⭐ pega o lote mais antigo de cada organização, até o teto", () => {
    const fila = [
      { id: "a1", organization_id: "A" },
      { id: "a2", organization_id: "A" },
      { id: "b1", organization_id: "B" },
      { id: "a3", organization_id: "A" },
      { id: "c1", organization_id: "C" },
    ];
    expect(umPorOrganizacao(fila, 10).map((l) => l.id)).toEqual(["a1", "b1", "c1"]);
    expect(umPorOrganizacao(fila, 2).map((l) => l.id)).toEqual(["a1", "b1"]);
  });
});

describe("processarLoteDoHistorico · mídia que chega depois", () => {
  it("⭐ completa o marcador aguardando_meta e pede a persistência", async () => {
    await processarLoteDoHistorico(adminFalso(), lote(conversas), longe());
    const midia = {
      metadata,
      message_echoes: [
        {
          from: "15550783881",
          to: "5511988887777",
          id: "wamid.B",
          timestamp: "1739230970",
          type: "image",
          image: { caption: "Foto", mime_type: "image/jpeg", id: "media-9" },
        },
      ],
    };
    const r = await processarLoteDoHistorico(adminFalso(), lote(midia), longe());
    expect(r).toMatchObject({ estado: "processado", tipo: "midias" });
    expect(r.contagem.midiasAtualizadas).toBe(1);

    const b = banco.mensagens.find((m) => m.external_id === "wamid.B")!;
    expect(b).toMatchObject({
      type: "image",
      body: "Foto",
      media_url: "meta-media:media-9",
      media_mime: "image/jpeg",
      metadata: { historico_importado: "true", media_status: "pendente", meta_media_id: "media-9" },
    });
    const emit = banco.rpcs.find((c) => c.nome === "emit_event");
    expect(emit?.args).toMatchObject({ p_event_type: "media.persist_requested", p_entity_id: b.id });
    semCaminhoAoVivo();
  });

  it("mídia de mensagem que não está no CRM entra como linha importada, com a mídia", async () => {
    const midia = {
      metadata,
      messages: [
        {
          from: "5511988887777",
          from_user_id: "BR.1",
          id: "wamid.Z",
          timestamp: "1739230999",
          type: "document",
          document: { mime_type: "application/pdf", id: "media-3", filename: "orcamento.pdf" },
        },
      ],
    };
    const r = await processarLoteDoHistorico(adminFalso(), lote(midia), longe());
    expect(r.contagem.midiasInseridas).toBe(1);
    expect(banco.mensagens[0]).toMatchObject({
      external_id: "wamid.Z",
      direction: "inbound",
      type: "document",
      media_url: "meta-media:media-3",
      metadata: { historico_importado: "true", media_status: "pendente", media_filename: "orcamento.pdf" },
    });
    expect(banco.rpcs.some((c) => c.nome === "emit_event")).toBe(true);
    semCaminhoAoVivo();
  });

  it("linha que NÃO é marcador do histórico (veio ao vivo) não é tocada", async () => {
    banco.mensagens.push({
      id: "m-vivo",
      organization_id: "org-1",
      external_id: "wamid.V",
      conversation_id: "conv1",
      type: "image",
      metadata: { from_business_app: true },
    });
    const midia = {
      metadata,
      messages: [
        { from: "5511988887777", id: "wamid.V", timestamp: "1", type: "image", image: { id: "media-1" } },
      ],
    };
    const r = await processarLoteDoHistorico(adminFalso(), lote(midia), longe());
    expect(r.contagem).toMatchObject({ existentes: 1, midiasAtualizadas: 0 });
    expect(banco.mensagens[0]!.metadata).toEqual({ from_business_app: true });
  });
});

describe("processarLoteDoHistorico · recusa", () => {
  it("⭐ a empresa recusou: processado, nada gravado, nenhuma RPC", async () => {
    const r = await processarLoteDoHistorico(
      adminFalso(),
      lote({ metadata, history: [{ errors: [{ code: 2593109 }] }] }),
      longe(),
    );
    expect(r).toMatchObject({ estado: "processado", tipo: "recusado", codigo: 2593109 });
    expect(banco.mensagens).toHaveLength(0);
    expect(banco.rpcs).toHaveLength(0);
    semCaminhoAoVivo();
  });
});
