/**
 * "Escolher colunas para exportar": `POST /api/v1/contacts/export` com `colunas`.
 *
 * Mesmo arranjo de `contatos-lote-e-exportacao.test.ts`: o banco é o em memória que APLICA os
 * filtros (`helpers/supabase-em-memoria.ts`), e só autenticação, guarda de suporte, rate limit,
 * audit e a decifragem do CPF (cliente de serviço) são trocados. A rota, a régua das colunas, o
 * cálculo dos UTMs e o recorte por papel são os reais.
 */
import type * as PerfilDoPaisModulo from "@/lib/legal/perfil-do-pais";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { preSelecaoDaExportacao } from "@/lib/contacts/colunas-da-exportacao";

import { clienteEmMemoria, criarBanco, type BancoEmMemoria } from "./helpers/supabase-em-memoria";

const auditSpy = vi.fn(async (_e: unknown) => undefined);
vi.mock("@/lib/audit", () => ({ audit: auditSpy, isServiceRoleConfigured: () => false }));

const suporteBarra = vi.fn(async (): Promise<Response | null> => null);
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: () => suporteBarra() }));

const requireRoleMock = vi.fn();
vi.mock("@/lib/auth/require-role", () => ({ requireRole: (...a: unknown[]) => requireRoleMock(...a) }));

const clienteDaSessao = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: () => clienteDaSessao() }));

const limite = vi.fn(async (_bucket: string, _n: number, _s: number) => ({ allowed: true }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: (b: string, n: number, s: number) => limite(b, n, s),
}));

const CPF_DO_1 = "52998224725";
const cpfsDecifrados = vi.fn(async (_org: string, ids: readonly string[]) =>
  new Map(ids.includes(uid(1)) ? [[uid(1), CPF_DO_1] as const] : []),
);
vi.mock("@/lib/contacts/cpf-do-contato", () => ({
  idsPorHashDeCpf: vi.fn(async () => ({ ids: [], error: null })),
  idsComCpf: vi.fn(async () => ({ ids: new Set<string>(), error: null })),
  cpfsDecifradosDosContatos: (org: string, ids: readonly string[]) => cpfsDecifrados(org, ids),
  tiposDoDocumentoDosContatos: vi.fn(async () => new Map<string, string>()),
}));
vi.mock("@/lib/legal/perfil-do-pais", async (importOriginal) => {
  const real = await importOriginal<typeof PerfilDoPaisModulo>();
  return { ...real, perfilDaOrganizacao: vi.fn(async () => real.perfilDoPais(null)) };
});

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER = "99999999-9999-4999-8999-999999999999";
const F_GANHO = "f1111111-1111-4111-8111-111111111111";
const F_FUTURO = "f2222222-2222-4222-8222-222222222222";
const E_GANHO = "e1111111-1111-4111-8111-111111111111";
const E_PROPOSTA = "e2222222-2222-4222-8222-222222222222";
const uid = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Linha = Record<string, unknown>;
const NOMES: Record<number, string> = { 1: "Ana Souza", 2: "Bruno Lima" };
let banco: BancoEmMemoria;

const contato = (n: number, extra: Linha = {}): Linha => ({
  id: uid(n),
  organization_id: ORG_A,
  display_name: NOMES[n] ?? `Pessoa ${n}`,
  email: `a${n}@exemplo.com`,
  phone_number: `+55359999${String(n).padStart(4, "0")}`,
  tags: [],
  source: "manual",
  is_merged_into: null,
  is_anonymized: false,
  kind: "person",
  is_personal: false,
  is_blocked: false,
  birthdate: null,
  created_at: "2026-10-10T12:00:00Z",
  last_activity_at: "2026-10-10T12:00:00Z",
  custom_fields: {},
  ...extra,
});

