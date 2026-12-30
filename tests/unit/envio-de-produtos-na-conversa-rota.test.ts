/**
 * POST /api/v1/conversations/[id]/produtos.
 *
 * Dublados: a sessão, o banco e o `sendMessageHandler` (a porta do canal). A idempotência, a escolha e
 * a cópia das fotos, a legenda e o texto rodam de verdade. O que decide é o que CHEGOU ao handler.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const banco = vi.hoisted(() => ({ sessao: {} as unknown, admin: {} as unknown }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => true }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => banco.sessao) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => banco.admin) }));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: vi.fn() }));

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { ApiError } from "@/lib/api/types";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { resolverPermissoes } from "@/lib/permissoes/resolver";
import { sendMessageSchema } from "@/lib/schemas";
import type { ResultadoDoEnvioDeProdutos } from "@/lib/schemas/envio-de-produtos";

import { POST } from "@/app/api/v1/conversations/[id]/produtos/route";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const OUTRA_ORG = "aaaaaaaa-0000-4000-8000-000000000002";
const USUARIO = "99999999-0000-4000-8000-000000000001";
const CONVERSA = "cccccccc-0000-4000-8000-000000000001";
const CONVERSA_DE_OUTRO = "cccccccc-0000-4000-8000-000000000002";
const CANAL = "dddddddd-0000-4000-8000-000000000001";
const P1 = "bbbbbbbb-0000-4000-8000-000000000001";
const P2 = "bbbbbbbb-0000-4000-8000-000000000002";
const P3 = "bbbbbbbb-0000-4000-8000-000000000003";
const ALHEIO = "bbbbbbbb-0000-4000-8000-000000000009";
const CHAVE = "eeeeeeee-0000-4000-8000-000000000001";
const foto = (org: string, produto: string, n: number) =>
  `${org}/${produto}/1111111${n}-2222-4333-8444-555555555555.jpg`;
const copia = (n: number) => `${ORG}/${CONVERSA}/catalogo-1111111${n}-2222-4333-8444-555555555555.jpg`;

type Linha = Record<string, unknown>;
let tabelas: Record<string, Linha[]>;
let copias: Array<[string, string]>;
let copiaFalha: (origem: string) => boolean;

/** Banco em memória que filtra de verdade. `visivel` faz o papel da RLS da sessão. */
function cliente(visivel: (tabela: string, l: Linha) => boolean = () => true) {
  const from = (tabela: string) => {
    const filtros: Array<(l: Linha) => boolean> = [];
    let patch: Linha | null = null;
    let nova: Linha | null = null;
    const executar = () => {
      const linhas = (tabelas[tabela] ??= []);
      if (nova) {
        const n = nova;
        nova = null;
        if (linhas.some((l) => l.key === n.key && l.endpoint === n.endpoint && l.organization_id === n.organization_id)) {
          return { data: null, error: { code: "23505", message: "duplicada" } };
        }
        linhas.push({ id: `linha-${linhas.length}`, ...n });
        return { data: null, error: null };
      }
      const achadas = linhas.filter((l) => visivel(tabela, l) && filtros.every((f) => f(l)));
      if (patch) for (const l of achadas) Object.assign(l, patch);
      return { data: achadas, error: null };
    };
    const c: Record<string, unknown> = {};
    const filtro = (f: (l: Linha) => boolean) => (filtros.push(f), c);
    c.select = () => c;
    c.eq = (col: string, v: unknown) => filtro((l) => l[col] === v);
    c.in = (col: string, v: unknown[]) => filtro((l) => v.includes(l[col]));
    c.gt = (col: string, v: string) => filtro((l) => String(l[col]) > v);
    c.insert = (l: Linha) => ((nova = l), c);
    c.update = (l: Linha) => ((patch = l), c);
    c.maybeSingle = async () => {
      const r = executar();
      return { data: r.data?.[0] ?? null, error: r.error };
    };
    c.then = (certo: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
      Promise.resolve(executar()).then(certo, erro);
    return c;
  };
  return {
    from,
    storage: {
      from: () => ({
        copy: async (origem: string, destino: string) => {
          if (copiaFalha(origem)) return { data: null, error: { message: "indisponível" } };
          copias.push([origem, destino]);
          return { data: {}, error: null };
        },
      }),
    },
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: { user_metadata: { full_name: "Pessoa Teste" } } }, error: null }),
      },
    },
  };
}

