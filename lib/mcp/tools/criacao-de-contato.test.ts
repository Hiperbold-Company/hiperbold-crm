/**
 * `crm_create_contact` — a integração cadastra contato SEM mensagem, SEM negócio
 * e SEM conversa (porte do oficial #6080 e #6101).
 *
 * O handler da rota (`createContactHandler`) e as buscas de deduplicação
 * (`encontrarContatoPorTelefone`, `encontrarContatoPorEmail`) são os DE VERDADE.
 * Só o banco é um dublê em memória, com os dois índices únicos de `contacts`
 * (telefone e e-mail normalizado, por organização, só contato vivo). A leitura
 * da ficha (`getContactHandler`) é dublada por cima do mesmo banco, filtrando
 * pela organização, porque ela lê conversas que este dublê não modela.
 *
 * Casos:
 *  (a) cria UMA linha, na organização do TOKEN, sem abrir conversa nem criar negócio;
 *  (b) duas empresas: o telefone de uma não impede nem vaza para a outra;
 *  (c) deduplica por telefone (inclusive outra grafia) e por e-mail, sem gravar;
 *  (d) contato pessoal existente: responde `ja_existe` sem ficha e sem id (#6101);
 *  (e) corrida (409 do índice): responde `ja_existe`, não lança;
 *  (f) recusas antes da escrita: turno, chave de agente, sem `contacts:write`,
 *      sem telefone nem e-mail;
 *  (g) a criação audita `contact.created` na organização do token;
 *  (h) o Zod recusa telefone fora do formato e descarta `organization_id`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { McpContext } from "@/lib/mcp/types";
import type * as HandlerReal from "@/app/api/v1/contacts/_handler";

const h = vi.hoisted(() => ({
  audit: vi.fn(async (..._a: unknown[]) => undefined),
  linhas: [] as Array<Record<string, unknown>>,
  tabelasTocadas: [] as string[],
  rpcs: [] as string[],
  antesDoInsert: null as null | (() => void),
  fichaFalha: false,
  erroNoMarcador: false,
  insertFalha: false,
}));

vi.mock("@/lib/audit", () => ({
  audit: (...a: unknown[]) => h.audit(...a),
  isServiceRoleConfigured: () => false,
  hashEmail: (e: string) => e,
}));

vi.mock("@/app/api/v1/contacts/_handler", async (original) => {
  const real = await original<typeof HandlerReal>();
  return {
    ...real,
    // A ficha lida do MESMO banco, sempre pela organização do contexto.
    getContactHandler: async (_sb: unknown, ctx: { organization_id: string }, input: { contactId: string }) => {
      if (h.fichaFalha) throw new Error("ficha_nao_abriu");
      const linha = h.linhas.find((l) => l.id === input.contactId && l.organization_id === ctx.organization_id);
      if (!linha) throw new Error("not_found");
      return linha;
    },
  };
});

import { McpAuthError } from "@/lib/mcp/auth";
import { crmCreateContact } from "./contacts";

const ORG_A = "a0000000-0000-4000-8000-00000000000a";
const ORG_B = "b0000000-0000-4000-8000-00000000000b";
const TELEFONE = "+5532984793302";
/** O mesmo número sem o nono dígito: outra grafia que o índice exato não enxerga. */
const TELEFONE_SEM_NONO = "+553284793302";
const EMAIL = "ana@loja.test";

let sequencia = 0;