function popular(): BancoEmMemoria {
  const b = criarBanco({
    contacts: [
      contato(1, {
        birthdate: "1990-05-23",
        custom_fields: { cargo: "Diretora", uf: "MG", salario: "10000", cpf: "111.222.333-44" },
      }),
      contato(2, { is_blocked: true, custom_fields: { cargo: "Analista" } }),
      contato(100, { organization_id: ORG_B, display_name: "Carla Outra" }),
    ],
    crm_leads: [
      // Contato 1: dois negócios com UTM — o mais recente vale, chave a chave.
      {
        id: "l1",
        organization_id: ORG_A,
        contact_id: uid(1),
        pipeline_id: F_GANHO,
        stage_id: E_GANHO,
        created_at: "2026-01-01T10:00:00Z",
        custom_fields: { utm_source: "facebook", utm_medium: "cpc" },
      },
      {
        id: "l2",
        organization_id: ORG_A,
        contact_id: uid(1),
        pipeline_id: F_FUTURO,
        stage_id: E_PROPOSTA,
        created_at: "2026-03-01T10:00:00Z",
        custom_fields: { utm_source: "google", utm_campaign: "black-friday" },
      },
      // Negócio de OUTRA organização apontando para o contato 1: o UTM dele não pode vazar.
      {
        id: "l3",
        organization_id: ORG_B,
        contact_id: uid(1),
        pipeline_id: F_GANHO,
        stage_id: E_GANHO,
        created_at: "2026-09-01T10:00:00Z",
        custom_fields: { utm_source: "vazou", utm_term: "vazou" },
      },
      { id: "l4", organization_id: ORG_A, contact_id: uid(2), pipeline_id: F_GANHO, stage_id: E_GANHO, custom_fields: {} },
    ],
    crm_pipelines: [
      {
        id: F_GANHO,
        organization_id: ORG_A,
        name: "Vendas",
        // `utm_campaign` marcado NÃO PÚBLICO só no funil: o UTM segue o mesmo recorte do campo.
        settings: {
          fields: [
            { key: "cargo", label: "Cargo / Posição" },
            { key: "utm_campaign", label: "Campanha", publico: false },
          ],
        },
      },
      { id: F_FUTURO, organization_id: ORG_A, name: "FUTURO 2027", settings: {} },
    ],
    crm_stages: [
      { id: E_GANHO, organization_id: ORG_A, name: "GANHO" },
      { id: E_PROPOSTA, organization_id: ORG_A, name: "Proposta" },
    ],
    custom_field_definitions: [
      { id: "d1", organization_id: ORG_A, entidade: "contato", key: "uf", label: "UF", publico: true },
      { id: "d2", organization_id: ORG_A, entidade: "contato", key: "salario", label: "Salário", publico: false },
      { id: "d3", organization_id: ORG_B, entidade: "contato", key: "uf", label: "Estado (outra org)", publico: true },
    ],
  });
  for (const c of b.tabelas.contacts!) {
    c.leads = (b.tabelas.crm_leads ?? [])
      .filter((l) => l.contact_id === c.id && l.organization_id === c.organization_id)
      .map((l) => ({ pipeline_id: l.pipeline_id, stage_id: l.stage_id }));
  }
  return b;
}

type Papel = "admin" | "manager" | "agent";

function sessao(papel: Papel, permissoes?: Record<string, string[]>): void {
  requireRoleMock.mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR" },
    org: { orgId: ORG_A, timezone: "America/Sao_Paulo", role: papel, permissoes },
  });
  clienteDaSessao.mockResolvedValue(clienteEmMemoria(banco));
}

async function exportar(corpo: unknown): Promise<Response> {
  const { POST } = await import("@/app/api/v1/contacts/export/route");
  return POST(
    new NextRequest("http://localhost/api/v1/contacts/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo),
    }),
  );
}

/** Cabeçalho e linhas (por e-mail) do CSV — nenhum valor do fixture tem vírgula. */
async function lerCsv(res: Response): Promise<{ cabecalho: string[]; linha: (n: number) => string[] }> {
  const [cab, ...linhas] = (await res.text()).replace(/^﻿/, "").trimEnd().split("\r\n");
  return {
    cabecalho: cab!.split(","),
    linha: (n) => linhas.find((l) => l.includes(`a${n}@exemplo.com`) || l.includes(NOMES[n]!))!.split(","),
  };
}

function metadataDoAudit(): Record<string, unknown> {
  return (auditSpy.mock.calls[0]![0] as { metadata: Record<string, unknown> }).metadata;
}

beforeEach(() => {
  vi.clearAllMocks();
  limite.mockResolvedValue({ allowed: true });
  suporteBarra.mockResolvedValue(null);
  banco = popular();
  sessao("manager");
});

