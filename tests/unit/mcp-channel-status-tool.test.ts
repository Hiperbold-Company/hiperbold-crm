/**
 * crm_get_channel_status — leitura do estado da conexão de cada número, para um vigia de fora avisar quando cai.
 *
 * Portado do oficial e adaptado ao fork: a leitura reaproveita `listarConexoesDeMensagem` (a mesma da tela de
 * Conexões e de `crm_list_channel_sessions`) e projeta por LISTA FIXA de campos.
 *
 * Prova: só os campos combinados (sem telefone, nome de sessão do provedor, QR, limite ou metadata cru), apelido
 * que é o próprio telefone volta null, filtro da organização, arquivadas fora, fallback sem a coluna archived_at,
 * só canais de mensagem, erro sem detalhe do banco, e a ferramenta classificada em todos os gates do catálogo.
 */
import { describe, expect, it } from "vitest";

import { allTools } from "@/lib/mcp/tools";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { CHANNEL_STATUS_CAMPOS, crmGetChannelStatus } from "@/lib/mcp/tools/administracao-leituras";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalog";
import { ESCOPO_DO_TURNO } from "@/lib/mcp/escopo-do-turno";
import { FERRAMENTAS_COM_DONO, FERRAMENTAS_SEM_DONO } from "@/lib/mcp/visibilidade-do-token";
import type { McpContext } from "@/lib/mcp/types";

const ORG = "22222222-2222-4222-8222-222222222222";

interface Chamada {
  table: string;
  select: string | null;
  eqs: Array<[string, unknown]>;
  is: Array<[string, unknown]>;
  ins: Array<[string, unknown[]]>;
}

function ctxCom(respostas: Array<{ data: unknown; error: unknown }>, chamadas: Chamada[]): McpContext {
  const from = (table: string) => {
    const q: Chamada = { table, select: null, eqs: [], is: [], ins: [] };
    chamadas.push(q);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: (cols: string) => ((q.select = cols), chain),
      eq: (col: string, v: unknown) => (q.eqs.push([col, v]), chain),
      is: (col: string, v: unknown) => (q.is.push([col, v]), chain),
      in: (col: string, v: unknown[]) => (q.ins.push([col, v]), chain),
      order: () => chain,
      then: (res: (v: unknown) => unknown) => Promise.resolve(respostas.shift()).then(res),
    };
    return chain;
  };
  return {
    organizationId: ORG,
    role: "manager",
    actor: { type: "user", id: "u1", role: "manager", api_token_id: "tok" },
    apiTokenId: "tok",
    requestId: "req",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabase: { from } as any,
  } as McpContext;
}

const CANAL = {
  id: "c1",
  provider: "uazapi",
  display_name: "Atendimento",
  status: "FAILED",
  status_reason: "logout",
  last_status_change_at: "2026-11-29T13:00:00Z",
  last_health_check_at: "2026-11-29T13:05:00Z",
  phone_number: "+5511999990000",
  waha_session_name: "sessao-secreta",
  daily_message_limit: 500,
  is_warmup_complete: true,
  created_at: "2026-01-01T00:00:00Z",
  metadata: { disabled: false, ai_test_phone_numbers: ["+5511988887777"] },
  meta_social_platform: null,
};

