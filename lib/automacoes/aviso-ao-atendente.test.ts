/**
 * "Avisar atendente no WhatsApp" fora do envio: publicação (pura e contra o
 * banco), referências, exportar/importar e "Substituir em todos os blocos".
 */
import { describe, expect, it } from "vitest";

import { capabilitiesOf, CHANNEL_PROVIDER_META, PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { publicarFluxo, type DepsDeFollowup } from "@/lib/followup/administracao";
import { flowGraphSchema, type FlowGraph } from "@/lib/followup/graph-schema";
import { validateFlowForPublish } from "@/lib/followup/validate-publish";
import { traduzir } from "@/lib/i18n/dicionario";

import { MENSAGENS_DO_AVISO, type AcaoDeAvisoNoWhatsapp, type ConexaoDoAviso } from "./aviso-ao-atendente";
import { exportarAutomacao, lerArquivoDeAutomacao, montarGrafoImportado, type CatalogoDaConta } from "./portabilidade";
import { referenciasDoGrafo } from "./referencias";
import { blocosDaConexao, substituirConexao, type NoDoCanvas } from "./substituir-conexao";

const OFICIAL = "aaaaaaaa-0000-4000-8000-0000000000aa";
const POR_QR = "bbbbbbbb-0000-4000-8000-0000000000bb";
const RITA = "30000000-0000-4000-8000-000000000001";
const AUTOMACAO = "dddddddd-0000-4000-8000-000000000001";

/** O canal que aceita texto a qualquer hora, pela capacidade e não pelo nome. */
const PROVIDER_DE_TEXTO = PROVIDERS_DE_MENSAGEM.find((p) => capabilitiesOf(p).freeformOutsideWindow)!;

const MODELO: AcaoDeAvisoNoWhatsapp["content"] = {
  m: "template",
  name: "lead_name_phone",
  language: "pt_BR",
  values: { "1": "{{contact.name}}", "2": "{{contact.phone_number}}" },
};
const acao = (over: Partial<AcaoDeAvisoNoWhatsapp> = {}): AcaoDeAvisoNoWhatsapp => ({
  type: "notify_whatsapp",
  to: [RITA],
  channel_session_id: OFICIAL,
  content: MODELO,
  ...over,
});

function grafo(a: AcaoDeAvisoNoWhatsapp = acao()): FlowGraph {
  const position = { x: 0, y: 0 };
  return flowGraphSchema.parse({
    nodes: [
      {
        id: "t",
        type: "trigger",
        label: "Início",
        position,
        config: { triggers: [{ kind: "manual" }], reentry: { policy: "skip_if_running", cooldown_minutes: 0 } },
      },
      {
        id: "a",
        type: "crm_action",
        label: "Aviso",
        position,
        config: { on_error: "route", actions: [{ type: "win_deal" }, a] },
      },
      { id: "f", type: "end", label: "Fim", position, config: { outcome: "converted" } },
    ],
    edges: [
      { id: "e1", source: "t", target: "a", condition: { type: "always" } },
      { id: "e2", source: "a", target: "f", condition: { type: "always" } },
      { id: "e3", source: "a", target: "f", condition: { type: "branch", branch_id: "erro" } },
    ],
  });
}

const CONEXOES = new Map<string, ConexaoDoAviso>([
  [
    OFICIAL,
    {
      aceitaTexto: false,
      modelos: [{ name: "lead_name_phone", language: "pt_BR", variaveis: [{ chave: "1" }, { chave: "2" }] }],
    },
  ],
  [POR_QR, { aceitaTexto: true, modelos: [] }],
]);

describe("publicação", () => {
  const erros = (a: AcaoDeAvisoNoWhatsapp, conexoes: ReadonlyMap<string, ConexaoDoAviso> = CONEXOES) => {
    const r = validateFlowForPublish(grafo(a), {
      surface: "automacao",
      automacao: { pointerId: AUTOMACAO, conexoesDeAviso: conexoes },
    });
    return r.ok ? [] : r.errors.map((e) => [e.node_id, e.code, e.message]);
  };
  const com = (code: keyof typeof MENSAGENS_DO_AVISO) => [["a", code, MENSAGENS_DO_AVISO[code]]];

  it("modelo aprovado com as variáveis preenchidas passa; texto em conexão que aceita passa", () => {
    expect(erros(acao())).toEqual([]);
    expect(erros(acao({ channel_session_id: POR_QR, content: { m: "text", body: "oi" } }))).toEqual([]);
  });

  it("recusa conexão de fora, modelo de outra conexão, idioma errado, variável vazia, texto em oficial e texto em branco", () => {
    expect(erros(acao(), new Map())).toEqual(com("conexao_inexistente"));
    expect(erros(acao({ channel_session_id: POR_QR }))).toEqual(com("modelo_inexistente"));
    expect(erros(acao({ content: { ...MODELO, language: "en" } }))).toEqual(com("modelo_inexistente"));
    expect(erros(acao({ content: { ...MODELO, values: { "1": "x" } } }))).toEqual(com("aviso_variavel_vazia"));
    expect(erros(acao({ content: { ...MODELO, values: { "1": "x", "2": "  " } } }))).toEqual(com("aviso_variavel_vazia"));
    expect(erros(acao({ content: { m: "text", body: "oi" } }))).toEqual(com("aviso_exige_modelo"));
    expect(erros(acao({ channel_session_id: POR_QR, content: { m: "text", body: " " } }))).toEqual(com("aviso_texto_vazio"));
  });

  it("toda recusa está traduzida", () => {
    for (const frase of Object.values(MENSAGENS_DO_AVISO)) {
      for (const idioma of ["es", "en"] as const) expect(traduzir(frase, idioma)).not.toBe(frase);
    }
  });
});

describe("publicar contra o banco da organização", () => {
  type Linha = Record<string, unknown>;
  const MODELO_APROVADO: Linha = {
    id: "m1",
    organization_id: "o1",
    channel_session_id: OFICIAL,
    name: "lead_name_phone",
    language: "pt_BR",
    status: "APPROVED",
    parameter_format: "POSITIONAL",
    components: [{ type: "BODY", text: "Lead {{1}}, telefone {{2}}." }],
  };
  function deps(a: AcaoDeAvisoNoWhatsapp, over: Record<string, Linha[]> = {}): DepsDeFollowup {
    const tabelas: Record<string, Linha[]> = {
      followup_flow_pointers: [
        {
          id: AUTOMACAO,
          organization_id: "o1",
          surface: "automacao",
          trigger_config: { kind: "manual" },
          draft_graph: grafo(a),
        },
      ],
      user_organizations: [{ user_id: RITA, organization_id: "o1", revoked_at: null }],
      channel_sessions: [
        { id: OFICIAL, organization_id: "o1", provider: CHANNEL_PROVIDER_META, archived_at: null },
        { id: POR_QR, organization_id: "o1", provider: PROVIDER_DE_TEXTO, archived_at: null },
      ],
      meta_templates: [MODELO_APROVADO],
      ...over,
    };
    const cliente = {
      from(tabela: string) {
        const filtros: Array<(l: Linha) => boolean> = [];
        const linhas = () => (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
        const b: Record<string, unknown> = {};
        Object.assign(b, {
          select: () => b,
          order: () => b,
          eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), b),
          is: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), b),
          in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), b),
          maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
          then: (r: (v: unknown) => unknown) => r({ data: linhas(), error: null }),
        });
        return b;
      },
      // Passou por toda a validação: é aqui que a publicação grava.
      rpc: async () => ({ data: null, error: { message: "chegou_a_gravar" } }),
    } as unknown as DepsDeFollowup["supabase"];
    return {
      supabase: cliente,
      admin: cliente,
      organizationId: "o1",
      actor: { type: "user", id: "u1" },
      responsavel: "u1",
      requestId: "r1",
    } as unknown as DepsDeFollowup;
  }
  const codigos = async (d: DepsDeFollowup): Promise<string[]> => {
    const e = (await publicarFluxo(d, AUTOMACAO).then(
      () => ({ status: 200 }),
      (err: unknown) => err,
    )) as { status: number; details?: { errors?: Array<{ code: string }> } };
    return e.status === 422 ? (e.details?.errors?.map((x) => x.code) ?? ["422"]) : [];
  };

  it("rascunho malformado é recusado com 422 e o bloco apontado, em vez de lançar", async () => {
    const semLista = (tipo: string, over: Linha) => {
      const g = grafo(acao()) as unknown as { nodes: Linha[] };
      const no = g.nodes.find((n) => n.id === "a")!;
      Object.assign(no, { type: tipo, config: over });
      return g;
    };
    const ponteiro = (draft_graph: unknown, surface: string): Record<string, Linha[]> => ({
      followup_flow_pointers: [
        { id: AUTOMACAO, organization_id: "o1", surface, trigger_config: { kind: "manual" }, draft_graph },
      ],
    });
    for (const surface of ["automacao", "followup"]) {
      for (const g of [semLista("crm_action", { on_error: "route" }), semLista("condition", {})]) {
        await expect(publicarFluxo(deps(acao(), ponteiro(g, surface)), AUTOMACAO)).rejects.toMatchObject({
          status: 422,
          code: "validation_failed",
          details: { errors: [{ node_id: "a", code: "configuracao_invalida" }] },
        });
      }
    }
  });

  it("conexão e modelo desta organização passam da validação", async () => {
    expect(await codigos(deps(acao()))).toEqual([]);
  });

  it("conexão arquivada ou de outra organização, modelo pausado e pessoa de fora são recusados", async () => {
    const sessao = (over: Linha) => ({
      channel_sessions: [
        { id: OFICIAL, organization_id: "o1", provider: CHANNEL_PROVIDER_META, archived_at: null, ...over },
      ],
    });
    expect(await codigos(deps(acao(), sessao({ archived_at: "2026-01-01" })))).toEqual(["conexao_inexistente"]);
    expect(await codigos(deps(acao(), sessao({ organization_id: "o2" })))).toEqual(["conexao_inexistente"]);
    expect(
      await codigos(deps(acao(), { meta_templates: [{ ...MODELO_APROVADO, status: "PAUSED" }] })),
    ).toEqual(["modelo_inexistente"]);
    expect(await codigos(deps(acao(), { user_organizations: [] }))).toEqual(["422"]);
  });
});

