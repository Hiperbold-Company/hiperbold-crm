/**
 * Ação "Avisar atendente no WhatsApp" (`notify_whatsapp`) pelo executor e pelo
 * motor de produção. O banco é em memória e FILTRA de verdade (organização,
 * dona, arquivada); o envio é o real até a rede: só o `fetch` é cortado, e o que
 * se mede é o corpo que sairia para a plataforma. Na conexão de texto o corte é
 * no adapter do canal, que precisa de um servidor configurado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;
const { estado, avisos } = vi.hoisted(() => ({
  estado: { admin: null as unknown },
  avisos: [] as unknown[],
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.admin }));
vi.mock("@/lib/logger", () => {
  const anotar = (...a: unknown[]) => void avisos.push(a);
  return { logger: { info: anotar, warn: anotar, error: anotar, debug: anotar } };
});

import {
  capabilitiesOf,
  CHANNEL_PROVIDER_META,
  CHANNEL_PROVIDER_SOCIAL,
  PROVIDERS_DE_MENSAGEM,
} from "@/lib/channels/capabilities";
import { getAdapter } from "@/lib/channels";
import {
  avancarEnrollmentAtivo,
  FOLGA_DO_LEASE_HTTP_MS,
  type AdminClient,
  type PedidoDeEfeito,
} from "@/lib/followup/engine";
import { descreveEvento } from "@/lib/followup/eventos-legiveis";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import type { EnrollmentEventRef, EnrollmentRow } from "@/lib/followup/node-handlers";

import { PRAZO_DOS_AVISOS_MS, type AcaoDeAvisoNoWhatsapp } from "../aviso-ao-atendente";
import { TABELA_DOS_AVISOS, impressaoDoId, impressoesDoConteudo } from "../aviso-na-ingestao";
import type { FatosDaAutomacao } from "../fatos";
import { crmActionSchema } from "../schemas";
import { ERROS_DO_EFEITO, fraseDoErro } from "../vocabulario";
import {
  executarAvisarAtendente,
  MARGEM_DO_ENVIO_MS,
  TETO_POR_PESSOA_POR_HORA,
  type DepsDoAviso,
} from "./avisar-atendente";
import { criarExecutorDeEfeitos, type Contexto } from "./index";

/** O canal que aceita texto a qualquer hora, pela capacidade e não pelo nome. */
const PROVIDER_DE_TEXTO = PROVIDERS_DE_MENSAGEM.find((p) => capabilitiesOf(p).freeformOutsideWindow)!;

const ORG = "00000000-0000-4000-8000-0000000000a1";
const OUTRA_ORG = "00000000-0000-4000-8000-0000000000b2";
const CONTATO = "20000000-0000-4000-8000-000000000001";
const NEGOCIO = "50000000-0000-4000-8000-000000000001";
const RITA = "30000000-0000-4000-8000-000000000001";
const TATI = "30000000-0000-4000-8000-000000000002";
const REVOGADA = "30000000-0000-4000-8000-000000000003";
const DE_FORA = "30000000-0000-4000-8000-000000000004";
const OFICIAL = "40000000-0000-4000-8000-000000000001";
const DA_RITA = "40000000-0000-4000-8000-000000000002";
const DA_RITA_CAIDA = "40000000-0000-4000-8000-000000000003";
const POR_QR = "40000000-0000-4000-8000-000000000004";
const OFICIAL_DE_FORA = "40000000-0000-4000-8000-000000000005";
const SOCIAL = "40000000-0000-4000-8000-000000000006";

const FONE_OFICIAL = "+5535991000001";
const FONE_DA_CONEXAO_DA_RITA = "+5535900000002";
const FONE_DO_CADASTRO = "+5535900000003";
const FONE_DA_TATI = "+5535900000004";
const FONE_DO_LEAD = "+5535977778888";
const NOME_DO_LEAD = "Maria Silva";

const conexao = (id: string, over: Linha = {}): Linha => ({
  id,
  organization_id: ORG,
  provider: CHANNEL_PROVIDER_META,
  status: "WORKING",
  phone_number: null,
  metadata: {},
  archived_at: null,
  owner_user_id: null,
  created_at: "2026-01-01T00:00:00Z",
  meta_phone_number_id: `numero-${id.slice(-1)}`,
  meta_waba_id: null,
  meta_token_encrypted: "\\xabcd",
  ...over,
});

const modelo = (over: Linha = {}): Linha => ({
  id: "m1",
  organization_id: ORG,
  channel_session_id: OFICIAL,
  name: "lead_name_phone",
  language: "pt_BR",
  status: "APPROVED",
  contract_hash: "h1",
  parameter_format: "POSITIONAL",
  components: [
    {
      type: "BODY",
      text: "Novo lead: {{1}}. Telefone: {{2}}. Responda logo.",
      example: { body_text: [["Ana", "3599"]] },
    },
  ],
  ...over,
});

const membro = (user_id: string, over: Linha = {}): Linha => ({
  organization_id: ORG,
  user_id,
  role: "agent",
  revoked_at: null,
  whatsapp_e164: null,
  ...over,
});