/** Um builder de consulta em memória: `eq`, `in`, `is`, `limit` e os três finais. */
function consulta(tabela: string) {
  h.tabelasTocadas.push(tabela);
  const filtros: Array<(l: Record<string, unknown>) => boolean> = [];
  let limite: number | null = null;
  let nova: Record<string, unknown> | null = null;
  let colunas = "";
  const dados = () => (tabela === "contacts" ? h.linhas : []);
  const casam = () => {
    const r = dados().filter((l) => filtros.every((f) => f(l)));
    return limite === null ? r : r.slice(0, limite);
  };
  const inserir = () => {
    h.antesDoInsert?.();
    h.antesDoInsert = null;
    if (h.insertFalha) return { data: null, error: { code: "XX000", message: "falha simulada" } };
    const linha = nova!;
    const vivas = h.linhas.filter((l) => l.organization_id === linha.organization_id && !l.is_merged_into);
    if (linha.phone_number && vivas.some((l) => l.phone_number === linha.phone_number)) {
      return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "uniq_contacts_org_phone"' } };
    }
    const emailNormalizado = typeof linha.email === "string" ? linha.email.trim().toLowerCase() : null;
    if (emailNormalizado && vivas.some((l) => l.email_normalized === emailNormalizado)) {
      return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "uniq_contacts_org_email"' } };
    }
    sequencia += 1;
    const gravada = {
      ...linha,
      id: `c0000000-0000-4000-8000-${String(sequencia).padStart(12, "0")}`,
      email_normalized: emailNormalizado,
      is_merged_into: null,
      is_personal: false,
      created_at: "2026-12-21T00:00:00.000Z",
    };
    h.linhas.push(gravada);
    return { data: gravada, error: null };
  };
  const b = {
    select: (c?: string) => {
      colunas = c ?? "";
      return b;
    },
    insert: (linha: Record<string, unknown>) => {
      nova = linha;
      return b;
    },
    eq: (c: string, v: unknown) => {
      filtros.push((l) => l[c] === v);
      return b;
    },
    in: (c: string, vs: unknown[]) => {
      filtros.push((l) => vs.includes(l[c]));
      return b;
    },
    is: (c: string, v: unknown) => {
      filtros.push((l) => (l[c] ?? null) === v);
      return b;
    },
    order: () => b,
    limit: (n: number) => {
      limite = n;
      return b;
    },
    single: async () => (nova ? inserir() : { data: casam()[0] ?? null, error: null }),
    maybeSingle: async () =>
      h.erroNoMarcador && colunas.includes("is_personal")
        ? { data: null, error: { code: "XX000", message: "falha simulada" } }
        : { data: casam()[0] ?? null, error: null },
    then: (resolve: (v: unknown) => unknown) => resolve({ data: casam(), error: null }),
  };
  return b;
}

const banco = {
  from: (tabela: string) => consulta(tabela),
  rpc: (nome: string) => {
    h.rpcs.push(nome);
    return Promise.resolve({ data: null, error: null });
  },
};

function semear(linha: Record<string, unknown>) {
  h.linhas.push({
    is_merged_into: null,
    is_personal: false,
    source: "manual",
    email: null,
    phone_number: null,
    ...linha,
    email_normalized: typeof linha.email === "string" ? linha.email.toLowerCase() : null,
  });
}

/** Token de integração da empresa A, com o escopo fino. O padrão do caso feliz. */
function ctx(extra: Partial<McpContext> = {}): McpContext {
  return {
    organizationId: ORG_A,
    role: "agent",
    actor: { type: "api_token", id: "tok-a", role: "agent" },
    apiTokenId: "tok-a",
    tokenScopes: ["mcp:read", "mcp:write", "contacts:write"],
    requestId: "req-1",
    supabase: banco as never,
    ...extra,
  } as McpContext;
}

type Resposta = { criado: boolean; motivo?: string; contato?: { id: string; phone_number?: string | null }; mensagem?: string };

async function criar(entrada: Record<string, unknown>, contexto = ctx()): Promise<Resposta> {
  return (await crmCreateContact.handler(entrada as never, contexto)) as Resposta;
}

beforeEach(() => {
  h.linhas.length = 0;
  h.tabelasTocadas.length = 0;
  h.rpcs.length = 0;
  h.antesDoInsert = null;
  h.fichaFalha = false;
  h.erroNoMarcador = false;
  h.insertFalha = false;
  h.audit.mockClear();
});

