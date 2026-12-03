/**
 * A rodada manda a IMAGEM da campanha (1091).
 *
 * - QR (texto livre): o 1º balão é imagem com o texto de legenda; com balões,
 *   os seguintes são texto. O ctx leva `midiaDaCampanha` (a exceção de posse).
 * - Oficial (modelo): o cabeçalho `header:1` é um link assinado gerado NO ENVIO,
 *   com prazo curto, e não fica congelado no destinatário.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";

const mundo = vi.hoisted(() => ({
  envios: [] as Array<{ ctx: Record<string, unknown>; input: Record<string, unknown> }>,
  assinaturas: [] as Array<{ caminho: string; prazo: number; quando: number }>,
}));

vi.mock("@/lib/logger", () => ({ logger: { info: () => undefined, warn: () => undefined, error: () => undefined } }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ({}) }));
vi.mock("@/lib/agent-engine/pacing/store", () => ({
  loadChannelKnobs: async () => ({
    knobs: { ...PACING_DEFAULTS, throttleMs: 0, jitterMaxMs: 0 },
    numberActivatedAt: null,
  }),
  loadPacingState: async () => ({ lastSentAt: null, sentToday: 0, numberActivatedAt: null }),
  recordSend: async () => undefined,
}));
vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: async (_admin: unknown, _org: string, contato: string) => ({ conversation_id: `conv:${contato}` }),
}));
vi.mock("@/lib/campanhas/baloes", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  pausaEntreBaloes: () => 0,
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: async (_s: unknown, ctx: Record<string, unknown>, input: Record<string, unknown>) => {
    mundo.envios.push({ ctx, input });
    return { id: `msg-${mundo.envios.length}`, status: "sent" };
  },
}));

import { rodarUmaRodadaDeCampanha } from "@/lib/campanhas/rodada";

type Linha = Record<string, unknown>;
const AGORA = new Date("2026-10-20T14:00:00.000Z");
const ORG = "11111111-1111-4111-8111-111111111111";
const CAMP = "33333333-3333-4333-8333-333333333333";
const CAMINHO = `${ORG}/campanhas/${CAMP}/abc.jpg`;

function fakeAdmin(tabelas: Record<string, Linha[]>) {
  const de = (tabela: string) => {
    const filtros: Array<(l: Linha) => boolean> = [];
    let limite = Infinity;
    let patch: Linha | null = null;
    const resolver = () => {
      const linhas = (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l))).slice(0, limite);
      if (patch) for (const l of linhas) Object.assign(l, patch);
      return { data: linhas, error: null, count: linhas.length };
    };
    const b: Record<string, unknown> = new Proxy(
      {},
      {
        get(_alvo, metodo) {
          switch (metodo) {
            case "then":
              return (ok: (v: unknown) => unknown) => Promise.resolve(resolver()).then(ok);
            case "maybeSingle":
              return async () => ({ data: resolver().data[0] ?? null, error: null });
            case "update":
              return (p: Linha) => ((patch = p), b);
            case "eq":
              return (coluna: string, valor: unknown) => {
                if (coluna === "organizations.status") filtros.push((l) => (l.organizations as Linha).status === valor);
                else filtros.push((l) => l[coluna] === valor);
                return b;
              };
            case "in":
              return (coluna: string, valores: unknown[]) => (filtros.push((l) => valores.includes(l[coluna])), b);
            case "gte":
              return (coluna: string, valor: string) => (filtros.push((l) => String(l[coluna] ?? "") >= valor), b);
            case "not":
              return (coluna: string) => (filtros.push((l) => l[coluna] != null), b);
            case "limit":
              return (n: number) => ((limite = n), b);
            default:
              return () => b;
          }
        },
      },
    );
    return b;
  };
  return {
    from: de,
    storage: {
      from: () => ({
        createSignedUrl: async (caminho: string, prazo: number) => {
          mundo.assinaturas.push({ caminho, prazo, quando: mundo.envios.length });
          return { data: { signedUrl: `https://storage.test/sign/${caminho}?token=t${mundo.assinaturas.length}` }, error: null };
        },
      }),
    },
  } as never;
}

function cenario(modo: "text" | "template", split = false) {
  const destinatario: Linha = {
    id: "r-ana",
    campaign_id: CAMP,
    status: "pending",
    sent_at: null,
    contact_id: "ana",
    recipient_address: null,
    rendered_body: modo === "text" ? "Oi Ana\n\nSegundo parágrafo" : "Oi Ana, a promoção começou",
    variables: modo === "text" ? {} : { modelo: { "1": "Ana" } },
    contacts: {
      id: "ana",
      name: "Ana",
      display_name: null,
      phone_number: "+5581999990000",
      is_blocked: false,
      is_personal: false,
      is_anonymized: false,
      consent: null,
    },
  };
  const tabelas: Record<string, Linha[]> = {
    campaigns: [
      {
        id: CAMP,
        organization_id: ORG,
        channel_session_id: "num",
        name: "promo",
        message_mode: modo,
        provider_template_name: modo === "template" ? "promo_imagem" : null,
        provider_template_language: modo === "template" ? "pt_BR" : null,
        message_body: modo === "text" ? "Oi {{nome}}\n\nSegundo parágrafo" : null,
        content_version: 1,
        intervalo_segundos: null,
        intervalo_variacao_segundos: 0,
        janela_inicio_hora: null,
        janela_fim_hora: null,
        teto_diario: null,
        teto_horario: null,
        velocidade: "gradual",
        split_messages: split,
        media_storage_path: CAMINHO,
        media_mime: "image/jpeg",
        media_filename: "promo.jpg",
        media_size_bytes: 2048,
        status: "running",
        started_at: "2026-10-20T11:00:00.000Z",
        paused_at: null,
        organizations: { status: "active" },
      },
    ],
    campaign_recipients: [destinatario],
    campaign_channel_sessions: [],
    channel_sessions: [{ id: "num", organization_id: ORG, status: "WORKING", daily_message_limit: null }],
  };
  return { admin: fakeAdmin(tabelas), tabelas };
}

beforeEach(() => {
  mundo.envios = [];
  mundo.assinaturas = [];
});

describe("rodada × imagem da campanha", () => {
  it("⭐ QR: o balão é imagem com o texto de legenda, e o ctx abre só esta campanha", async () => {
    const { admin } = cenario("text");
    await rodarUmaRodadaDeCampanha(admin, AGORA);
    expect(mundo.envios).toHaveLength(1);
    const { ctx, input } = mundo.envios[0]!;
    expect(input).toMatchObject({ type: "image", media_storage_path: CAMINHO, media_mime: "image/jpeg" });
    expect(String(input.body)).toContain("Oi Ana");
    expect(ctx.midiaDaCampanha).toEqual({ campaignId: CAMP });
    expect(mundo.assinaturas).toHaveLength(0);
  });

  it("⭐ QR com balões: imagem no 1º, o resto como texto", async () => {
    const { admin } = cenario("text", true);
    await rodarUmaRodadaDeCampanha(admin, AGORA);
    expect(mundo.envios.map((e) => e.input.type)).toEqual(["image", "text"]);
    expect(mundo.envios[1]!.input.media_storage_path).toBeUndefined();
    expect(mundo.envios[1]!.input.body).toBe("Segundo parágrafo");
  });

  it("⭐ oficial: o cabeçalho é o link assinado gerado no envio, com prazo curto", async () => {
    const { admin, tabelas } = cenario("template");
    await rodarUmaRodadaDeCampanha(admin, AGORA);
    expect(mundo.envios).toHaveLength(1);
    expect(mundo.assinaturas).toEqual([{ caminho: CAMINHO, prazo: 600, quando: 0 }]);
    const { input } = mundo.envios[0]!;
    expect(input.type).toBe("template");
    expect(input.media_storage_path).toBeUndefined();
    expect((input.template_values as Record<string, string>)["header:1"]).toMatch(/^https:\/\/storage\.test\/sign\//);
    expect((input.template_values as Record<string, string>)["1"]).toBe("Ana");
    // O link não fica congelado no destinatário.
    expect(JSON.stringify(tabelas.campaign_recipients![0]!.variables)).not.toContain("storage.test");
  });
});