describe("POST /api/v1/contacts/export com colunas escolhidas", () => {
  it("só as colunas pedidas, NA ORDEM pedida: campo do contato, UTM e funis/etapas", async () => {
    const res = await exportar({
      ids: [uid(1), uid(2)],
      colunas: ["utm_source", "cf:uf", "nome", "funis_e_etapas", "cf:cargo", "utm_medium", "aniversario", "status"],
    });
    expect(res.status).toBe(200);
    const { cabecalho, linha } = await lerCsv(res);
    // Rótulo do campo: a definição da organização (UF) e, sem ela, o do funil (Cargo / Posição).
    expect(cabecalho).toEqual([
      "utm_source",
      "UF",
      "Nome",
      "Funis e etapas",
      "Cargo / Posição",
      "utm_medium",
      "Aniversário",
      "Status",
    ]);
    // UTM: o negócio mais recente da MESMA organização que tem a chave (google, não "vazou").
    expect(linha(1)).toEqual([
      "google",
      "MG",
      "Ana Souza",
      "Vendas > GANHO; FUTURO 2027 > Proposta",
      "Diretora",
      "cpc",
      "23/05/1990",
      "Ativo",
    ]);
    expect(linha(2)).toEqual(["", "", "Bruno Lima", "Vendas > GANHO", "Analista", "", "", "Bloqueado"]);
  });

  it("sem limite de 12: 15 colunas pedidas, 15 colunas no arquivo", async () => {
    const colunas = [
      "nome",
      "email",
      "telefone",
      "tags",
      "origem",
      "entrou_no_crm",
      "ultima_atividade",
      "aniversario",
      "status",
      "funis_e_etapas",
      "funis",
      "etapas",
      "utm_source",
      "utm_medium",
      "cf:cargo",
    ];
    const res = await exportar({ ids: [uid(1)], colunas });
    expect(res.status).toBe(200);
    const { cabecalho, linha } = await lerCsv(res);
    expect(cabecalho).toHaveLength(15);
    expect(linha(1)).toHaveLength(15);
    expect(linha(1)[cabecalho.indexOf("Funis")]).toBe("Vendas; FUTURO 2027");
    expect(linha(1)[cabecalho.indexOf("Etapas")]).toBe("GANHO; Proposta");
  });

  it("coluna fora da lista → 422 e nada é lido (desconhecida, repetida, ações, mensagem, documento, vazia)", async () => {
    for (const colunas of [
      ["nome", "inexistente"],
      ["nome", "nome"],
      ["acoes"],
      ["ultima_mensagem"],
      ["cf:cpf"],
      ["cf:rg"],
      ["cf:1invalida"],
      [],
    ]) {
      const res = await exportar({ ids: [uid(1)], colunas });
      expect(res.status, JSON.stringify(colunas)).toBe(422);
    }
    expect(banco.consultas).toHaveLength(0);
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it("CPF: sem pedir, não sai nem é decifrado — e campo livre de documento nunca sai", async () => {
    const res = await exportar({ ids: [uid(1)], colunas: ["nome", "cf:cargo"] });
    const texto = await res.clone().text();
    expect(texto).not.toMatch(/cpf/i);
    expect(texto).not.toContain(CPF_DO_1);
    expect(texto).not.toContain("111.222.333-44");
    expect(cpfsDecifrados).not.toHaveBeenCalled();
    expect(metadataDoAudit()).toMatchObject({ cpf_incluido: false });
  });

  it("CPF pedido por gerente: sai decifrado, na posição pedida", async () => {
    const res = await exportar({ ids: [uid(1), uid(2)], colunas: ["cpf", "nome"] });
    const { cabecalho, linha } = await lerCsv(res);
    expect(cabecalho).toEqual(["CPF", "Nome"]);
    expect(linha(1)).toEqual([CPF_DO_1, "Ana Souza"]);
    expect(linha(2)).toEqual(["", "Bruno Lima"]);
    expect(metadataDoAudit()).toMatchObject({ cpf_incluido: true });
  });

  it("CPF pedido abaixo de gerente (atendente com a permissão de exportar) → 403, nada é lido", async () => {
    sessao("agent", { "contatos.exportar": ["manager", "agent"] });
    const res = await exportar({ ids: [uid(1)], colunas: ["nome", "cpf"] });
    expect(res.status).toBe(403);
    expect(banco.consultas).toHaveLength(0);
    expect(cpfsDecifrados).not.toHaveBeenCalled();

    // O mesmo atendente, sem pedir o CPF, exporta normalmente.
    const ok = await exportar({ ids: [uid(1)], colunas: ["nome", "email"] });
    expect(ok.status).toBe(200);
    expect(await ok.text()).not.toMatch(/cpf/i);
  });

  it("campo e UTM não públicos somem INTEIROS para o gerente; o administrador os recebe", async () => {
    const colunas = ["nome", "cf:salario", "utm_campaign", "cf:uf"];

    const doGerente = await lerCsv(await exportar({ ids: [uid(1)], colunas }));
    expect(doGerente.cabecalho).toEqual(["Nome", "UF"]);
    expect(doGerente.linha(1)).toEqual(["Ana Souza", "MG"]);
    expect(metadataDoAudit()).toMatchObject({ colunas: ["nome", "cf:uf"] });

    vi.clearAllMocks();
    sessao("admin");
    const doAdmin = await lerCsv(await exportar({ ids: [uid(1)], colunas }));
    expect(doAdmin.cabecalho).toEqual(["Nome", "Salário", "utm_campaign", "UF"]);
    expect(doAdmin.linha(1)).toEqual(["Ana Souza", "10000", "black-friday", "MG"]);
  });

  it("todos do filtro: o servidor resolve o conjunto (funil + etapa) e aplica as colunas", async () => {
    const res = await exportar({
      filtro: { funil: F_FUTURO, etapa: E_PROPOSTA },
      esperado: 1,
      colunas: ["email", "utm_source"],
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-contatos-exportados")).toBe("1");
    const { cabecalho, linha } = await lerCsv(res);
    expect(cabecalho).toEqual(["E-mail", "utm_source"]);
    expect(linha(1)).toEqual(["a1@exemplo.com", "google"]);
    expect(metadataDoAudit()).toMatchObject({ modo: "filtro", linhas: 1, colunas: ["email", "utm_source"] });
  });

  it("sem `colunas`, o arquivo de sempre (mesmo cabeçalho fixo) e o audit sem a chave", async () => {
    const res = await exportar({ ids: [uid(1)] });
    const { cabecalho } = await lerCsv(res);
    expect(cabecalho.slice(0, 9)).toEqual([
      "Nome",
      "E-mail",
      "Telefone",
      "CPF",
      "Tags",
      "Origem",
      "Entrou no CRM",
      "Última atividade",
      "Funis e etapas",
    ]);
    expect(metadataDoAudit()).not.toHaveProperty("colunas");
  });

  it("o mesmo balde de chamadas: estourou → 429 antes de ler o corpo", async () => {
    limite.mockResolvedValue({ allowed: false });
    const res = await exportar({ ids: [uid(1)], colunas: ["nome"] });
    expect(res.status).toBe(429);
    expect(limite.mock.calls[0]![0]).toBe(`contacts:export:${USER}`);
  });
});

describe("pré-seleção do painel de exportação", () => {
  const campos = new Set(["cargo", "uf"]);

  it("sem escolha salva: as colunas da tela, na ordem, sem o que o arquivo não monta", () => {
    expect(
      preSelecaoDaExportacao({
        salvas: null,
        daTela: ["nome", "cf:uf", "ultima_mensagem", "utm_source", "cf:sumiu", "status", "acoes"],
        comCpf: true,
        camposDisponiveis: campos,
      }),
    ).toEqual(["nome", "cf:uf", "utm_source", "status"]);
  });

  it("com escolha salva: ela vence (limpa: sem CPF para quem não o vê, sem campo que sumiu)", () => {
    expect(
      preSelecaoDaExportacao({
        salvas: ["cpf", "cf:cargo", "email", "cf:sumiu", "email"],
        daTela: ["nome", "email"],
        comCpf: false,
        camposDisponiveis: campos,
      }),
    ).toEqual(["cf:cargo", "email"]);
  });

  it("nada aproveitável: as colunas do arquivo de sempre (sem CPF)", () => {
    const r = preSelecaoDaExportacao({ salvas: ["lixo"], daTela: ["acoes"], comCpf: true, camposDisponiveis: campos });
    expect(r).toContain("nome");
    expect(r).toContain("funis_e_etapas");
    expect(r).not.toContain("cpf");
  });
});