function tabelasPadrao(): Record<string, Linha[]> {
  return {
    crm_leads: [{ id: NEGOCIO, organization_id: ORG, owner_user_id: RITA }],
    user_organizations: [
      membro(RITA),
      membro(TATI, { whatsapp_e164: FONE_DA_TATI }),
      membro(REVOGADA, { whatsapp_e164: "+5535900000009", revoked_at: "2026-01-01T00:00:00Z" }),
      membro(DE_FORA, { whatsapp_e164: "+5535900000010", organization_id: OUTRA_ORG }),
    ],
    channel_sessions: [
      conexao(OFICIAL, { phone_number: FONE_OFICIAL }),
      // A conectada vence a caída, mesmo mais nova.
      conexao(DA_RITA_CAIDA, {
        owner_user_id: RITA,
        status: "STOPPED",
        phone_number: "+5535900000077",
        created_at: "2025-01-01T00:00:00Z",
      }),
      conexao(DA_RITA, { owner_user_id: RITA, phone_number: FONE_DA_CONEXAO_DA_RITA }),
      conexao(POR_QR, {
        provider: PROVIDER_DE_TEXTO,
        phone_number: "+5535900000005",
      }),
      conexao(OFICIAL_DE_FORA, { organization_id: OUTRA_ORG }),
      conexao(SOCIAL, { provider: CHANNEL_PROVIDER_SOCIAL }),
    ],
    meta_templates: [modelo()],
  };
}

function criarBanco(tabelas: Record<string, Linha[]>) {
  const rpcs: Array<{ nome: string; args: Linha }> = [];
  let vaga: Linha = { liberado: true, vaga_id: "vaga-1", libera_em: null };
  const admin = {
    from(tabela: string) {
      const filtros: Array<(l: Linha) => boolean> = [];
      const linhas = () => (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
      const b: Record<string, unknown> = {};
      Object.assign(b, {
        select: () => b,
        order: () => b,
        limit: () => b,
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), b),
        is: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), b),
        in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), b),
        lt: () => b,
        delete: () => b,
        // O registro do aviso para a ingestão (D-261).
        upsert: async (novas: Linha[]) => {
          (tabelas[tabela] ??= []).push(...novas);
          return { error: null };
        },
        maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
        then: (r: (v: unknown) => unknown) => r({ data: linhas(), error: null }),
      });
      return b;
    },
    async rpc(nome: string, args: Linha) {
      rpcs.push({ nome, args });
      if (nome === "fn_decrypt_oauth") return { data: "token-da-conexao", error: null };
      if (nome === "fn_pacing_reservar_vaga") return { data: vaga, error: null };
      return { data: null, error: null };
    },
  };
  estado.admin = admin;
  return {
    admin: admin as unknown as SupabaseClient,
    tabelas,
    rpcs,
    responderVaga: (v: Linha) => void (vaga = v),
  };
}

interface Saida {
  url: string;
  auth: string | null;
  corpo: Record<string, unknown>;
}
let saidas: Saida[];
/** Os envios de texto que chegaram ao adapter. */
let textos: Array<{ to: string; kind: string; body?: string | null }>;
let enviarTexto: () => Promise<{ externalId: string | null }>;
/** O que a plataforma responde a cada envio (padrão: aceita). */
let responder: (s: Saida) => Response | Promise<Response>;