describe("referências, exportar e substituir conexão", () => {
  it("a conexão e as pessoas do aviso são conferidas na publicação", () => {
    expect(referenciasDoGrafo(grafo())).toMatchObject({ pessoas: [RITA], conexoesDeAviso: [OFICIAL] });
    expect(referenciasDoGrafo(grafo(acao({ to: "owner" }))).pessoas).toEqual([]);
  });

  it("exporta pelo nome, sem uuid, e importa com a conexão e a pessoa da outra conta", () => {
    const ORIGEM: CatalogoDaConta = [
      { id: OFICIAL, tipo: "canal", nome: "Oficial", ativo: true },
      { id: RITA, tipo: "pessoa", nome: "Rita", ativo: true },
    ];
    const OUTRA_PESSOA = "30000000-0000-4000-8000-000000000009";
    const DESTINO: CatalogoDaConta = [
      { id: POR_QR, tipo: "canal", nome: "Oficial", ativo: true },
      { id: OUTRA_PESSOA, tipo: "pessoa", nome: "Rita", ativo: true },
    ];
    const arquivo = exportarAutomacao(
      { id: AUTOMACAO, nome: "Aviso", grafo: grafo() },
      ORIGEM,
      new Date("2026-12-19T12:00:00Z"),
    );
    const cru = JSON.stringify(arquivo);
    expect(cru).not.toContain(OFICIAL);
    expect(cru).not.toContain(RITA);
    const leitura = lerArquivoDeAutomacao(JSON.parse(cru));
    if (!leitura.ok) throw new Error(leitura.problemas.join("; "));
    const escolhas = Object.fromEntries(
      arquivo.referencias.map((r) => [r.id, r.tipo === "canal" ? POR_QR : OUTRA_PESSOA]),
    );
    const m = montarGrafoImportado(leitura.arquivo, leitura.usadas, escolhas, DESTINO, AUTOMACAO);
    if (!m.ok) throw new Error("deveria montar");
    const no = m.grafo.nodes.find((n) => n.id === "a")!;
    expect((no.config as { actions: unknown[] }).actions[1]).toMatchObject({
      channel_session_id: POR_QR,
      to: [OUTRA_PESSOA],
      content: MODELO,
    });
  });

  it("substituir troca a conexão do aviso, sem tocar nas outras ações nem no rascunho de antes", () => {
    const antes = grafo().nodes.map((n) => ({ type: n.type, data: { config: n.config } })) as NoDoCanvas[];
    const acoes = (l: NoDoCanvas[]) => (l[1]!.data.config as { actions: Array<Record<string, unknown>> }).actions;
    expect(blocosDaConexao(antes, OFICIAL)).toBe(1);
    expect(blocosDaConexao(antes, null)).toBe(0);
    const depois = substituirConexao(antes, OFICIAL, POR_QR);
    expect(acoes(depois)[1]).toEqual({ ...acao(), channel_session_id: POR_QR });
    expect(acoes(depois)[0]).toEqual({ type: "win_deal" });
    expect(acoes(antes)[1]!.channel_session_id).toBe(OFICIAL);
    // A conexão do aviso é obrigatória: sem nova, o bloco fica como está.
    expect(substituirConexao(antes, OFICIAL, null)[1]).toBe(antes[1]);
    expect(substituirConexao(antes, POR_QR, OFICIAL)[1]).toBe(antes[1]);
  });
});
