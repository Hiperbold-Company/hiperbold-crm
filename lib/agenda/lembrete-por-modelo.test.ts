import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { CHANNEL_PROVIDER_META, DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";

import {
  lerModeloDoLembrete,
  modeloServeAoLembrete,
  modelosQueOLembreteEnvia,
  valoresDoModeloDoLembrete,
  variaveisQueOLembretePreenche,
  type ModeloDoLembrete,
} from "./lembrete-por-modelo";

/**
 * O que o lembrete sabe preencher num modelo aprovado: o corpo, por posição, com
 * primeiro nome, dia e hora, título e endereço. A leitura do contrato é a mesma
 * do pré-voo do envio (`deriveTemplateContract`) — um modelo que este arquivo
 * aceita e o envio recusa seria um lembrete carimbado que nunca chega.
 */
const modelo = (corpo: string, extra: Partial<ModeloDoLembrete> = {}): ModeloDoLembrete => ({
  id: "m1",
  name: "lembrete_da_consulta",
  language: "pt_BR",
  status: "APPROVED",
  channel_session_id: "oficial",
  waba_id: "conta-a",
  parameter_format: "POSITIONAL",
  components: [{ type: "BODY", text: corpo }],
  ...extra,
});

const pecas = {
  primeiro_nome: "Ana",
  quando: "quinta-feira, 30/10 às 15:00",
  titulo: "Consulta de retorno",
  endereco: "",
};

describe("valores do lembrete por modelo", () => {
  it("preenche por posição: o nome e o dia e a hora", () => {
    expect(valoresDoModeloDoLembrete(modelo("Oi {{1}}, sua consulta: {{2}}."), pecas)).toEqual({
      valores: { "1": "Ana", "2": "quinta-feira, 30/10 às 15:00" },
      texto: "Oi Ana, sua consulta: quinta-feira, 30/10 às 15:00.",
    });
  });

  it("modelo sem variável sai como está", () => {
    expect(valoresDoModeloDoLembrete(modelo("Lembrete da sua consulta."), pecas)).toEqual({
      valores: {},
      texto: "Lembrete da sua consulta.",
    });
  });

  it("a mesma variável repetida usa o mesmo valor", () => {
    expect(valoresDoModeloDoLembrete(modelo("{{1}}, {{1}}!"), pecas)?.texto).toBe("Ana, Ana!");
  });

  it("peça vazia que o modelo pede: não serve (a plataforma recusa parâmetro vazio)", () => {
    // {{4}} é o endereço, vazio nesta reserva.
    expect(valoresDoModeloDoLembrete(modelo("{{1}} {{2}} {{3}} {{4}}"), pecas)).toBeNull();
    expect(
      valoresDoModeloDoLembrete(modelo("{{1}} {{2}} {{3}} {{4}}"), { ...pecas, endereco: "Rua A, 10" })?.valores,
    ).toEqual({ "1": "Ana", "2": "quinta-feira, 30/10 às 15:00", "3": "Consulta de retorno", "4": "Rua A, 10" });
  });

  it("quebra de linha e tabulação no título e no endereço viram espaço (a plataforma recusa o parâmetro)", () => {
    expect(
      valoresDoModeloDoLembrete(modelo("{{1}} {{2}} {{3}} {{4}}"), {
        ...pecas,
        titulo: "Consulta\nde\tretorno",
        endereco: "Rua A, 10\r\nSala 3\t\t     fundos",
      })?.valores,
    ).toEqual({
      "1": "Ana",
      "2": "quinta-feira, 30/10 às 15:00",
      "3": "Consulta de retorno",
      "4": "Rua A, 10 Sala 3 fundos",
    });
  });
});

describe("o modelo que o lembrete não tem como preencher", () => {
  it.each<[string, ModeloDoLembrete]>([
    ["buraco na numeração", modelo("Oi {{1}}, {{3}}")],
    ["mais variáveis do que a ordem cobre", modelo("{{1}} {{2}} {{3}} {{4}} {{5}}")],
    ["variável nomeada", modelo("Oi {{nome_do_cliente}}", { parameter_format: "NAMED" })],
    [
      "mídia no cabeçalho",
      modelo("Oi {{1}}", {
        components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Oi {{1}}" }],
      }),
    ],
    [
      "sufixo de link no botão",
      modelo("Oi {{1}}", {
        components: [
          { type: "BODY", text: "Oi {{1}}" },
          { type: "BUTTONS", buttons: [{ type: "URL", text: "Ver", url: "https://exemplo.test/{{1}}" }] },
        ],
      }),
    ],
    ["sem corpo de texto", modelo("", { components: [{ type: "HEADER", format: "TEXT", text: "Lembrete" }] })],
    [
      "variável no cabeçalho de texto",
      modelo("Oi", { components: [{ type: "HEADER", format: "TEXT", text: "Olá {{1}}" }, { type: "BODY", text: "Oi" }] }),
    ],
  ])("%s: não serve", (_caso, m) => {
    expect(variaveisQueOLembretePreenche(m)).toBeNull();
    expect(valoresDoModeloDoLembrete(m, { ...pecas, endereco: "Rua A, 10" })).toBeNull();
    expect(modeloServeAoLembrete(m)).toBe(false);
  });

  it("modelo nomeado SEM variável serve — não há nome de parâmetro a mandar", () => {
    expect(variaveisQueOLembretePreenche(modelo("Lembrete da sua consulta.", { parameter_format: "NAMED" }))).toBe(0);
  });

  it("só o aprovado é oferecido", () => {
    expect(modeloServeAoLembrete(modelo("Oi {{1}}"))).toBe(true);
    expect(modeloServeAoLembrete(modelo("Oi {{1}}", { status: "PENDING" }))).toBe(false);
    expect(modeloServeAoLembrete(modelo("Oi {{1}}", { status: "PAUSED" }))).toBe(false);
  });
});

/**
 * DE QUEM É O MODELO. O sync do número oficial direto grava o modelo pela CONTA
 * (`waba_id`) e deixa `channel_session_id` nulo; o parceiro grava a conexão. Exigir
 * a conexão escondia da tela e do cron todo modelo do número oficial.
 */
describe("o modelo e o número dono dele", () => {
  type Linha = Record<string, unknown>;
  /** Banco mínimo que APLICA os filtros `eq`. */
  function banco(tabelas: Record<string, Linha[]>, tabelaComErro?: string) {
    return {
      from: (tabela: string) => {
        const filtros: Array<[string, unknown]> = [];
        const linhas = () =>
          (tabelas[tabela] ?? []).filter((l) => filtros.every(([k, v]) => l[k] === v));
        const erro = tabela === tabelaComErro ? { message: "falha simulada" } : null;
        const q = {
          select: () => q,
          eq: (k: string, v: unknown) => (filtros.push([k, v]), q),
          order: () => q,
          maybeSingle: async () => ({ data: erro ? null : (linhas()[0] ?? null), error: erro }),
          then: (r: (v: unknown) => unknown) =>
            Promise.resolve({ data: erro ? null : linhas(), error: erro }).then(r),
        };
        return q;
      },
    } as unknown as SupabaseClient;
  }

  const conexao = (id: string, over: Linha = {}): Linha => ({
    id,
    organization_id: "org",
    provider: CHANNEL_PROVIDER_META,
    meta_waba_id: "conta-a",
    archived_at: null,
    ...over,
  });
  const daConta = (over: Linha = {}): Linha => ({
    ...modelo("Oi {{1}}, sua consulta: {{2}}."),
    organization_id: "org",
    channel_session_id: null,
    ...over,
  });
  const parceiro = conexao("parceiro", { provider: DEFAULT_CHANNEL_PROVIDER, meta_waba_id: null });

  const ler = (modelos: Linha[], conexoes: Linha[], canal: string, erro?: string) =>
    lerModeloDoLembrete(banco({ meta_templates: modelos, channel_sessions: conexoes }, erro), "org", "m1", canal);
  const listar = async (modelos: Linha[], conexoes: Linha[]) =>
    (await modelosQueOLembreteEnvia(banco({ meta_templates: modelos, channel_sessions: conexoes }), "org")).map(
      (m) => [m.id, m.canalIds],
    );

  it("oficial gravado pela conta: a tela oferece e o cron lê", async () => {
    expect(await listar([daConta()], [conexao("oficial")])).toEqual([["m1", ["oficial"]]]);
    expect((await ler([daConta()], [conexao("oficial")], "oficial"))?.id).toBe("m1");
  });

  it("conta com dois números: o modelo serve aos dois", async () => {
    const dois = [conexao("oficial"), conexao("oficial-2")];
    expect(await listar([daConta()], dois)).toEqual([["m1", ["oficial", "oficial-2"]]]);
    expect((await ler([daConta()], dois, "oficial-2"))?.id).toBe("m1");
  });

  it.each<[string, Linha, Linha]>([
    ["de outra conta", daConta({ waba_id: "conta-b" }), conexao("oficial")],
    ["de outra organização", daConta({ organization_id: "outra" }), conexao("oficial")],
    ["da mesma conta, com a conexão em outra organização", daConta(), conexao("oficial", { organization_id: "outra" })],
    ["de número sem conta gravada", daConta(), conexao("oficial", { meta_waba_id: null })],
    ["sem conta, em número sem conta (nulo não casa com nulo)", daConta({ waba_id: null }), conexao("oficial", { meta_waba_id: null })],
    ["de conta vazia, em número de conta vazia", daConta({ waba_id: "" }), conexao("oficial", { meta_waba_id: "" })],
    ["de número excluído", daConta(), conexao("oficial", { archived_at: "2026-12-01T00:00:00Z" })],
    ["da conta, num número que não é o oficial direto", daConta(), conexao("oficial", { provider: DEFAULT_CHANNEL_PROVIDER })],
  ])("modelo %s: não é oferecido nem lido", async (_caso, m, c) => {
    expect(await listar([m], [c])).toEqual([]);
    expect(await ler([m], [c], "oficial")).toBeNull();
  });

  it("parceiro segue pela conexão: só o número dono, mesmo com a conta igual", async () => {
    const doParceiro = daConta({ channel_session_id: "parceiro" });
    const conexoes = [conexao("oficial"), parceiro];
    expect(await listar([doParceiro], conexoes)).toEqual([["m1", ["parceiro"]]]);
    expect((await ler([doParceiro], conexoes, "parceiro"))?.id).toBe("m1");
    expect(await ler([doParceiro], conexoes, "oficial")).toBeNull();
  });

  it("falha ao ler a conexão recusa, e na tela sobe como falha", async () => {
    expect(await ler([daConta()], [conexao("oficial")], "oficial", "channel_sessions")).toBeNull();
    await expect(
      modelosQueOLembreteEnvia(
        banco({ meta_templates: [daConta()], channel_sessions: [conexao("oficial")] }, "channel_sessions"),
        "org",
      ),
    ).rejects.toThrow("falha simulada");
  });
});