describe("crm_create_contact — criação", () => {
  it("(a) cria UMA linha na empresa do token, sem conversa e sem negócio", async () => {
    const r = await criar({ name: "Ana", phone_number: TELEFONE, source: "erp" });

    expect(r.criado).toBe(true);
    expect(Object.keys(r).sort()).toEqual(["contato", "criado"]);
    expect(h.linhas).toHaveLength(1);
    expect(h.linhas[0]).toMatchObject({ organization_id: ORG_A, name: "Ana", phone_number: TELEFONE, source: "erp" });
    expect(r.contato?.id).toBe(h.linhas[0]!.id);
    // Nenhuma conversa, sessão de canal ou negócio foi sequer lido: a porta
    // `integracao` não abre conversa e o handler não cria negócio.
    expect(h.tabelasTocadas).not.toContain("conversations");
    expect(h.tabelasTocadas).not.toContain("channel_sessions");
    expect(h.tabelasTocadas).not.toContain("crm_leads");
    expect(h.rpcs).toEqual(["emit_event"]);
  });

  it("sem source, a origem fica gravada como mcp (não finge que foi manual)", async () => {
    await criar({ name: "Ana", email: EMAIL });
    expect(h.linhas[0]).toMatchObject({ email: EMAIL, source: "mcp", phone_number: null });
  });

  it("(g) a criação audita contact.created na empresa do token", async () => {
    await criar({ name: "Ana", phone_number: TELEFONE });
    const chamadas = h.audit.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]).toMatchObject({
      action: "contact.created",
      organizationId: ORG_A,
      resourceType: "contact",
      resourceId: h.linhas[0]!.id,
      actorApiTokenId: "tok-a",
    });
  });

  it("o banco falhou no insert: responde com o request_id em vez de só dizer que não deu", async () => {
    h.insertFalha = true;
    const r = await criar({ name: "Ana", phone_number: TELEFONE });
    expect(r).toMatchObject({ criado: false, motivo: "internal_error" });
    expect(r.mensagem).toContain("request_id req-1");
    expect(r.mensagem).not.toContain("falha simulada");
  });

  it("declara escrita, papel agent e escopo mcp:write", () => {
    expect(crmCreateContact.category).toBe("write");
    expect(crmCreateContact.requiresRole).toBe("agent");
    expect(crmCreateContact.requiresScope).toBe("mcp:write");
  });
});

describe("crm_create_contact — isolamento entre empresas", () => {
  it("(b) o telefone cadastrado na empresa B não impede nem vaza para a empresa A", async () => {
    semear({ id: "cb000000-0000-4000-8000-000000000001", organization_id: ORG_B, name: "Bia", phone_number: TELEFONE });

    const r = await criar({ name: "Ana", phone_number: TELEFONE });

    expect(r.criado).toBe(true);
    expect(JSON.stringify(r)).not.toContain("cb000000-0000-4000-8000-000000000001");
    expect(h.linhas.filter((l) => l.organization_id === ORG_A)).toHaveLength(1);
    // A linha da empresa B continua intacta e sozinha na empresa dela.
    expect(h.linhas.filter((l) => l.organization_id === ORG_B)).toHaveLength(1);
  });

  it("(b) o mesmo telefone pela chave da empresa B devolve o contato DELA", async () => {
    semear({ id: "ca000000-0000-4000-8000-000000000001", organization_id: ORG_A, name: "Ana", phone_number: TELEFONE });
    semear({ id: "cb000000-0000-4000-8000-000000000001", organization_id: ORG_B, name: "Bia", phone_number: TELEFONE });

    const r = await criar({ name: "Outra", phone_number: TELEFONE }, ctx({ organizationId: ORG_B, apiTokenId: "tok-b" }));

    expect(r).toMatchObject({ criado: false, motivo: "ja_existe", contato: { id: "cb000000-0000-4000-8000-000000000001" } });
    expect(JSON.stringify(r)).not.toContain("ca000000-0000-4000-8000-000000000001");
    expect(h.linhas).toHaveLength(2);
  });

  it("(h) organization_id no argumento não muda a empresa: o Zod o descarta e o handler usa a do token", async () => {
    const entrada = z.object(crmCreateContact.inputSchema).parse({
      name: "Ana",
      phone_number: TELEFONE,
      organization_id: ORG_B,
    });
    expect(entrada).not.toHaveProperty("organization_id");

    // Mesmo que um chamador passe o campo direto ao handler, ele é ignorado.
    await criar({ name: "Ana", phone_number: TELEFONE, organization_id: ORG_B });
    expect(h.linhas).toHaveLength(1);
    expect(h.linhas[0]!.organization_id).toBe(ORG_A);
  });
});