const produto = (id: string, extra: Linha = {}): Linha => ({
  id,
  organization_id: ORG,
  nome: `Produto ${id.slice(-1)}`,
  codigo: `COD-${id.slice(-1)}`,
  descricao: "Descrição curta",
  preco_cents: 1000,
  moeda: "BRL",
  origem: "manual",
  ativo: true,
  fotos: [foto(ORG, id, Number(id.slice(-1)))],
  ...extra,
});

const enviar = vi.mocked(sendMessageHandler);
/** A linha que o handler devolve. */
const linha = (input: Linha, extra: Linha): never =>
  ({
    organization_id: ORG,
    conversation_id: CONVERSA,
    direction: "outbound",
    sent_via: "user",
    sent_by_user_id: USUARIO,
    type: input.type,
    body: input.body ?? null,
    media_storage_path: input.media_storage_path ?? null,
    error_code: null,
    metadata: {},
    ...extra,
  }) as never;
const devolve = (extra: Linha) => async (_s: unknown, _c: unknown, input: unknown) => linha(input as Linha, extra);
/** Falha que certamente não chegou ao cliente: a URL da foto nem foi assinada. */
const falhaSegura = devolve({ status: "failed", error_code: "storage_sign_failed" });
/** O canal não respondeu: pode ter chegado. */
const semResposta = devolve({ status: "failed", error_code: "uazapi_send_failed" });
const mensagensEnviadas = () => enviar.mock.calls.map((c) => c[2]);
const idsInternos = () => enviar.mock.calls.map((c) => c[1].internalMessageId);

async function pedir(corpo: unknown, opts: { conversa?: string; chave?: string | null } = {}) {
  const chave = opts.chave === undefined ? CHAVE : opts.chave;
  const conversa = opts.conversa ?? CONVERSA;
  const res = await POST(
    new NextRequest(`http://localhost/api/v1/conversations/${conversa}/produtos`, {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json", ...(chave ? { "Idempotency-Key": chave } : {}) },
    }),
    { params: Promise.resolve({ id: conversa }) },
  );
  const json = (await res.json()) as { data: ResultadoDoEnvioDeProdutos; error?: { code: string; message: string } };
  return { status: res.status, data: json.data, codigo: json.error?.code, mensagem: json.error?.message };
}

beforeEach(() => {
  vi.clearAllMocks();
  copias = [];
  copiaFalha = () => false;
  tabelas = {
    organizations: [{ id: ORG, settings: {}, timezone: "America/Sao_Paulo" }],
    conversations: [
      { id: CONVERSA, organization_id: ORG, channel_session_id: CANAL, channel_sessions: { provider: "uazapi" } },
      { id: CONVERSA_DE_OUTRO, organization_id: ORG, channel_session_id: CANAL, channel_sessions: { provider: "uazapi" } },
    ],
    // Sem pausa entre mensagens: o teste não espera o relógio.
    channel_knobs: [{ organization_id: ORG, channel_session_id: CANAL, throttle_ms: 0, jitter_max_ms: 0, warmup_daily_caps: null }],
    catalog_products: [
      produto(P1),
      produto(P2),
      produto(P3),
      produto(ALHEIO, { organization_id: OUTRA_ORG, fotos: [foto(OUTRA_ORG, ALHEIO, 9)] }),
    ],
    idempotency_keys: [],
  };
  // A sessão não enxerga a conversa do colega; o cliente de serviço enxerga tudo.
  banco.sessao = cliente((tabela, l) => !(tabela === "conversations" && l.id === CONVERSA_DE_OUTRO));
  banco.admin = cliente();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USUARIO, idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent", permissoes: resolverPermissoes(undefined) },
  } as never);
  enviar.mockImplementation(devolve({ status: "sent" }));
});

