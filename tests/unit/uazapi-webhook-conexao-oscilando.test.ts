/**
 * O EMPURRÃO `connecting` DA UAZAPI NÃO ABRE "DESCONECTADO".
 *
 * O evento `connection` usa a mesma tradução do vigia (`saudeDoEstadoUazapi`).
 * Com o servidor oscilando entre `connecting` e `connected`, cada empurrão
 * `connecting` abria o crítico na Central e mandava e-mail, e o `connected`
 * seguinte mandava "voltou". O empurrão não tem a leitura anterior para saber
 * se a passagem persiste; quem confirma é o vigia (`vigia-conexao-oscilando`).
 *
 * Pelo seam de verdade (`handleInboundWebhook`), com a regra de aviso de
 * verdade e um banco em memória; só o e-mail é dublê.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", async (importOriginal) => {
  const original = await importOriginal<{ env: Record<string, unknown> }>();
  return { ...original, env: { ...original.env, UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "" } };
});

const emails: Array<{ tipo: string }> = [];
vi.mock("@/lib/channels/aviso-por-email", () => ({
  avisarConexaoPorEmail: vi.fn(async (_admin: unknown, args: { evento: { tipo: string } }) => {
    emails.push(args.evento);
    return "enviado";
  }),
}));

import { CHANNEL_PROVIDER_UAZAPI } from "@/lib/channels/capabilities";
import { handleInboundWebhook, type InboundWebhookInput } from "@/lib/channels/inbound";

const TOKEN = "0a1b2c3d-aa11-4b2c-bbbb-a123b4c5d6e7";

type Linha = Record<string, unknown>;
let tabelas: Record<string, Linha[]> = {};

function construtor(tabela: string) {
  const filtros: Array<[string, unknown]> = [];
  let op: "select" | "update" | "insert" | "upsert" = "select";
  let carga: Linha = {};
  const casa = (l: Linha) => filtros.every(([c, v]) => l[c] === v);
  const executar = () => {
    const linhas = (tabelas[tabela] ??= []);
    if (op === "update") {
      for (const l of linhas) if (casa(l)) Object.assign(l, carga);
    } else if (op === "insert") {
      linhas.push(tabela === "agent_inbox_items" ? { status: "open", ...carga } : { ...carga });
    } else if (op === "upsert") {
      const existente = linhas.find((l) => l.channel_session_id === carga.channel_session_id);
      if (existente) Object.assign(existente, carga);
      else linhas.push({ ...carga });
    } else {
      return { data: linhas.filter(casa).map((l) => ({ ...l })), error: null };
    }
    return { data: null, error: null };
  };
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (c: string, v: unknown) => {
      filtros.push([c, v]);
      return b;
    },
    maybeSingle: async () => ({ data: (executar().data as Linha[] | null)?.[0] ?? null, error: null }),
    update: (p: Linha) => ((op = "update"), (carga = p), b),
    insert: (p: Linha) => ((op = "insert"), (carga = p), b),
    upsert: (p: Linha) => ((op = "upsert"), (carga = p), b),
    then: (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => Promise.resolve(executar()).then(ok, erro),
  };
  return b;
}
const admin = { from: (t: string) => construtor(t) } as never;

const sessao: InboundWebhookInput["session"] = {
  id: "sess-1",
  organization_id: "org-1",
  provider: CHANNEL_PROVIDER_UAZAPI,
  display_name: "Comercial",
  phone_number: "+553599990000",
  session_ref: "3f9a1c2e4b7d",
};

let n = 0;
async function empurrao(estado: string) {
  n++;
  return handleInboundWebhook(admin, {
    session: sessao,
    rawBody: JSON.stringify({
      EventType: "connection",
      BaseUrl: "https://empresa.uazapi.com",
      instanceName: "comercial",
      owner: "553599990000",
      event_id: `ev-${n}-${Date.now()}`,
      instance: { status: estado },
    }),
    headers: new Headers(),
    secret: TOKEN,
  });
}

beforeEach(() => {
  emails.length = 0;
  // A linha da conexão existe: é no `metadata` dela que mora a marca da queda
  // em curso (`METADATA_QUEDA_EM_CURSO`), que decide se a volta manda e-mail.
  tabelas = {
    channel_sessions: [{ id: "sess-1", organization_id: "org-1", metadata: {} }],
    channel_session_health: [],
    agent_inbox_items: [],
  };
});

describe("empurrão de conexão", () => {
  it("connecting é ignorado: nada na Central, nenhum e-mail", async () => {
    const r = await empurrao("connecting");
    expect(r).toMatchObject({ ok: true, body: { status: "ignored", reason: "estado_de_passagem" } });
    expect(tabelas.agent_inbox_items).toHaveLength(0);
    expect(emails).toHaveLength(0);
  });

  it("o vaivém connecting/connected não manda e-mail", async () => {
    for (const e of ["connecting", "connected", "connecting", "connected"]) await empurrao(e);
    expect(emails).toHaveLength(0);
    expect(tabelas.agent_inbox_items).toHaveLength(0);
  });

  it("controle: disconnected abre a Central na hora; a volta rápida fecha sem e-mail nenhum", async () => {
    // O e-mail de queda espera 30 min (`ESPERA_PARA_EMAIL_DE_QUEDA_MS`) e quem o
    // manda é o vigia; sem e-mail de queda, também não sai "voltou".
    await empurrao("disconnected");
    expect(emails).toHaveLength(0);
    expect(tabelas.agent_inbox_items).toHaveLength(1);
    await empurrao("connected");
    expect(emails).toHaveLength(0);
    expect((tabelas.agent_inbox_items ?? []).filter((a) => a.status !== "resolved")).toHaveLength(0);
  });
});