describe("crm_create_contact — deduplicação", () => {
  it("(c) telefone já cadastrado em OUTRA grafia: devolve o existente e não grava", async () => {
    semear({ id: "ca000000-0000-4000-8000-000000000001", organization_id: ORG_A, name: "Ana", phone_number: TELEFONE_SEM_NONO });

    const r = await criar({ name: "Ana Paula", phone_number: TELEFONE });

    expect(r).toMatchObject({ criado: false, motivo: "ja_existe", contato: { id: "ca000000-0000-4000-8000-000000000001" } });
    expect(h.linhas).toHaveLength(1);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("(c) e-mail já cadastrado com outra caixa: devolve o existente e não grava", async () => {
    semear({ id: "ca000000-0000-4000-8000-000000000002", organization_id: ORG_A, name: "Ana", email: "Ana@Loja.TEST" });

    const r = await criar({ name: "Ana", email: EMAIL });

    expect(r).toMatchObject({ criado: false, motivo: "ja_existe", contato: { id: "ca000000-0000-4000-8000-000000000002" } });
    expect(h.linhas).toHaveLength(1);
  });

  /** A resposta de `ja_existe` quando nada pode ser devolvido: a referência das recusas fechadas. */
  async function respostaGenerica(): Promise<Resposta> {
    h.linhas.length = 0;
    semear({ id: "ca000000-0000-4000-8000-0000000000aa", organization_id: ORG_A, name: "X", phone_number: TELEFONE, is_personal: true });
    const r = await criar({ name: "Ana", phone_number: TELEFONE });
    h.linhas.length = 0;
    return r;
  }

  it("(d) existente marcado como pessoal: a MESMA resposta genérica, sem ficha e sem id (#6101)", async () => {
    const generica = await respostaGenerica();
    expect(generica).toEqual({ criado: false, motivo: "ja_existe", mensagem: expect.any(String) });
    expect(generica.mensagem).not.toMatch(/pessoal/i);

    semear({
      id: "ca000000-0000-4000-8000-000000000003",
      organization_id: ORG_A,
      name: "Mãe do dono",
      phone_number: TELEFONE,
      is_personal: true,
    });
    const r = await criar({ name: "Ana", phone_number: TELEFONE });

    expect(r).toEqual(generica);
    const texto = JSON.stringify(r);
    expect(texto).not.toContain("ca000000-0000-4000-8000-000000000003");
    expect(texto).not.toContain("Mãe do dono");
    expect(h.linhas).toHaveLength(1);
  });

  it("(d) falha fechada: pessoal com a ficha que não abre também não devolve o id", async () => {
    const generica = await respostaGenerica();
    h.fichaFalha = true;
    semear({ id: "ca000000-0000-4000-8000-000000000005", organization_id: ORG_A, name: "Ana", phone_number: TELEFONE, is_personal: true });

    const r = await criar({ name: "Ana", phone_number: TELEFONE });

    expect(r).toEqual(generica);
    expect(JSON.stringify(r)).not.toContain("ca000000-0000-4000-8000-000000000005");
  });

  it("(d) falha fechada: se o marcador de pessoal não pode ser lido, nem o id sai", async () => {
    const generica = await respostaGenerica();
    h.erroNoMarcador = true;
    semear({ id: "ca000000-0000-4000-8000-000000000006", organization_id: ORG_A, name: "Ana", phone_number: TELEFONE });

    const r = await criar({ name: "Ana", phone_number: TELEFONE });

    expect(r).toEqual(generica);
    expect(JSON.stringify(r)).not.toContain("ca000000-0000-4000-8000-000000000006");
  });

  it("não pessoal com a ficha que não abre devolve só o id (o marcador já foi conferido)", async () => {
    h.fichaFalha = true;
    semear({ id: "ca000000-0000-4000-8000-000000000007", organization_id: ORG_A, name: "Ana", phone_number: TELEFONE });

    const r = await criar({ name: "Ana", phone_number: TELEFONE });

    expect(r).toMatchObject({ criado: false, motivo: "ja_existe", contato: { id: "ca000000-0000-4000-8000-000000000007" } });
    expect(Object.keys(r.contato ?? {})).toEqual(["id"]);
  });

  it("token sem mcp:read nem contacts:read recebe só o id, sem a ficha", async () => {
    semear({ id: "ca000000-0000-4000-8000-000000000008", organization_id: ORG_A, name: "Ana Souza", phone_number: TELEFONE, email: EMAIL });

    const r = await criar({ name: "Ana", phone_number: TELEFONE }, ctx({ tokenScopes: ["mcp:write", "contacts:write"] }));

    expect(r).toMatchObject({ criado: false, motivo: "ja_existe", contato: { id: "ca000000-0000-4000-8000-000000000008" } });
    expect(Object.keys(r.contato ?? {})).toEqual(["id"]);
    expect(JSON.stringify(r)).not.toContain("Ana Souza");
    expect(JSON.stringify(r)).not.toContain(EMAIL);

    // Controle: com contacts:read a ficha vem.
    const comLeitura = await criar(
      { name: "Ana", phone_number: TELEFONE },
      ctx({ tokenScopes: ["mcp:write", "contacts:write", "contacts:read"] }),
    );
    expect(comLeitura.contato).toMatchObject({ id: "ca000000-0000-4000-8000-000000000008", phone_number: TELEFONE });
  });

  it("(e) corrida: outro cadastro entra antes do INSERT — o 409 vira ja_existe, sem lançar", async () => {
    h.antesDoInsert = () =>
      semear({ id: "ca000000-0000-4000-8000-000000000004", organization_id: ORG_A, name: "Ana", phone_number: TELEFONE });

    const r = await criar({ name: "Ana", phone_number: TELEFONE });

    expect(r).toMatchObject({ criado: false, motivo: "ja_existe", contato: { id: "ca000000-0000-4000-8000-000000000004" } });
    expect(h.linhas).toHaveLength(1);
  });
});

describe("crm_create_contact — recusas antes da escrita", () => {
  it("(f) com contato do turno, cadastrar um terceiro é fora_da_conversa", async () => {
    const r = await criar({ name: "Ana", phone_number: TELEFONE }, ctx({ contatoDoTurno: "cd000000-0000-4000-8000-000000000001" }));
    expect(r).toMatchObject({ criado: false, motivo: "fora_da_conversa" });
    expect(h.linhas).toHaveLength(0);
  });

  it("(f) chave de agente de IA não cadastra, mesmo com contacts:write", async () => {
    const r = await criar(
      { name: "Ana", phone_number: TELEFONE },
      ctx({ actor: { type: "ai_agent", id: "run-1", role: "ai_operator" } as McpContext["actor"] }),
    );
    expect(r).toMatchObject({ criado: false, motivo: "so_para_integracao" });
    expect(h.linhas).toHaveLength(0);
  });

  it("(f) token sem contacts:write: erro de autorização 403, como o ensureScope — mcp:write sozinho não basta", async () => {
    const erro = await criar({ name: "Ana", phone_number: TELEFONE }, ctx({ tokenScopes: ["mcp:write"] })).then(
      () => null,
      (e: unknown) => e,
    );
    expect(erro).toBeInstanceOf(McpAuthError);
    expect(erro).toMatchObject({ httpStatus: 403, mcpCode: -32002 });
    expect((erro as Error).message).toMatch(/contacts:write/);
    expect(h.linhas).toHaveLength(0);
  });

  it("(f) sem escopos no contexto (o turno do agente nunca os tem): o mesmo 403", async () => {
    await expect(criar({ name: "Ana", phone_number: TELEFONE }, ctx({ tokenScopes: undefined }))).rejects.toBeInstanceOf(
      McpAuthError,
    );
    expect(h.linhas).toHaveLength(0);
  });

  it("(f) sem telefone e sem e-mail recusa sem tocar no banco", async () => {
    const r = await criar({ name: "Ana" });
    expect(r).toMatchObject({ criado: false, motivo: "sem_identificacao" });
    expect(h.tabelasTocadas).toEqual([]);
  });

  it("(h) o Zod recusa telefone fora do formato internacional e nome vazio", () => {
    const schema = z.object(crmCreateContact.inputSchema);
    expect(schema.safeParse({ name: "Ana", phone_number: "32 98479-3302" }).success).toBe(false);
    expect(schema.safeParse({ name: "  ", email: EMAIL }).success).toBe(false);
    expect(schema.safeParse({ name: "Ana", email: "não é e-mail" }).success).toBe(false);
  });
});

describe("crm_create_contact — o que vai para a auditoria", () => {
  it("nome, telefone e e-mail não entram no log; a origem fica", () => {
    const redigido = crmCreateContact.redigirParaAuditoria?.({
      name: "Maria da Silva",
      phone_number: TELEFONE,
      email: EMAIL,
      source: "erp",
    });

    const serializado = JSON.stringify(redigido ?? {});
    expect(serializado).not.toContain("Maria");
    expect(serializado).not.toContain(TELEFONE);
    expect(serializado).not.toContain(EMAIL);
    expect(redigido).toEqual({ name: "[redigido]", phone_number: "[redigido]", email: "[redigido]", source: "erp" });
  });

  it("campo ausente continua ausente (não inventa chave)", () => {
    expect(crmCreateContact.redigirParaAuditoria?.({ name: "Ana", email: EMAIL })).toEqual({
      name: "[redigido]",
      email: "[redigido]",
    });
  });
});