describe("o que sai", () => {
  it("um produto: a capa com o texto de legenda, copiada para a pasta da conversa", async () => {
    tabelas.catalog_products![0]!.fotos = [foto(ORG, P1, 1), foto(ORG, P1, 5)];
    const r = await pedir({ product_ids: [P1], quantidade: 2, fotos: "capa" });

    expect(r.status).toBe(201);
    expect(copias).toEqual([[foto(ORG, P1, 1), copia(1)]]);
    const [m] = mensagensEnviadas();
    expect(mensagensEnviadas()).toHaveLength(1);
    expect(m).toMatchObject({ conversation_id: CONVERSA, type: "image", media_storage_path: copia(1), media_mime: "image/jpeg" });
    expect(m!.body).toContain("*Produto 1* (COD-1)");
    expect(m!.body).toContain("Quantidade: 2");
    expect(r.data.produtos[0]).toMatchObject({ situacao: "enviado", fotos_previstas: 1, fotos_enviadas: 1 });
  });

  it("todas as fotos: a legenda só na primeira", async () => {
    tabelas.catalog_products![0]!.fotos = [foto(ORG, P1, 1), foto(ORG, P1, 5)];
    await pedir({ product_ids: [P1], fotos: "todas" });
    expect(mensagensEnviadas().map((m) => [m.media_storage_path, Boolean(m.body)])).toEqual([
      [copia(1), true],
      [copia(5), false],
    ]);
  });

  it("vários: a capa de cada um, na ordem escolhida", async () => {
    const r = await pedir({ product_ids: [P2, P1], fotos: "capa" });
    expect(mensagensEnviadas().map((m) => m.media_storage_path)).toEqual([copia(2), copia(1)]);
    expect(r.data.produtos.map((p) => p.situacao)).toEqual(["enviado", "enviado"]);
  });

  it("legenda longa: o texto vai antes e a foto depois, sem legenda", async () => {
    Object.assign(tabelas.catalog_products![0]!, { origem: "whatsapp", descricao: "x".repeat(1100) });
    await pedir({ product_ids: [P1], fotos: "capa" });
    const [texto, imagem] = mensagensEnviadas();
    expect(texto).toMatchObject({ type: "text" });
    expect(texto!.body).toContain("x".repeat(1100));
    expect(imagem).toMatchObject({ type: "image", media_storage_path: copia(1) });
    expect(imagem!.body).toBeUndefined();
  });

  it("a assinatura do atendente desconta do teto da legenda", async () => {
    // "*Produto 1*\nPreço: ..." + 990 caracteres cabe em 1024 sozinho, e não cabe com "*Pessoa Teste*\n".
    Object.assign(tabelas.catalog_products![0]!, { origem: "whatsapp", descricao: "x".repeat(985) });
    await pedir({ product_ids: [P1], fotos: "capa" });
    expect(mensagensEnviadas()).toHaveLength(1);
    expect(mensagensEnviadas()[0]!.body!.length).toBeGreaterThan(1024 - "*Pessoa Teste*\n".length);

    enviar.mockClear();
    tabelas.organizations![0]!.settings = { assinatura_mensagens: { humanos: true } };
    await pedir({ product_ids: [P1], fotos: "capa" }, { chave: "eeeeeeee-0000-4000-8000-000000000002" });
    expect(mensagensEnviadas().map((m) => m.type)).toEqual(["text", "image"]);
  });

  it("produto sem foto vai só com o texto", async () => {
    tabelas.catalog_products![0]!.fotos = [];
    const r = await pedir({ product_ids: [P1], fotos: "capa" });
    expect(mensagensEnviadas().map((m) => m.type)).toEqual(["text"]);
    expect(r.data.produtos[0]).toMatchObject({ situacao: "enviado", fotos_previstas: 0 });
  });

  it("foto que não copia: o texto sai e a resposta diz que faltou", async () => {
    copiaFalha = () => true;
    const r = await pedir({ product_ids: [P1], fotos: "capa" });
    expect(mensagensEnviadas().map((m) => m.type)).toEqual(["text"]);
    expect(r.data.produtos[0]).toMatchObject({ situacao: "enviado", fotos_previstas: 1, fotos_enviadas: 0 });
  });
});

