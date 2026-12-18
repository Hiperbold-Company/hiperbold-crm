/**
 * O dry-run prepara o MATERIAL DA EMPRESA como o envio real, e não envia nada.
 *
 * O `send_message` da prévia chama a MESMA `prepararMaterialDaEmpresa` do caminho
 * de produção (injetada pelo turno, último slot de `applyPreviewPolicy`), com a
 * cópia única do material na pasta `materiais` da organização (nunca numa conversa). O executor original do envio
 * — o que falaria com o canal — NUNCA roda aqui: nenhuma mensagem sai.
 *
 * Material que não prepara (fora da lista, cópia falhou, sem preparador) é
 * IMPEDIMENTO, nunca candidato: o teste não aprova texto com o arquivo pendente.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels";
import { tool } from "@/lib/agent-engine/edge/llm/run-model-call";
import { type GateContext } from "@/lib/agent-engine/guardrails/before-send";
import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
import { SPINNING_DEFAULTS } from "@/lib/agent-engine/spinning/defaults";
import { PASTA_DE_TESTE_DE_MIDIA } from "@/lib/agent-engine/agent/fotos-do-produto";
import { prepararMaterialDaEmpresa } from "@/lib/agent-engine/agent/materiais-da-empresa";
import {
  applyPreviewPolicy,
  newPreviewResult,
  scenarioContext,
  type TurnPreview,
} from "@/lib/agent-engine/agent/preview";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const AGENTE = "dddddddd-0000-4000-8000-000000000001";
const MATERIAL = "eeeeeeee-0000-4000-8000-000000000001";
const CAMINHO = `${ORG}/11111111-2222-4333-8444-555555555555.pdf`;

const gate = (): GateContext => ({
  now: new Date("2026-09-07T15:00:00Z"),
  body: "Segue o catálogo",
  optedOut: false,
  provider: DEFAULT_CHANNEL_PROVIDER,
  messagingWindow: { lastInboundAt: new Date("2026-09-07T14:00:00Z") },
  pacing: {
    knobs: PACING_DEFAULTS,
    state: { lastSentAt: null, sentToday: 0, numberActivatedAt: null },
    crmDailyLimit: null,
  },
  spinning: { knobs: SPINNING_DEFAULTS, window: [] },
  promise: { table: null },
  semanticPromise: null,
  disclosure: { template: null, isFirstOutbound: false, mode: "inject" },
  lgpd: null,
  casesEnabled: false,
  hasOpenCase: false,
  openedCaseThisTurn: false,
});

const preview = () =>
  ({
    kind: "sandbox",
    organizationId: ORG,
    runId: "preview-run",
    contactId: null,
    channelId: null,
    agent: {},
    context: scenarioContext([]),
    result: newPreviewResult(),
  }) as TurnPreview;

/**
 * Banco falso com as consultas do preparo. A do material devolve a linha só
 * quando o id pedido é o do material ligado — o filtro de organização e lista é
 * medido contra o Postgres em `tests/invariants/crm-materiais-rls.test.ts`.
 */
function banco() {
  const query = vi.fn(async (sql: string, valores: unknown[]) => {
    if (sql.includes("from messages")) return { rows: [{ nas_ultimas_24h: 0, ultimo: null }] };
    if (sql.includes("from crm_materiais m") && valores[0] === MATERIAL)
      return {
        rows: [
          {
            id: MATERIAL,
            nome: "Catálogo 2026",
            legenda: "",
            mime: "application/pdf",
            storage_path: CAMINHO,
            tamanho: 1000,
            ativo: true,
          },
        ],
      };
    return { rows: [] };
  });
  return { db: { query } as never, query };
}

