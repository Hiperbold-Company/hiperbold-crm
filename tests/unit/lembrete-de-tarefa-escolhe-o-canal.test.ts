// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const envio = vi.hoisted(() => ({ send: vi.fn(async () => ({})), abrir: vi.fn(async () => "conversa-1") }));

vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: envio.send }));
vi.mock("@/lib/automation/start-conversation", async (original) => ({
  ...(await original<typeof import("@/lib/automation/start-conversation")>()),
  ensureConversation: envio.abrir,
}));
vi.mock("@/lib/automation/throttle", () => ({ espacarEnvio: vi.fn(async () => undefined) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/cron/piso-ocioso", () => ({ recursoOcioso: vi.fn(async () => false) }));
vi.mock("@/lib/organizacao/operante", async (original) => ({
  ...(await original<object>()),
  idsDeOrgsParadas: vi.fn(async () => []),
}));
vi.mock("@/lib/notifications/web_push", async (original) => ({
  ...(await original<object>()),
  enviarPushAoUsuario: vi.fn(async () => undefined),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco() }));

type Linha = Record<string, unknown>;
let sessoes: Linha[];
let conversas: Linha[];
let avisos: Linha[];

function banco() {
  const tabelas: Record<string, () => Linha[]> = {
    crm_tasks: () => [
      {
        id: "tarefa-1",
        organization_id: "org-1",
        assigned_to: "pessoa-1",
        due_date: new Date(Date.now() + 10 * 60_000).toISOString(),
        status: "pending",
        title: "Ligar para o cliente",
      },
    ],
    user_organizations: () => [{ organization_id: "org-1", user_id: "pessoa-1" }],
    agent_inbox_items: () => avisos,
    channel_sessions: () => sessoes,
    contacts: () => [{ id: "contato-1" }],
    conversations: () => conversas,
  };
  return {
    auth: {
      admin: {
        getUserById: async () => ({
          data: { user: { user_metadata: { lembretes_de_tarefa: { whatsapp: true, whatsapp_numero: "5511999990000" } } } },
          error: null,
        }),
      },
    },
    from(tabela: string) {
      const filtros: Array<(l: Linha) => boolean> = [];
      const linhas = () => (tabelas[tabela]?.() ?? []).filter((l) => filtros.every((f) => f(l)));
      const q: Record<string, unknown> = {};
      const mesmo = () => q;
      const comparar = (coluna: string, ok: (v: string) => boolean) => {
        if (coluna === "due_date") filtros.push((l) => ok(String(l[coluna])));
        return q;
      };
      Object.assign(q, {
        select: mesmo,
        not: mesmo,
        is: mesmo,
        order: mesmo,
        limit: mesmo,
        // As tarefas vêm em duas consultas (vencidas e a vencer): sem o prazo, a mesma viria nas duas.
        gte: (coluna: string, valor: string) => comparar(coluna, (v) => v >= valor),
        gt: (coluna: string, valor: string) => comparar(coluna, (v) => v > valor),
        lte: (coluna: string, valor: string) => comparar(coluna, (v) => v <= valor),
        eq: (coluna: string, valor: unknown) => {
          // Só as sessões são filtradas: é delas que a escolha depende.
          if (tabela === "channel_sessions" && coluna !== "organization_id") filtros.push((l) => l[coluna] === valor);
          return q;
        },
        in: (coluna: string, valores: unknown[]) => {
          if (tabela === "channel_sessions") filtros.push((l) => valores.includes(l[coluna]));
          return q;
        },
        maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
        insert: async (linha: Linha) => {
          if (avisos.length > 0) return { error: { code: "23505", message: "duplicado" } };
          avisos.push(linha);
          return { error: null };
        },
        then: (ok: (v: unknown) => unknown) => ok({ data: linhas(), error: null }),
      });
      return q;
    },
  };
}

async function rodada() {
  const { GET } = await import("@/app/api/v1/cron/task-reminder/route");
  const resposta = await GET(new NextRequest("http://localhost/api/v1/cron/task-reminder"));
  return ((await resposta.json()) as { data: { pulados: Record<string, number> } }).data;
}

beforeEach(() => {
  vi.clearAllMocks();
  avisos = [];
  conversas = [];
  sessoes = [{ id: "qr", provider: "waha", status: "WORKING" }];
});

describe("lembrete de tarefa por WhatsApp", () => {
  it("duas rodadas mandam uma vez só", async () => {
    await rodada();
    await rodada();
    expect(envio.send).toHaveBeenCalledTimes(1);
  });

  it("entre a API oficial (mais antiga) e o número por QR, sai pelo que aceita texto livre", async () => {
    sessoes = [{ id: "oficial", provider: "meta_cloud", status: "WORKING" }, ...sessoes];
    await rodada();
    expect(envio.abrir).toHaveBeenCalledWith(expect.anything(), "org-1", "contato-1", "qr");
  });

  it("empresa só com UAZAPI envia; com um canal social mais antigo, sai pela UAZAPI", async () => {
    sessoes = [
      { id: "ig", provider: "zernio_social", status: "WORKING" },
      { id: "uaz", provider: "uazapi", status: "WORKING" },
    ];
    const r = await rodada();
    expect(r.pulados).toEqual({});
    expect(envio.abrir).toHaveBeenCalledWith(expect.anything(), "org-1", "contato-1", "uaz");
  });

  it("empresa só com canal social: não envia e diz o motivo", async () => {
    sessoes = [{ id: "ig", provider: "meta_social", status: "WORKING" }];
    const r = await rodada();
    expect(envio.send).not.toHaveBeenCalled();
    expect(r.pulados.whatsapp_canal_social).toBe(1);
  });

  it("API oficial fora da janela de 24h: não envia e diz o motivo", async () => {
    sessoes = [{ id: "oficial", provider: "meta_cloud", status: "WORKING" }];
    conversas = [{ last_inbound_at: new Date(Date.now() - 48 * 3_600_000).toISOString() }];
    const r = await rodada();
    expect(envio.send).not.toHaveBeenCalled();
    expect(r.pulados.whatsapp_fora_da_janela).toBe(1);
  });
});