describe("isolamento e acesso", () => {
  it("produto de outra organização: 422 e nada sai, nem os que são desta", async () => {
    const r = await pedir({ product_ids: [P1, ALHEIO], fotos: "capa" });
    expect([r.status, r.codigo]).toEqual([422, "produto_nao_encontrado"]);
    expect(enviar).not.toHaveBeenCalled();
    expect(copias).toEqual([]);
  });

  it("produto desativado: 422", async () => {
    tabelas.catalog_products![0]!.ativo = false;
    expect((await pedir({ product_ids: [P1], fotos: "capa" })).status).toBe(422);
    expect(enviar).not.toHaveBeenCalled();
  });

  it("caminho de foto de outra organização gravado no produto não é copiado", async () => {
    tabelas.catalog_products![0]!.fotos = [foto(OUTRA_ORG, ALHEIO, 9), foto(OUTRA_ORG, P1, 9)];
    await pedir({ product_ids: [P1], fotos: "todas" });
    expect(copias).toEqual([]);
    expect(mensagensEnviadas().map((m) => m.type)).toEqual(["text"]);
  });

  it("conversa que a sessão não enxerga: 404, sem copiar nem enviar", async () => {
    const r = await pedir({ product_ids: [P1], fotos: "capa" }, { conversa: CONVERSA_DE_OUTRO });
    expect(r.status).toBe(404);
    expect(copias).toEqual([]);
    expect(enviar).not.toHaveBeenCalled();
  });

  it("sem a permissão de responder no chat: 403", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: USUARIO, idioma: "pt-BR" },
      org: { orgId: ORG, role: "agent", permissoes: resolverPermissoes({ "chat.responder": ["manager"] }) },
    } as never);
    expect((await pedir({ product_ids: [P1], fotos: "capa" })).status).toBe(403);
    expect(enviar).not.toHaveBeenCalled();
  });

  it.each([
    ["lista vazia", { product_ids: [], fotos: "capa" }],
    ["repetido", { product_ids: [P1, P1], fotos: "capa" }],
    ["quantidade com vários", { product_ids: [P1, P2], quantidade: 2, fotos: "capa" }],
    ["todas as fotos com vários", { product_ids: [P1, P2], fotos: "todas" }],
    ["texto do cliente", { product_ids: [P1], fotos: "capa", texto: "de graça" }],
  ])("corpo inválido (%s): 422", async (_nome, corpo) => {
    expect((await pedir(corpo)).status).toBe(422);
    expect(enviar).not.toHaveBeenCalled();
  });
});

