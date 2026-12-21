import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const convergir = vi.fn(async () => true);
vi.mock("@/lib/waha/client", () => ({ getWahaClient: () => ({ convergirConfigDaSessao: convergir }) }));
vi.mock("@/lib/channels/webhook-da-sessao-waha", () => ({ webhookDaSessaoWaha: async () => null }));

import { salvarAcervoDoCanal } from "./acervo-do-historico";
import { salvarProxyDoCanal } from "./proxy-configurado";
import { alterarMetadataDaConexao } from "./metadata-da-conexao";
import { gravarWebhookDaConexao } from "./uazapi/conexao";

/**
 * Os escritores de `channel_sessions.metadata` não podem apagar a restrição da IA
 * (`ai_gate`, `ai_test_phone_numbers`), que mora na mesma coluna: nem quando a
 * leitura falha, nem quando outra pessoa grava a linha no meio.
 */
const ORG = "org-1";
const ID = "canal-1";
const RESTRICAO = { ai_gate: "allowlist", ai_test_phone_numbers: ["+5511999990000"] };

let linha: Record<string, unknown>;
let escritas: number;
let leituraFalha: boolean;
let antesDeGravar: (() => void) | null;

const db = {
  from: (tabela: string) => {
    const filtros: Array<[string, unknown]> = [];
    let patch: Record<string, unknown> | null = null;
    const b = {
      select: () => b,
      update: (p: Record<string, unknown>) => ((patch = p), b),
      eq: (c: string, v: unknown) => (filtros.push([c, v]), b),
      is: (c: string, v: unknown) => (filtros.push([c, v]), b),
      maybeSingle: async () => {
        if (tabela !== "channel_sessions") return { data: { settings: {} }, error: null };
        if (patch) antesDeGravar?.();
        else if (leituraFalha) return { data: null, error: { message: "timeout" } };
        if (!filtros.every(([c, v]) => linha[c] === v)) return { data: null, error: null };
        if (patch) {
          escritas++;
          Object.assign(linha, patch, { updated_at: `gravacao-${escritas}` });
        }
        return { data: { ...linha }, error: null };
      },
      // Gravação sem `.maybeSingle()` também grava, como no cliente de verdade.
      then: (ok: (r: unknown) => unknown, erro: (e: unknown) => unknown): Promise<unknown> =>
        b.maybeSingle().then(ok, erro),
    };
    return b;
  },
} as unknown as SupabaseClient;

const ESCRITORES: Array<[string, () => Promise<unknown>, string]> = [
  ["id do webhook", () => gravarWebhookDaConexao(db, ORG, ID, "wh-1"), "uazapi_webhook_id"],
  ["guardar histórico", () => salvarAcervoDoCanal(db, ORG, ID, true), "guardar_historico"],
  [
    "estado do pareamento por QR (outras colunas no mesmo update)",
    () =>
      alterarMetadataDaConexao(
        db,
        { id: ID, organization_id: ORG },
        (atual) => ({ ...atual, tentativa_em: "agora" }),
        { gravarJunto: { status: "WORKING" } },
      ),
    "tentativa_em",
  ],
  ["proxy", () => salvarProxyDoCanal(db, ORG, ID, null, false), "proxy_removido"],
];

beforeEach(() => {
  escritas = 0;
  leituraFalha = false;
  antesDeGravar = null;
  linha = {
    id: ID,
    organization_id: ORG,
    archived_at: null,
    status: "STOPPED",
    waha_session_name: "s-1",
    updated_at: "inicio",
    metadata: { ...RESTRICAO, proxy: { scheme: "http", servidor: "1.1.1.1:3128", usuario: null } },
  };
});

describe.each(ESCRITORES)("%s", (_nome, gravar, chave) => {
  it("grava a própria chave e mantém a restrição da IA", async () => {
    await gravar();
    expect(linha.metadata).toMatchObject(RESTRICAO);
    expect(linha.metadata).toHaveProperty(chave);
  });

  it("leitura que falha: não grava", async () => {
    const antes = structuredClone(linha);
    leituraFalha = true;
    await gravar();
    expect(linha).toEqual(antes);
  });

  it("restrição trocada entre a leitura e a gravação: relê e mantém a nova", async () => {
    antesDeGravar = () => {
      antesDeGravar = null;
      linha.metadata = { ...(linha.metadata as object), ai_test_phone_numbers: ["+5511888880000"] };
      linha.updated_at = "outra-pessoa";
    };
    await gravar();
    expect(linha.metadata).toMatchObject({ ai_gate: "allowlist", ai_test_phone_numbers: ["+5511888880000"] });
    expect(linha.metadata).toHaveProperty(chave);
  });
});

it("`gravarJunto` grava as outras colunas com o metadata, e nunca o substitui", async () => {
  await alterarMetadataDaConexao(
    db,
    { id: ID, organization_id: ORG },
    (atual) => ({ ...atual, novo: 1 }),
    { gravarJunto: { status: "WORKING", metadata: {} } },
  );
  expect(linha.status).toBe("WORKING");
  expect(linha.metadata).toMatchObject({ ...RESTRICAO, novo: 1 });
});