function cenario(opts: { copiar?: () => Promise<boolean>; semPreparador?: boolean } = {}) {
  const { db, query } = banco();
  const p = preview();
  // O executor original do envio real: NUNCA pode rodar dentro do preview.
  const original = tool({
    inputSchema: z.object({ body: z.string(), material_id: z.string().optional() }),
    execute: vi.fn(async () => ({ ok: true })),
  });
  const copiar = vi.fn(opts.copiar ?? (async () => true));
  const preparar = opts.semPreparador
    ? undefined
    : (materialId: string) =>
        prepararMaterialDaEmpresa(db, copiar, {
          tenantId: ORG,
          agentId: AGENTE,
          conversationId: PASTA_DE_TESTE_DE_MIDIA,
          materialId,
          clientePediu: true,
        });
  const tools = applyPreviewPolicy(
    { send_message: original },
    p,
    gate(),
    () => [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    preparar,
  );
  const chamar = (args: unknown) =>
    tools.send_message!.execute!(args, { toolCallId: "test", messages: [], context: undefined });
  return { p, chamar, original, copiar, query };
}

describe("dry-run do material da empresa", () => {
  it("material ligado: prepara a cópia do material, registra o anexo e NÃO envia", async () => {
    const { p, chamar, original, copiar, query } = cenario();
    const r = await chamar({ body: "Segue o catálogo", material_id: MATERIAL });

    expect(r).toMatchObject({ ok: true, status: "simulated" });
    expect(original.execute).not.toHaveBeenCalled();
    expect(p.result.candidates).toHaveLength(1);
    expect(p.result.materiais).toEqual([
      {
        materialId: MATERIAL,
        nome: "Catálogo 2026",
        anexo: {
          storagePath: `${ORG}/materiais/${MATERIAL}-11111111-2222-4333-8444-555555555555.pdf`,
          mime: "application/pdf",
          type: "document",
          filename: "Catálogo 2026.pdf",
        },
      },
    ]);
    expect(copiar).toHaveBeenCalledOnce();
    // O histórico da pasta de teste nunca vai ao banco (`messages.conversation_id` é uuid).
    expect(query.mock.calls.some(([sql]) => String(sql).includes("from messages"))).toBe(false);
  });

  it("material fora da lista: impedimento, sem candidato, sem cópia e sem envio", async () => {
    const { p, chamar, original, copiar } = cenario();
    const r = await chamar({ body: "Segue", material_id: "eeeeeeee-0000-4000-8000-0000000000ff" });

    expect(r).toMatchObject({ ok: false, error: { code: "material_nao_encontrado" } });
    expect(original.execute).not.toHaveBeenCalled();
    expect(copiar).not.toHaveBeenCalled();
    expect(p.result.candidates).toHaveLength(0);
    expect(p.result.impediments.map((i) => i.code)).toContain("material_nao_encontrado");
    expect(p.result.materiais[0]?.falha?.code).toBe("material_nao_encontrado");
  });

  it("cópia que falha reprova o teste em vez de aprovar só o texto", async () => {
    const { p, chamar, original } = cenario({ copiar: async () => false });
    const r = await chamar({ body: "Segue", material_id: MATERIAL });

    expect(r).toMatchObject({ ok: false, error: { code: "material_nao_copiado" } });
    expect(original.execute).not.toHaveBeenCalled();
    expect(p.result.candidates).toHaveLength(0);
  });

  it("sem o preparador injetado, o material NÃO passa", async () => {
    const { p, chamar } = cenario({ semPreparador: true });
    const r = await chamar({ body: "Segue", material_id: MATERIAL });

    expect(r).toMatchObject({ ok: false, error: { code: "material_nao_preparado" } });
    expect(p.result.candidates).toHaveLength(0);
  });

  it("material com produto ou com opções é recusado, como no turno real", async () => {
    const { p, chamar, copiar } = cenario();
    const a = await chamar({ body: "x", material_id: MATERIAL, produto_codigo: "IP15" });
    const b = await chamar({ body: "x", material_id: MATERIAL, opcoes: { formato: "botoes", itens: [] } });

    expect(a).toMatchObject({ ok: false, error: { code: "material_e_produto_juntos" } });
    expect(b).toMatchObject({ ok: false, error: { code: "material_e_opcoes_juntos" } });
    expect(copiar).not.toHaveBeenCalled();
    expect(p.result.candidates).toHaveLength(0);
  });
});