describe("não manda duas vezes", () => {
  it("sem Idempotency-Key: 400", async () => {
    expect((await pedir({ product_ids: [P1], fotos: "capa" }, { chave: null })).status).toBe(400);
    expect((await pedir({ product_ids: [P1], fotos: "capa" }, { chave: "x" })).status).toBe(400);
    expect(enviar).not.toHaveBeenCalled();
  });

  it("a mesma chave devolve o primeiro resultado sem reenviar", async () => {
    const a = await pedir({ product_ids: [P1, P2], fotos: "capa" });
    const b = await pedir({ product_ids: [P1, P2], fotos: "capa" });
    expect(b).toEqual(a);
    expect(enviar).toHaveBeenCalledTimes(2);
  });

  it("clique duplo ao mesmo tempo: um envia, o outro recebe 409", async () => {
    const rs = await Promise.all([
      pedir({ product_ids: [P1], fotos: "capa" }),
      pedir({ product_ids: [P1], fotos: "capa" }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(enviar).toHaveBeenCalledTimes(1);
  });

  it("o id vem do conteúdo: a capa que não copia na repetição não muda o id das outras mensagens", async () => {
    tabelas.catalog_products![0]!.fotos = [foto(ORG, P1, 1), foto(ORG, P1, 5), foto(ORG, P1, 6)];
    await pedir({ product_ids: [P1], fotos: "todas" });
    const [legenda, , terceira] = idsInternos();
    enviar.mockClear();
    tabelas.idempotency_keys = [];
    copiaFalha = (origem) => origem === foto(ORG, P1, 1);
    await pedir({ product_ids: [P1], fotos: "todas" });
    expect(idsInternos()).toEqual([legenda, terceira]);
  });

  it("a mesma chave com outros produtos: 409", async () => {
    await pedir({ product_ids: [P1], fotos: "capa" });
    const r = await pedir({ product_ids: [P2], fotos: "capa" });
    expect([r.status, r.codigo]).toEqual([409, "idempotency_conflict"]);
    expect(enviar).toHaveBeenCalledTimes(1);
  });

  it("cada mensagem tem id próprio e estável: se o pedido rodar de novo, o handler acha a mesma linha", async () => {
    await pedir({ product_ids: [P1, P2], fotos: "capa" });
    const primeira = idsInternos();
    expect(new Set(primeira).size).toBe(2);
    enviar.mockClear();
    tabelas.idempotency_keys = []; // a reserva venceu
    await pedir({ product_ids: [P1, P2], fotos: "capa" });
    expect(idsInternos()).toEqual(primeira);
    enviar.mockClear();
    await pedir({ product_ids: [P1, P2], fotos: "capa" }, { chave: "eeeeeeee-0000-4000-8000-000000000002" });
    expect(idsInternos()).not.toEqual(primeira);
  });
});

describe("travas da tela de envio, no servidor", () => {
  it("contato bloqueado: 403 com a mensagem do compositor, sem copiar nem enviar", async () => {
    tabelas.conversations![0]!.contacts = { is_blocked: true };
    const r = await pedir({ product_ids: [P1], fotos: "capa" });
    expect([r.status, r.mensagem]).toEqual([403, "Contato bloqueado — envio de mensagens desabilitado."]);
    expect(copias).toEqual([]);
    expect(enviar).not.toHaveBeenCalled();
  });

  it("janela de 24 h fechada na API oficial: 422, sem copiar nem enviar; aberta, sai", async () => {
    const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    Object.assign(tabelas.conversations![0]!, {
      channel_sessions: { provider: "meta_cloud" },
      last_inbound_at: horasAtras(25),
    });
    const r = await pedir({ product_ids: [P1], fotos: "capa" });
    expect([r.status, r.codigo]).toEqual([422, "janela_fechada"]);
    expect(copias).toEqual([]);
    expect(enviar).not.toHaveBeenCalled();

    tabelas.conversations![0]!.last_inbound_at = horasAtras(1);
    expect((await pedir({ product_ids: [P1], fotos: "capa" })).status).toBe(201);
  });

  it("repetir um pedido que já saiu devolve o resultado dele, mesmo com a janela já fechada", async () => {
    const a = await pedir({ product_ids: [P1], fotos: "capa" });
    Object.assign(tabelas.conversations![0]!, { channel_sessions: { provider: "meta_cloud" }, last_inbound_at: null });
    expect(await pedir({ product_ids: [P1], fotos: "capa" })).toEqual(a);
  });

  it("texto acima do teto do envio é cortado: o que chega ao handler passa no sendMessageSchema", async () => {
    Object.assign(tabelas.catalog_products![0]!, { origem: "whatsapp", descricao: "x".repeat(6000) });
    await pedir({ product_ids: [P1], fotos: "capa" });
    expect(mensagensEnviadas().map((m) => m.type)).toEqual(["text", "image"]);
    for (const m of mensagensEnviadas()) expect(sendMessageSchema.safeParse(m).success).toBe(true);
  });
});

describe("falha", () => {
  it("o canal não respondeu: pode ter chegado, e o resto não é tentado", async () => {
    enviar.mockImplementationOnce(semResposta);
    const r = await pedir({ product_ids: [P1, P2], fotos: "capa" });
    expect(r.data.produtos.map((p) => [p.situacao, p.motivo])).toEqual([
      ["incerto", "falha"],
      ["nao_enviado", "interrompido"],
    ]);
  });

  it("na fila com o motivo gravado é fila; sem motivo, ninguém sabe se saiu", async () => {
    enviar.mockImplementationOnce(devolve({ status: "queued", metadata: { queued_reason: "channel_session_not_working" } }));
    const fila = await pedir({ product_ids: [P1], fotos: "capa" });
    expect(fila.data.produtos[0]).toMatchObject({ situacao: "enviado", na_fila: true });
    enviar.mockImplementationOnce(devolve({ status: "queued", updated_at: new Date().toISOString() }));
    const solta = await pedir({ product_ids: [P1], fotos: "capa" }, { chave: "eeeeeeee-0000-4000-8000-000000000002" });
    expect(solta.data.produtos[0]).toMatchObject({ situacao: "incerto", na_fila: false });
  });

  it("no meio: para, conta por produto, e repetir a chave não reenvia o que saiu", async () => {
    enviar
      .mockImplementationOnce(devolve({ status: "sent" }))
      .mockImplementationOnce(falhaSegura);
    const r = await pedir({ product_ids: [P1, P2, P3], fotos: "capa" });
    expect(r.status).toBe(201);
    expect(r.data.produtos.map((p) => [p.product_id, p.situacao, p.motivo])).toEqual([
      [P1, "enviado", null],
      [P2, "nao_enviado", "falha"],
      [P3, "nao_enviado", "interrompido"],
    ]);
    await pedir({ product_ids: [P1, P2, P3], fotos: "capa" });
    expect(enviar).toHaveBeenCalledTimes(2);
  });

  it("exceção depois de já ter saído algo vira resultado, e não erro que solta a chave", async () => {
    enviar
      .mockImplementationOnce(devolve({ status: "sent" }))
      .mockRejectedValueOnce(new ApiError(403, "forbidden", undefined, "r", "Contato bloqueou o atendimento."));
    const r = await pedir({ product_ids: [P1, P2], fotos: "capa" });
    expect(r.status).toBe(201);
    expect(r.data.produtos[1]).toMatchObject({ situacao: "nao_enviado", mensagem: "Contato bloqueou o atendimento." });
    await pedir({ product_ids: [P1, P2], fotos: "capa" });
    expect(enviar).toHaveBeenCalledTimes(2);
  });

  it("texto que saiu e foto que falhou: enviado em parte", async () => {
    tabelas.catalog_products![0]!.fotos = [foto(ORG, P1, 1), foto(ORG, P1, 5)];
    enviar
      .mockImplementationOnce(devolve({ status: "sent" }))
      .mockImplementationOnce(falhaSegura);
    const r = await pedir({ product_ids: [P1], fotos: "todas" });
    expect(r.data.produtos[0]).toMatchObject({ situacao: "parcial", fotos_previstas: 2, fotos_enviadas: 1 });
  });

  it("recusa antes de qualquer mensagem devolve o erro do handler", async () => {
    enviar.mockRejectedValueOnce(new ApiError(403, "forbidden", undefined, "r", "Contato bloqueou o atendimento."));
    const r = await pedir({ product_ids: [P1, P2], fotos: "capa" });
    expect([r.status, r.codigo]).toEqual([403, "forbidden"]);
    expect(enviar).toHaveBeenCalledTimes(1);
  });
});