describe("crm_get_channel_status", () => {
  it("devolve status, motivo e datas de cada número da org, sem telefone, sessão nem metadata cru", async () => {
    const chamadas: Chamada[] = [];
    const out = await crmGetChannelStatus.handler({}, ctxCom([{ data: [CANAL], error: null }], chamadas));

    expect(out).toEqual({
      canais: [
        {
          id: "c1",
          display_name: "Atendimento",
          plataforma: "whatsapp",
          status: "FAILED",
          status_reason: "logout",
          pausado: false,
          last_status_change_at: "2026-11-29T13:00:00Z",
          last_health_check_at: "2026-11-29T13:05:00Z",
        },
      ],
    });
    // As chaves exatas: coluna nova na listagem não vaza por aqui.
    const [canal] = (out as { canais: Record<string, unknown>[] }).canais;
    expect(Object.keys(canal ?? {}).sort()).toEqual([...CHANNEL_STATUS_CAMPOS].sort());
    expect(JSON.stringify(out)).not.toMatch(/5511|sessao-secreta|ai_test|500/);
    expect(chamadas[0]).toMatchObject({ table: "channel_sessions", eqs: [["organization_id", ORG]], is: [["archived_at", null]] });
    expect(CHANNEL_STATUS_CAMPOS.join(",")).not.toMatch(/phone|waha|qr|token|secret|limit|metadata/i);
  });

  it("apelido que é o próprio telefone (o nome padrão da conexão) volta null", async () => {
    const chamadas: Chamada[] = [];
    const out = (await crmGetChannelStatus.handler(
      {},
      ctxCom(
        [
          {
            data: [
              { ...CANAL, id: "c1", display_name: "+55 (11) 99999-0000" },
              { ...CANAL, id: "c2", display_name: "Vendas 2" },
            ],
            error: null,
          },
        ],
        chamadas,
      ),
    )) as { canais: Array<{ id: string; display_name: string | null }> };

    expect(out.canais.map((c) => c.display_name)).toEqual([null, "Vendas 2"]);
    expect(JSON.stringify(out)).not.toMatch(/99999/);
  });

  it("sem a coluna archived_at (migration atrasada), repete sem o filtro e avisa", async () => {
    const chamadas: Chamada[] = [];
    const out = await crmGetChannelStatus.handler(
      {},
      ctxCom(
        [
          { data: null, error: { code: "42703", message: "column archived_at does not exist" } },
          { data: [CANAL], error: null },
        ],
        chamadas,
      ),
    );

    expect(out).toMatchObject({ canais: [{ id: "c1", status: "FAILED" }], schema_outdated: true });
    expect(chamadas[1]?.is).toEqual([]);
    expect(chamadas[1]?.eqs).toEqual([["organization_id", ORG]]);
  });

  it("erro do banco vira erro da ferramenta, sem detalhe do banco", async () => {
    const erro = await crmGetChannelStatus
      .handler({}, ctxCom([{ data: null, error: { code: "XX000", message: "senha do banco" } }], []))
      .catch((e: unknown) => e as Error);
    expect(erro).toBeInstanceOf(Error);
    expect(JSON.stringify({ m: (erro as Error).message, ...(erro as object) })).not.toMatch(/senha do banco/);
    expect((erro as Error).message).toMatch(/estado dos canais/);
  });

  it("lê só os canais de mensagem: a linha de chamada de voz (wacalls) não entra", async () => {
    const chamadas: Chamada[] = [];
    await crmGetChannelStatus.handler({}, ctxCom([{ data: [CANAL], error: null }], chamadas));
    const recorte = chamadas[0]?.ins.find(([col]) => col === "provider");
    expect(recorte, "sem o recorte de provider, a linha de voz entra com status parado").toBeDefined();
    expect(recorte?.[1]).toEqual([...PROVIDERS_DE_MENSAGEM]);
    expect(recorte?.[1]).not.toContain("wacalls");
  });

  it("é leitura, pede mcp:read e o piso da leitura vizinha (manager), e está no catálogo como segura", () => {
    expect(crmGetChannelStatus).toMatchObject({ category: "read", requiresScope: "mcp:read", requiresRole: "manager" });
    expect(allTools.map((t) => t.name)).toContain("crm_get_channel_status");
    expect(TOOL_CATALOG.find((t) => t.name === "crm_get_channel_status")).toMatchObject({ category: "read", risco: "seguro" });
  });

  it("está classificada nos gates do fork: sem dono por atendente e ampla para o turno", () => {
    expect(FERRAMENTAS_SEM_DONO.has("crm_get_channel_status")).toBe(true);
    expect(FERRAMENTAS_COM_DONO.has("crm_get_channel_status")).toBe(false);
    expect(ESCOPO_DO_TURNO["crm_get_channel_status"]).toEqual({ modo: "ampla" });
  });
});

describe("crm_get_channel_status — operada por pessoa", () => {
  it("é apenasHumano, como a vizinha: o piso manager está acima do teto do agente", async () => {
    const { catalogEntry } = await import("@/lib/mcp/tools/catalog");
    expect(catalogEntry("crm_get_channel_status")?.apenasHumano).toBe(true);
    expect(catalogEntry("crm_list_channel_sessions")?.apenasHumano).toBe(true);
  });
});