beforeEach(() => {
  saidas = [];
  avisos.length = 0;
  responder = () => Response.json({ messages: [{ id: "wamid.1" }] });
  textos = [];
  enviarTexto = async () => ({ externalId: "t1" });
  const canalDeTexto = getAdapter(PROVIDER_DE_TEXTO);
  vi.spyOn(canalDeTexto, "isConfigured").mockReturnValue(true);
  vi.spyOn(canalDeTexto, "send").mockImplementation(async (envelope) => {
    textos.push(envelope);
    return enviarTexto();
  });
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const saida = {
      url: String(url),
      auth: new Headers(init?.headers).get("authorization"),
      corpo: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
    };
    saidas.push(saida);
    return responder(saida);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const fatos = (nome: string | null = NOME_DO_LEAD): FatosDaAutomacao =>
  ({
    contato: {
      id: CONTATO,
      name: nome,
      email: null,
      phone_number: FONE_DO_LEAD,
      birthdate: null,
      tags: [],
      custom_fields: {},
    },
    // A foto NÃO tem o dono: quem sorteou foi uma ação anterior do mesmo bloco.
    negocio: { id: NEGOCIO, owner_user_id: null, tags: [], custom_fields: {} },
    negocios: [],
    vars: {},
  }) as unknown as FatosDaAutomacao;

const MODELO = {
  m: "template",
  name: "lead_name_phone",
  language: "pt_BR",
  values: { "1": "{{contact.name}}", "2": "{{contact.phone_number}}" },
} as const;

const acaoCom = (over: Partial<AcaoDeAvisoNoWhatsapp> = {}): AcaoDeAvisoNoWhatsapp => ({
  type: "notify_whatsapp",
  to: "owner",
  channel_session_id: OFICIAL,
  content: MODELO,
  ...over,
});

const no = (acao: AcaoDeAvisoNoWhatsapp) =>
  ({
    id: "a",
    type: "crm_action",
    label: "Aviso",
    position: { x: 0, y: 0 },
    config: { on_error: "route", actions: [acao] },
  }) as PedidoDeEfeito["node"];

async function rodar(
  acao: AcaoDeAvisoNoWhatsapp,
  opts: {
    tabelas?: Record<string, Linha[]>;
    fatos?: FatosDaAutomacao;
    aoCriarBanco?: (b: ReturnType<typeof criarBanco>) => void;
  } = {},
) {
  const banco = criarBanco(opts.tabelas ?? tabelasPadrao());
  opts.aoCriarBanco?.(banco);
  const r = await criarExecutorDeEfeitos(banco.admin, { podeProduzir: async () => true }).executar({
    enrollment: {
      id: "e1",
      organization_id: ORG,
      contact_id: CONTATO,
      pointer_id: "p1",
      vars: {},
    } as EnrollmentRow,
    node: no(crmActionSchema.parse(acao) as AcaoDeAvisoNoWhatsapp),
    fatos: opts.fatos ?? fatos(),
    chave: "a:1",
  });
  return { ...r, banco, detalhe: r.detalhes![0]! };
}

const destinos = () => saidas.map((s) => s.corpo.to);
const parametros = (s: Saida) =>
  (s.corpo.template as { components: Array<{ type: string; parameters: Array<{ text: string }> }> })
    .components[0]!.parameters.map((p) => p.text);

describe("schema", () => {
  it("aceita modelo e texto, para o responsável ou para pessoas", () => {
    expect(crmActionSchema.safeParse(acaoCom()).success).toBe(true);
    expect(
      crmActionSchema.safeParse(
        acaoCom({ to: [RITA, TATI], content: { m: "text", body: "Lead {{contact.name}}" } }),
      ).success,
    ).toBe(true);
  });

  it.each([
    ["telefone na ação", { ...acaoCom(), phone: "+5535999999999" }],
    ["telefone no destinatário", { ...acaoCom(), to: ["+5535999999999"] }],
    ["campo extra no conteúdo", { ...acaoCom(), content: { ...MODELO, to: "x" } }],
    ["lista vazia", { ...acaoCom(), to: [] }],
    ["onze pessoas", { ...acaoCom(), to: Array.from({ length: 11 }, () => RITA) }],
    ["texto vazio", { ...acaoCom(), content: { m: "text", body: "" } }],
    ["texto longo", { ...acaoCom(), content: { m: "text", body: "a".repeat(1001) } }],
    ["sem conexão", { ...acaoCom(), channel_session_id: "" }],
  ])("recusa %s", (_nome, acao) => {
    expect(crmActionSchema.safeParse(acao).success).toBe(false);
  });
});

describe("para qual número vai", () => {
  it("responsável gravado agora no negócio, pela conexão própria conectada, com a credencial da conexão que envia", async () => {
    const r = await rodar(acaoCom());
    expect(r.desfecho).toEqual({ ok: true });
    expect(destinos()).toEqual([FONE_DA_CONEXAO_DA_RITA.slice(1)]);
    expect(saidas[0]!.url).toContain("/numero-1/messages");
    expect(saidas[0]!.auth).toBe("Bearer token-da-conexao");
  });

  it("a conexão própria tem prioridade; o WhatsApp do cadastro é só reserva de quem não tem conexão com número", async () => {
    const tabelas = tabelasPadrao();
    tabelas.user_organizations![0]!.whatsapp_e164 = FONE_DO_CADASTRO;
    await rodar(acaoCom(), { tabelas });
    expect(destinos()).toEqual([FONE_DA_CONEXAO_DA_RITA.slice(1)]);

    // Conexão sem número ou arquivada não conta: aí sim vale o cadastro.
    for (const l of tabelas.channel_sessions!) {
      if (l.id === DA_RITA) l.phone_number = null;
      if (l.id === DA_RITA_CAIDA) l.archived_at = "2026-01-02T00:00:00Z";
    }
    await rodar(acaoCom(), { tabelas });
    expect(destinos()[1]).toBe(FONE_DO_CADASTRO.slice(1));
  });

  it("conexão própria caída ainda vence o cadastro: o número de trabalho é o dela", async () => {
    const tabelas = tabelasPadrao();
    tabelas.user_organizations![0]!.whatsapp_e164 = FONE_DO_CADASTRO;
    tabelas.channel_sessions = tabelas.channel_sessions!.filter((l) => l.id !== DA_RITA);
    await rodar(acaoCom(), { tabelas });
    expect(destinos()).toEqual(["5535900000077"]);
  });

  it("o mesmo número que envia é pulado sem erro e sem envio, com ou sem o nono dígito", async () => {
    for (const numero of [FONE_OFICIAL, "+553591000001"]) {
      const tabelas = tabelasPadrao();
      tabelas.user_organizations![0]!.whatsapp_e164 = numero;
      tabelas.channel_sessions = [tabelas.channel_sessions![0]!];
      const r = await rodar(acaoCom(), { tabelas });
      expect(r.desfecho).toEqual({ ok: true });
      expect(r.detalhe).toMatchObject({
        enviados: 0,
        pulados: 1,
        falhas: 0,
        resultados: [{ user_id: RITA, resultado: "pulado", motivo: "aviso_mesmo_numero" }],
      });
    }
    expect(saidas).toEqual([]);
  });

  it("quem é dona da própria conexão que envia também é pulada", async () => {
    const tabelas = tabelasPadrao();
    tabelas.channel_sessions = [conexao(OFICIAL, { phone_number: FONE_OFICIAL, owner_user_id: RITA })];
    const r = await rodar(acaoCom(), { tabelas });
    expect(r.desfecho).toEqual({ ok: true });
    expect(r.detalhe).toMatchObject({ enviados: 0, pulados: 1 });
    expect(saidas).toEqual([]);
  });

  it("dona da conexão que envia é pulada mesmo sem número gravado nela, e o cadastro não é usado", async () => {
    const tabelas = tabelasPadrao();
    tabelas.user_organizations![0]!.whatsapp_e164 = FONE_DO_CADASTRO;
    tabelas.channel_sessions = [conexao(OFICIAL, { phone_number: null, owner_user_id: RITA })];
    const r = await rodar(acaoCom(), { tabelas });
    expect(r.detalhe.resultados).toEqual([
      { user_id: RITA, resultado: "pulado", motivo: "aviso_mesmo_numero" },
    ]);
    expect(saidas).toEqual([]);
  });

  it("duas pessoas com o mesmo número recebem um aviso só", async () => {
    const tabelas = tabelasPadrao();
    tabelas.channel_sessions!.find((l) => l.id === DA_RITA)!.phone_number = FONE_DA_TATI;
    const r = await rodar(acaoCom({ to: [RITA, TATI] }), { tabelas });
    expect(destinos()).toEqual([FONE_DA_TATI.slice(1)]);
    expect(r.detalhe).toMatchObject({ enviados: 1, pulados: 1, falhas: 0 });
  });
});

describe("isolamento entre organizações", () => {
  it("membro de outra organização ou revogado não recebe", async () => {
    const r = await rodar(acaoCom({ to: [REVOGADA, DE_FORA] }));
    expect(saidas).toEqual([]);
    expect(r.desfecho).toEqual({ ok: false, erro: "usuario_invalido" });
  });

  it("conexão de outra organização, arquivada ou que não é WhatsApp não é usada", async () => {
    const tabelas = tabelasPadrao();
    tabelas.channel_sessions![0]!.archived_at = "2026-01-02T00:00:00Z";
    for (const id of [OFICIAL_DE_FORA, OFICIAL, SOCIAL]) {
      const r = await rodar(acaoCom({ channel_session_id: id }), { tabelas });
      expect(r.desfecho).toEqual({ ok: false, erro: "aviso_conexao_inexistente" });
    }
    expect(saidas).toEqual([]);
  });

  it("conexão da pessoa em OUTRA organização não empresta o número", async () => {
    const tabelas = tabelasPadrao();
    tabelas.channel_sessions = [
      conexao(OFICIAL, { phone_number: FONE_OFICIAL }),
      conexao(DA_RITA, { owner_user_id: RITA, phone_number: "+5535900000088", organization_id: OUTRA_ORG }),
    ];
    const r = await rodar(acaoCom(), { tabelas });
    expect(r.desfecho).toEqual({ ok: false, erro: "aviso_sem_telefone" });
    expect(saidas).toEqual([]);
  });

  it("negócio de outra organização não entrega o responsável", async () => {
    const tabelas = tabelasPadrao();
    tabelas.crm_leads![0]!.organization_id = OUTRA_ORG;
    expect((await rodar(acaoCom(), { tabelas })).desfecho.erro).toBe("aviso_sem_responsavel");
  });
});

describe("o que vai no modelo", () => {
  it("as duas variáveis chegam à plataforma, cada uma no lugar dela", async () => {
    await rodar(acaoCom());
    expect(saidas[0]!.corpo).toMatchObject({
      type: "template",
      template: { name: "lead_name_phone", language: { code: "pt_BR" } },
    });
    expect(parametros(saidas[0]!)).toEqual([NOME_DO_LEAD, FONE_DO_LEAD]);
  });

  it("uma linha só, sem tab nem espaços seguidos; vazio vira traço", async () => {
    await rodar(
      acaoCom({ content: { ...MODELO, values: { "1": "{{contact.name}}", "2": "a\n\tb      c" } } }),
      { fatos: fatos(null) },
    );
    const [nome, resto] = parametros(saidas[0]!);
    expect(nome).toBe("—");
    expect(resto).toBe("a · b c");
  });

  it("texto livre sai na conexão que aceita, dentro do ritmo do número", async () => {
    const r = await rodar(
      acaoCom({
        to: [TATI],
        channel_session_id: POR_QR,
        content: { m: "text", body: "Lead: {{contact.name}}" },
      }),
    );
    expect(r.desfecho).toEqual({ ok: true });
    expect(textos).toHaveLength(1);
    expect(textos[0]).toMatchObject({ kind: "text", body: `Lead: ${NOME_DO_LEAD}` });
    expect(textos[0]!.to).toContain(FONE_DA_TATI.slice(1));
    const reservas = r.banco.rpcs.filter((x) => x.nome === "fn_pacing_reservar_vaga");
    expect(reservas).toHaveLength(1);
    expect(reservas[0]!.args).toMatchObject({ p_org: ORG, p_canal: POR_QR });
  });

  it("D-261: o texto registra o conteúdo ANTES do envio e o id depois, só em impressões", async () => {
    let registradosNoEnvio = -1;
    let banco: ReturnType<typeof criarBanco> | null = null;
    enviarTexto = async () => {
      registradosNoEnvio = (banco!.tabelas[TABELA_DOS_AVISOS] ?? []).length;
      return { externalId: "3EB0C767D26A3A1E7E2E" };
    };
    const tabelas = tabelasPadrao();
    const r = await rodar(
      acaoCom({ to: [TATI], channel_session_id: POR_QR, content: { m: "text", body: "Lead: {{contact.name}}" } }),
      { tabelas, aoCriarBanco: (b) => void (banco = b) },
    );
    expect(r.desfecho).toEqual({ ok: true });
    const linhas = tabelas[TABELA_DOS_AVISOS]!;
    // Conteúdo (uma por grafia do número) já estava lá quando o envio saiu.
    expect(registradosNoEnvio).toBeGreaterThan(0);
    expect(linhas.filter((l) => l.tipo === "conteudo").length).toBe(registradosNoEnvio);
    expect(linhas.filter((l) => l.tipo === "id")).toHaveLength(1);
    expect(linhas.every((l) => l.organization_id === ORG && l.channel_session_id === POR_QR)).toBe(true);
    // A ingestão casa o eco e a entrada por estas impressões.
    expect(linhas.find((l) => l.tipo === "id")!.impressao).toBe(impressaoDoId("3EB0C767D26A3A1E7E2E"));
    expect(linhas.map((l) => l.impressao)).toEqual(
      expect.arrayContaining(impressoesDoConteudo(FONE_DA_TATI, `Lead: ${NOME_DO_LEAD}`)),
    );
    expect(JSON.stringify(linhas)).not.toContain(NOME_DO_LEAD);
  });

  it("D-261: o modelo no canal oficial registra o id do wamid devolvido", async () => {
    responder = () => Response.json({ messages: [{ id: "wamid.HBgLMTQxMjU1NTA4MjkVAgASGBQzQUNCNjk5RDUwNUZGMUZEM0VBRAA=" }] });
    const tabelas = tabelasPadrao();
    await rodar(acaoCom(), { tabelas });
    const linhas = tabelas[TABELA_DOS_AVISOS] ?? [];
    expect(linhas.map((l) => l.tipo)).toEqual(["id"]);
    expect(linhas[0]!.impressao).toBe(impressaoDoId("3ACB699D505FF1FD3EAD"));
  });

  it("número oficial não passa pelo ritmo anti-banimento", async () => {
    const r = await rodar(acaoCom());
    expect(r.banco.rpcs.some((x) => x.nome === "fn_pacing_reservar_vaga")).toBe(false);
  });
});

describe("motivos", () => {
  const comMudanca = async (
    mudar: (t: Record<string, Linha[]>) => void,
    acao: Partial<AcaoDeAvisoNoWhatsapp> = {},
  ) => {
    const tabelas = tabelasPadrao();
    mudar(tabelas);
    const r = await rodar(acaoCom(acao), { tabelas });
    expect(r.desfecho.ok).toBe(false);
    expect(saidas).toEqual([]);
    return r.desfecho.erro;
  };

  it("sem responsável, sem negócio e sem telefone", async () => {
    expect(await comMudanca((t) => (t.crm_leads![0]!.owner_user_id = null))).toBe("aviso_sem_responsavel");
    const sem = await rodar(acaoCom(), { fatos: { ...fatos(), negocio: null } });
    expect(sem.desfecho.erro).toBe("sem_negocio");
    expect(await comMudanca((t) => (t.channel_sessions = [t.channel_sessions![0]!]))).toBe("aviso_sem_telefone");
  });

  it("modelo não aprovado, ausente, de outra conexão, com variável de mídia e variável não preenchida", async () => {
    expect(await comMudanca((t) => (t.meta_templates = [modelo({ status: "PAUSED" })]))).toBe("aviso_modelo_nao_aprovado");
    expect(await comMudanca((t) => (t.meta_templates = []))).toBe("aviso_modelo_inexistente");
    expect(await comMudanca((t) => (t.meta_templates = [modelo({ channel_session_id: DA_RITA })]))).toBe("aviso_modelo_inexistente");
    expect(
      await comMudanca((t) => (t.meta_templates = [modelo({ components: [{ type: "HEADER", format: "IMAGE" }] })])),
    ).toBe("aviso_modelo_nao_serve");
    expect(
      await comMudanca(() => {}, { content: { ...MODELO, values: { "1": "{{contact.name}}", "2": " " } } }),
    ).toBe("aviso_variavel_vazia");
  });

  it("conexão caída ou pausada, e texto em conexão oficial", async () => {
    expect(await comMudanca((t) => (t.channel_sessions![0]!.status = "STOPPED"))).toBe("aviso_conexao_desligada");
    expect(await comMudanca((t) => (t.channel_sessions![0]!.metadata = { disabled: true }))).toBe("aviso_conexao_desligada");
    expect(await comMudanca(() => {}, { content: { m: "text", body: "oi" } })).toBe("aviso_exige_modelo");
  });

  it("todo motivo tem frase em português no histórico", () => {
    const motivos = Object.keys(ERROS_DO_EFEITO).filter((m) => m.startsWith("aviso_"));
    expect(motivos.length).toBeGreaterThan(10);
    expect(fraseDoErro("aviso_envio_falhou:meta_131026")).toBe(ERROS_DO_EFEITO.aviso_envio_falhou);
  });
});

describe("vários destinatários", () => {
  it("falha parcial: a ação dá certo e o detalhe diz quem não recebeu e por quê", async () => {
    responder = (s) =>
      s.corpo.to === FONE_DA_TATI.slice(1)
        ? Response.json({ error: { code: 131026, message: "undeliverable" } }, { status: 400 })
        : Response.json({ messages: [{ id: "wamid.1" }] });
    const r = await rodar(acaoCom({ to: [TATI, RITA, DE_FORA] }));
    expect(r.desfecho).toEqual({ ok: true });
    expect(saidas).toHaveLength(2);
    expect(r.detalhe).toMatchObject({
      destinatarios: 3,
      enviados: 1,
      falhas: 2,
      resultados: [
        { user_id: TATI, resultado: "falhou", motivo: "aviso_envio_falhou:meta_131026" },
        { user_id: RITA, resultado: "enviado" },
        { user_id: DE_FORA, resultado: "falhou", motivo: "usuario_invalido" },
      ],
    });
  });

  it("falha total: sai por Erro com o motivo do primeiro", async () => {
    responder = () => Response.json({ error: { code: 131026, message: "x" } }, { status: 400 });
    const r = await rodar(acaoCom({ to: [TATI, RITA] }));
    expect(r.desfecho).toEqual({ ok: false, erro: "aviso_envio_falhou:meta_131026" });
    expect(r.detalhe).toMatchObject({ enviados: 0, falhas: 2 });
  });
});

describe("prazo, ritmo e tetos", () => {
  const contexto = (admin: SupabaseClient): Contexto =>
    ({
      admin,
      org: ORG,
      pointerId: "p1",
      enrollmentId: "e1",
      chave: "a:1",
      contatoId: CONTATO,
      fatos: fatos(),
      agora: new Date(),
      handler: {},
    }) as unknown as Contexto;
  const deps = (over: Partial<DepsDoAviso> = {}): DepsDoAviso => ({
    membroAtivo: async () => true,
    ate: Date.now() + 40_000,
    limitar: async () => ({ allowed: true }),
    dormir: async () => {},
    ...over,
  });
  const texto = acaoCom({ to: [TATI], channel_session_id: POR_QR, content: { m: "text", body: "oi" } });

  it("envio que não responde no prazo: sem confirmação, e ninguém mais é chamado", async () => {
    const { admin } = criarBanco(tabelasPadrao());
    responder = () => new Promise<Response>(() => {});
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let r;
    try {
      const rodada = executarAvisarAtendente(contexto(admin), acaoCom({ to: [TATI, RITA] }), deps());
      await vi.advanceTimersByTimeAsync(40_000);
      r = await rodada;
    } finally {
      vi.useRealTimers();
    }
    expect(saidas).toHaveLength(1);
    expect(r.erro).toBe("aviso_sem_confirmacao");
    expect((r.detalhe.resultados as Linha[]).map((x) => x.motivo)).toEqual([
      "aviso_sem_confirmacao",
      "aviso_tempo_esgotado",
    ]);
  });

  it("D-261: envio que responde DEPOIS do prazo ainda grava o id do aviso", async () => {
    const tabelas = tabelasPadrao();
    const { admin } = criarBanco(tabelas);
    enviarTexto = () =>
      new Promise((resolver) => setTimeout(() => resolver({ externalId: "3EB0C767D26A3A1E7E2E" }), 60_000));
    const idsGravados = () => (tabelas[TABELA_DOS_AVISOS] ?? []).filter((l) => l.tipo === "id");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let r;
    try {
      const rodada = executarAvisarAtendente(contexto(admin), texto, deps());
      await vi.advanceTimersByTimeAsync(40_000);
      r = await rodada;
      // O prazo venceu primeiro: sem confirmação, e o id ainda não existe.
      expect(r.erro).toBe("aviso_sem_confirmacao");
      expect(idsGravados()).toHaveLength(0);
      // A plataforma responde depois: o id chega à tabela mesmo assim.
      await vi.advanceTimersByTimeAsync(25_000);
    } finally {
      vi.useRealTimers();
    }
    expect(textos).toHaveLength(1);
    const ids = idsGravados();
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatchObject({ organization_id: ORG, channel_session_id: POR_QR });
    expect(ids[0]!.impressao).toBe(impressaoDoId("3EB0C767D26A3A1E7E2E"));
  });

  it("limite do dia do número e falha ao conferir o ritmo recusam sem enviar", async () => {
    const banco = criarBanco(tabelasPadrao());
    banco.responderVaga({ liberado: false, motivo: "teto_diario" });
    expect((await executarAvisarAtendente(contexto(banco.admin), texto, deps())).erro).toBe("aviso_limite_do_numero");
    banco.responderVaga(null as never);
    expect((await executarAvisarAtendente(contexto(banco.admin), texto, deps())).erro).toBe("aviso_ritmo_indisponivel");
    expect(textos).toEqual([]);
  });

  it("espera a vez do número; falha definitiva devolve a vaga", async () => {
    const banco = criarBanco(tabelasPadrao());
    banco.responderVaga({
      liberado: true,
      vaga_id: "vaga-9",
      libera_em: new Date(Date.now() + 2_000).toISOString(),
    });
    enviarTexto = async () => Promise.reject(new Error(`${PROVIDER_DE_TEXTO}_send_failed: 422 recusado 5535900000004`));
    const esperas: number[] = [];
    const r = await executarAvisarAtendente(
      contexto(banco.admin),
      texto,
      deps({ dormir: async (ms) => void esperas.push(ms) }),
    );
    expect(r.ok).toBe(false);
    expect(esperas[0]).toBeGreaterThan(1_000);
    const devolucao = banco.rpcs.find((x) => x.nome === "fn_pacing_liberar_vaga");
    expect(JSON.stringify(devolucao?.args)).toContain("vaga-9");
  });

  it("sem margem para o envio depois da espera: não envia, devolve a vaga e diz que foi o prazo", async () => {
    const banco = criarBanco(tabelasPadrao());
    const inicio = Date.now();
    let agora = inicio;
    const ate = inicio + 40_000;
    banco.responderVaga({
      liberado: true,
      vaga_id: "vaga-7",
      libera_em: new Date(inicio + 30_000).toISOString(),
    });
    const r = await executarAvisarAtendente(
      contexto(banco.admin),
      texto,
      // Dormiu mais do que pediu: sobra menos que a margem.
      deps({ ate, relogio: () => agora, dormir: async () => void (agora = ate - MARGEM_DO_ENVIO_MS + 1) }),
    );
    expect(textos).toEqual([]);
    expect(r.erro).toBe("aviso_tempo_esgotado");
    expect(JSON.stringify(banco.rpcs.find((x) => x.nome === "fn_pacing_liberar_vaga")?.args)).toContain("vaga-7");
    // E o próximo destinatário, já sem margem, nem chega a reservar vaga.
    const semPrazo = criarBanco(tabelasPadrao());
    const r2 = await executarAvisarAtendente(
      contexto(semPrazo.admin),
      texto,
      deps({ ate: Date.now() + MARGEM_DO_ENVIO_MS - 1 }),
    );
    expect(r2.erro).toBe("aviso_tempo_esgotado");
    expect(semPrazo.rpcs.some((x) => x.nome === "fn_pacing_reservar_vaga")).toBe(false);
  });

  it.each([
    ["conexão cortada", "fetch failed"],
    ["408", `${PROVIDER_DE_TEXTO}_send_failed: 408 Request Timeout`],
    ["5xx", `${PROVIDER_DE_TEXTO}_send_failed: 502 Bad Gateway`],
  ])("%s é ambíguo: sem confirmação, vaga mantida, e a lista continua", async (_nome, mensagem) => {
    const banco = criarBanco(tabelasPadrao());
    enviarTexto = async () => {
      if (textos.length === 1) throw new Error(mensagem);
      return { externalId: "t2" };
    };
    const r = await executarAvisarAtendente(contexto(banco.admin), { ...texto, to: [TATI, RITA] }, deps());
    expect(textos).toHaveLength(2);
    expect(r.detalhe.resultados).toEqual([
      { user_id: TATI, resultado: "falhou", motivo: "aviso_sem_confirmacao" },
      { user_id: RITA, resultado: "enviado" },
    ]);
    expect(banco.rpcs.some((x) => x.nome === "fn_pacing_liberar_vaga")).toBe(false);
  });

  it("no número oficial, falha da plataforma (5xx, com ou sem código) é ambígua; recusa 4xx é falha", async () => {
    const { admin } = criarBanco(tabelasPadrao());
    const erroCom = async (resposta: () => Response) => {
      responder = resposta;
      return (await executarAvisarAtendente(contexto(admin), acaoCom({ to: [TATI] }), deps())).erro;
    };
    expect(await erroCom(() => new Response("x", { status: 503 }))).toBe("aviso_sem_confirmacao");
    expect(
      await erroCom(() => Response.json({ error: { code: 131000, message: "x" } }, { status: 500 })),
    ).toBe("aviso_sem_confirmacao");
    expect(await erroCom(() => Response.json({ error: { code: 190, message: "x" } }, { status: 401 }))).toBe(
      "aviso_envio_falhou:meta_190",
    );
  });

  it("no texto livre o valor da variável vira uma linha curta; as quebras do autor ficam", async () => {
    const { admin } = criarBanco(tabelasPadrao());
    const ctx = { ...contexto(admin), fatos: fatos(`Ana\n\nURGENTE: pague aqui ${"x".repeat(500)}`) };
    await executarAvisarAtendente(
      ctx,
      { ...texto, content: { m: "text", body: "Lead novo\nNome: {{contact.name}}\nFim" } },
      deps(),
    );
    const linhas = textos[0]!.body!.split("\n");
    expect(linhas).toHaveLength(3);
    expect(linhas[0]).toBe("Lead novo");
    expect(linhas[1]).toContain("Nome: Ana · URGENTE");
    expect(linhas[1]!.length).toBeLessThanOrEqual("Nome: ".length + 200);
    expect(linhas[2]).toBe("Fim");
  });

  it("teto por pessoa corta o laço; contador indisponível também recusa", async () => {
    const { admin } = criarBanco(tabelasPadrao());
    const acao = acaoCom({ to: [TATI] });
    const contagem = new Map<string, number>();
    const limitar: NonNullable<DepsDoAviso["limitar"]> = async (bucket, teto) => {
      contagem.set(bucket, (contagem.get(bucket) ?? 0) + 1);
      return { allowed: contagem.get(bucket)! <= teto };
    };
    let ultimo;
    for (let i = 0; i <= TETO_POR_PESSOA_POR_HORA; i++) {
      ultimo = await executarAvisarAtendente(contexto(admin), acao, deps({ limitar }));
    }
    expect(saidas).toHaveLength(TETO_POR_PESSOA_POR_HORA);
    expect(ultimo?.erro).toBe("aviso_limite_por_hora");
    const semContador = await executarAvisarAtendente(
      contexto(admin),
      acao,
      deps({ limitar: async () => Promise.reject(new Error("redis")) }),
    );
    expect(semContador.erro).toBe("aviso_limite_por_hora");
  });
});

// ---------------------------------------------------------------------------
// Pelo motor inteiro
// ---------------------------------------------------------------------------

const GRAFO = flowGraphSchema.parse({
  nodes: [
    {
      id: "t",
      type: "trigger",
      label: "Início",
      position: { x: 0, y: 0 },
      config: { triggers: [{ kind: "manual" }], reentry: { policy: "skip_if_running", cooldown_minutes: 0 } },
    },
    no(acaoCom({ to: [RITA, TATI] })),
    { id: "ok", type: "end", label: "Fim", position: { x: 0, y: 0 }, config: { outcome: "converted" } },
    { id: "falhou", type: "end", label: "Fim", position: { x: 0, y: 0 }, config: { outcome: "custom", note: "f" } },
  ],
  edges: [
    { id: "e0", source: "t", target: "a", condition: { type: "always" } },
    { id: "e1", source: "a", target: "ok", condition: { type: "always" } },
    { id: "e2", source: "a", target: "falhou", condition: { type: "branch", branch_id: "erro" } },
  ],
});

function montarMotor(opts: { antes?: EnrollmentEventRef[]; leaseMs?: number } = {}) {
  const { admin } = criarBanco(tabelasPadrao());
  const agora = new Date("2026-12-19T12:00:00.000Z");
  const eventos: EnrollmentEventRef[] = [...(opts.antes ?? [])];
  let row = {
    id: "enr-1",
    organization_id: ORG,
    pointer_id: "p1",
    version_id: "v1",
    contact_id: CONTATO,
    conversation_id: null,
    current_node_id: "a",
    status: "active",
    next_eval_at: agora.toISOString(),
    claimed_until: new Date(agora.getTime() + (opts.leaseMs ?? 120_000)).toISOString(),
    attempts: 0,
    max_attempts: 5,
    last_error: null,
    steps_taken: 1,
    outcome: null,
    cancel_reason: null,
    started_at: agora.toISOString(),
    completed_at: null,
    updated_at: agora.toISOString(),
    lane: "automacao",
    vars: { gatilho: { tipo: "manual" } },
  } as unknown as EnrollmentRow;
  const inicial = row;
  const db = {
    claimDueEnrollments: async () => [],
    loadFlowGraph: async () => GRAFO,
    loadLeadFacts: async () => ({ lead_stage: null, tags: [] }),
    loadEnrollmentEvents: async () => eventos.map((e) => ({ ...e })),
    loadLastInboundBody: async () => null,
    insertEnrollmentEvent: async (e: EnrollmentEventRef) => {
      if (eventos.some((x) => x.idempotency_key === e.idempotency_key)) return { inserted: false };
      eventos.push({
        node_id: e.node_id,
        idempotency_key: e.idempotency_key,
        event_type: e.event_type,
        payload: e.payload,
      });
      return { inserted: true };
    },
    updateEnrollment: async (_i: string, _o: string, patch: Partial<EnrollmentRow>) =>
      void (row = { ...row, ...patch } as EnrollmentRow),
    loadFlowPointerName: async () => "Automação",
    insertDeadInboxItem: async () => {},
    persistirRespostaFollowup: async () => {},
    loadFatosDaAutomacao: async () => fatos(),
  } as unknown as AdminClient;
  const deps = {
    db,
    clock: () => agora,
    enqueueJob: async () => {},
    efeitos: criarExecutorDeEfeitos(admin, { podeProduzir: async () => true, clock: () => agora }),
  };
  return {
    eventos,
    atual: () => row,
    tick: () => avancarEnrollmentAtivo(deps, row),
    /** O tick caiu antes de gravar o passo: o próximo recebe a linha de antes. */
    repetir: () => avancarEnrollmentAtivo(deps, inicial),
  };
}

describe("rastreio da entrega", () => {
  it("cada envio oficial leva o seu rastreio, sem telefone, e o detalhe guarda a referência", async () => {
    responder = () => Response.json({ messages: [{ id: "wamid.COM_TELEFONE" }] });
    const r = await rodar(acaoCom({ to: [TATI, RITA] }));
    const resultados = r.detalhe.resultados as Array<{ aviso?: string; mensagem?: string }>;
    expect(resultados.map((x) => x.aviso)).toEqual([expect.any(String), expect.any(String)]);
    expect(resultados[0]!.aviso).not.toBe(resultados[1]!.aviso);
    saidas.forEach((s, i) => {
      const rastreio = String(s.corpo.biz_opaque_callback_data);
      expect(rastreio).toContain(resultados[i]!.aviso!);
      expect(rastreio).not.toContain(String(s.corpo.to));
    });
    expect(resultados[0]!.mensagem).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(r.detalhe)).not.toContain("wamid");
  });
});

describe("pelo motor: nunca duas vezes", () => {
  it("a entrega que chega no meio do bloco não repete o envio nem muda o caminho", async () => {
    const m = montarMotor();
    responder = () => {
      m.eventos.push({ node_id: "a", idempotency_key: "aviso_entrega:x:fim", event_type: "aviso_entregue", payload: {} });
      return Response.json({ messages: [{ id: "w" }] });
    };
    await m.tick();
    expect(m.atual().current_node_id).toBe("ok");
    const n = saidas.length;
    await m.repetir();
    expect(saidas).toHaveLength(n);
  });

  it("repetir o passo depois do envio relê o desfecho e não manda de novo", async () => {
    const m = montarMotor();
    await m.tick();
    expect(saidas).toHaveLength(2);
    expect(m.atual().current_node_id).toBe("ok");
    await m.repetir();
    expect(saidas).toHaveLength(2);
  });

  it("interrompido no meio da lista: sai por Erro sem mandar a ninguém de novo", async () => {
    const m = montarMotor({
      antes: [
        { node_id: "a", idempotency_key: "a:1:efeito_inicio", event_type: "effect_started", payload: { tipo: "crm_action" } },
      ],
    });
    await m.tick();
    expect(saidas).toEqual([]);
    expect(m.atual().current_node_id).toBe("falhou");
    const fim = m.eventos.find((e) => e.event_type === "effect_failed");
    expect(fim?.payload?.desfecho).toEqual({ ok: false, erro: "efeito_interrompido" });
  });

  it("lease que não cobre o prazo dos avisos adia, sem marcar início", async () => {
    const m = montarMotor({ leaseMs: PRAZO_DOS_AVISOS_MS + FOLGA_DO_LEASE_HTTP_MS - 1 });
    await m.tick();
    expect(saidas).toEqual([]);
    expect(m.eventos).toEqual([]);
    expect(m.atual().current_node_id).toBe("a");
    expect(m.atual().claimed_until).toBeNull();
  });
});

describe("privacidade", () => {
  it("nem o evento nem o log levam telefone, nome ou texto, mesmo quando a plataforma os devolve no erro", async () => {
    responder = (s) =>
      Response.json(
        { error: { code: 131026, message: `to ${String(s.corpo.to)} ${NOME_DO_LEAD} ${FONE_DO_LEAD}` } },
        { status: 400 },
      );
    const m = montarMotor();
    await m.tick();
    expect(saidas).toHaveLength(2);
    expect(avisos.length).toBeGreaterThan(0);
    const tudo = JSON.stringify(m.eventos) + JSON.stringify(avisos);
    for (const proibido of [NOME_DO_LEAD, "Maria", "35977778888", "35900000002", "35900000004", "Novo lead"]) {
      expect(tudo).not.toContain(proibido);
    }
  });

  it("o histórico diz quantos receberam e por que os outros não", async () => {
    responder = (s) =>
      s.corpo.to === FONE_DA_TATI.slice(1)
        ? Response.json({ error: { code: 131026, message: "x" } }, { status: 400 })
        : Response.json({ messages: [{ id: "w" }] });
    const m = montarMotor();
    await m.tick();
    const fim = m.eventos.find((e) => e.event_type === "effect_done")!;
    const d = descreveEvento(
      { id: "1", node_id: "a", event_type: "effect_done", payload: fim.payload!, created_at: "2026-12-19T12:00:00Z" },
      {},
      "pt-BR",
    );
    expect(d.detalhe).toBe(
      "Avisar atendente no WhatsApp: 1 aceito pelo WhatsApp, 1 não enviado (o WhatsApp recusou o envio do aviso)",
    );
  });
});
