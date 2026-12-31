/**
 * Coluna de `ai_agent_versions` que ninguém decidiu se entra na caixa de publicar
 * REPROVA aqui. As colunas saem do `baseline.sql` (o que o banco do cliente tem),
 * e cada campo comparado é trocado de verdade: tem de aparecer na diferença e
 * mudar a impressão que o servidor confere.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CAMPOS_DA_VERSAO,
  COLUNAS_DA_VERSAO,
  COLUNAS_DO_CONTEUDO,
  FORA_DA_COMPARACAO,
  type CampoDaVersao,
} from "./campos-da-versao";
import { mudancasEntre, rotuloDoAjuste } from "./comparar-versoes";
import { impressaoDaVersao } from "./impressao-da-versao";

function colunasDoBanco(): string[] {
  const sql = readFileSync(join(process.cwd(), "supabase/baseline.sql"), "utf8").replace(/--.*$/gm, "");
  const criacao = /CREATE TABLE IF NOT EXISTS "public"\."ai_agent_versions" \(([\s\S]*?)\n\);/.exec(sql);
  const colunas = [...criacao![1]!.matchAll(/^\s+"(\w+)" /gm)].map((m) => m[1]!);
  for (const [bloco] of sql.matchAll(
    /alter table (?:only )?(?:"?public"?\.)?"?ai_agent_versions"?\s[^;]*;/gi,
  )) {
    for (const m of bloco.matchAll(/add column (?:if not exists )?"?(\w+)"?/gi)) colunas.push(m[1]!);
  }
  return [...new Set(colunas)];
}

/** Dois valores diferentes por campo. O tipo obriga a trazer todo campo novo. */
const VALORES: Record<CampoDaVersao, [unknown, unknown]> = {
  system_prompt: ["Atenda bem.", "Atenda muito bem."],
  provider: ["openrouter", "openai"],
  model: ["a", "b"],
  credential_id: [null, "cred"],
  channel_session_id: ["c1", "c2"],
  tool_ids: [["x"], ["y"]],
  knowledge_source_ids: [[], ["m"]],
  pipeline_ids: [["f"], []],
  trigger_config: [{ concurrency: "one_per_conversation" }, { concurrency: "one_per_contact" }],
  followup: [{ enabled: false }, { enabled: true }],
  handoff_tool_enabled: [true, false],
  handoff_legal_enabled: [true, false],
  handoff_keywords: [[], ["procon"]],
  cases_enabled: [false, true],
  proposal_ai_draft_enabled: [true, false],
  split_messages: [false, true],
  split_max_chars: [600, 300],
  voz_enabled: [false, true],
  voz_quando: ["espelhar", "sempre"],
  multimodal_input: [true, false],
  document_reading_enabled: [true, false],
  video_frames_enabled: [false, true],
  operator_enabled: [false, true],
  operator_model: [null, "m"],
  operator_tool_ids: [[], ["x"]],
  inbound_debounce_ms: [null, 5000],
  reply_min_interval_ms: [null, 2000],
  max_steps: [10, 12],
  token_budget: [50000, 60000],
  cost_budget_cents: [50, 80],
  history_message_window: [20, 30],
  history_token_window: [8000, 9000],
};

describe("toda coluna da versão tem decisão", () => {
  it("o leitor do baseline enxerga as colunas antigas e as do apêndice (controle)", () => {
    expect(colunasDoBanco()).toEqual(
      expect.arrayContaining(["system_prompt", "multimodal_input", "inbound_debounce_ms", "voz_quando"]),
    );
  });

  it("coluna nova no banco reprova até entrar na comparação ou na lista de fora", () => {
    const decididas = [...CAMPOS_DA_VERSAO, ...Object.keys(FORA_DA_COMPARACAO)];
    expect(
      colunasDoBanco().sort(),
      "decida em lib/ai/agents/campos-da-versao.ts: a coluna muda o que o agente faz?",
    ).toEqual(decididas.sort());
  });

  it("o select da linha inteira pede exatamente as colunas do banco", () => {
    expect(COLUNAS_DA_VERSAO.split(", ").sort()).toEqual(colunasDoBanco().sort());
  });

  it("o select da conferência traz todos os campos comparados", () => {
    expect(COLUNAS_DO_CONTEUDO.split(", ").sort()).toEqual(Object.keys(VALORES).sort());
  });
});

describe("cada campo trocado aparece na diferença e muda a impressão", () => {
  const base = Object.fromEntries(Object.entries(VALORES).map(([c, [a]]) => [c, a]));

  it.each(CAMPOS_DA_VERSAO)("%s", (campo) => {
    const nova = { ...base, [campo]: VALORES[campo][1] };
    const mudancas = mudancasEntre(base, nova);
    expect(mudancas).toHaveLength(1);
    expect(mudancas[0]!.ajuste.split(".")[0]).toBe(
      campo === "trigger_config" ? "gatilho" : campo,
    );
    expect(rotuloDoAjuste(mudancas[0]!.ajuste)).toBeTruthy();
    expect(impressaoDaVersao(nova)).not.toBe(impressaoDaVersao(base));
  });

  it("a impressão ignora a ordem das chaves do jsonb e as colunas de fora", () => {
    const a = { ...base, trigger_config: { events: ["message"], concurrency: "x" }, status: "draft" };
    const b = { ...base, trigger_config: { concurrency: "x", events: ["message"] }, status: "published" };
    expect(impressaoDaVersao(a)).toBe(impressaoDaVersao(b));
  });
});
