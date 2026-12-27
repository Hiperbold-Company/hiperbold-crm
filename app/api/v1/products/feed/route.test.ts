import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { MAXIMO_DE_ITENS } from "@/lib/catalogo/feed";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { buscarFeedDaUrl } from "@/lib/catalogo/feed-remoto";
import { createClient } from "@/lib/supabase/server";

/**
 * POST /api/v1/products/feed — a INTERFACE da fonte de catálogo.
 *
 * ─── O que este arquivo prova ───────────────────────────────────────────────
 *
 * `lib/catalogo/feed.test.ts` prova a REGRA (o plano). Aqui se prova o que a
 * regra não pode provar sozinha, e que é onde o defeito mora:
 *
 *  1. `dry_run` NÃO escreve — nem produto, nem fonte. Mock conta ZERO insert,
 *     update, delete e upsert;
 *  2. aplicar DESATIVA, não apaga: o UPDATE com `ativo = false` acontece e não
 *     existe DELETE em lugar nenhum;
 *  3. sem papel `manager` a rota responde 403 e não escreve nada;
 *  4. a organização vem do COOKIE: um `organization_id` no corpo é ignorado.
 *
 * O quarto é a mesma classe de bug que o teste da rota de produto avulso cobra
 * (CLAUDE.md, multi-tenancy): aceitar o escopo do corpo é escrever no catálogo
 * de outra loja com o papel de `manager` da própria.
 */

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";

const estado = vi.hoisted(() => ({
  escritas: [] as { tabela: string; tipo: string; valor: unknown }[],
  /** Os `organization_id` que a rota passou em algum `.eq()`. */
  equais: [] as [string, unknown][],
  produtos: [] as unknown[],
  limiteDaResposta: 1000,
  falhaNaProximaPagina: false,
  /** A chave `catalogo_por_feed` da instalação. */
  moduloLigado: true,
  /** Fork: a empresa da sessão operante (`catalogoPorFeedLigado`). */
  empresaOperante: true,
  /** O balde do rate limit (Redis) estourou para esta organização. */
  limiteEstourado: false,
  baldes: [] as string[],
  /** O que o DELETE de `catalog_feed_sources` devolve (as linhas apagadas). */
  fontesApagadas: [] as unknown[],
}));

/** Cliente de mentira: conta ESCRITAS e devolve as linhas combinadas na leitura. */
function cadeia(tabela: string) {
  const passo: Record<string, unknown> = {};
  let depois: string | undefined;
  const registrar = (tipo: string) => (valor?: unknown) => {
    if (tipo === "insert" || tipo === "update" || tipo === "delete" || tipo === "upsert") {
      estado.escritas.push({ tabela, tipo, valor });
    }
    return passo;
  };
  for (const verbo of ["select", "insert", "update", "delete", "upsert", "in", "order", "limit", "is", "not"]) {
    passo[verbo] = registrar(verbo);
  }
  passo.eq = (coluna: string, valor: unknown) => {
    estado.equais.push([coluna, valor]);
    return passo;
  };
  passo.gt = (_coluna: string, valor: string) => {
    depois = valor;
    return passo;
  };
  passo.single = async () => ({ data: null, error: null });
  passo.maybeSingle = async () => ({ data: null, error: null });
  passo.then = (resolve: (v: unknown) => unknown) => {
    if (tabela === "catalog_feed_sources") {
      return Promise.resolve({ data: estado.fontesApagadas, error: null }).then(resolve);
    }
    if (depois && estado.falhaNaProximaPagina) {
      return Promise.resolve({ data: null, error: { message: "page unavailable" } }).then(resolve);
    }
    const produtos = estado.produtos as { id: string }[];
    const pagina = produtos
      .filter((p) => !depois || p.id > depois)
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, estado.limiteDaResposta);
    return Promise.resolve({ data: pagina, error: null }).then(resolve);
  };
  return passo;
}

const clienteFalso = { from: (tabela: string) => cadeia(tabela) };

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteFalso }));
vi.mock("@/lib/instalacao/modulos", () => ({
  // Pergunta de instalação E de empresa: a rota passou a chamar `moduloLigado`
  // duas vezes (#4871), a segunda com o `orgId` do cookie. Aqui o duplo ignora o
  // terceiro argumento de propósito — os cinco casos da camada por empresa, com a
  // decisão de VERDADE e `organization_modules` falso, ficam em
  // `tests/unit/empresa-desligada-fecha-o-feed-do-catalogo.test.ts`.
  moduloLigado: vi.fn(async (_db: unknown, modulo: string) => modulo === "catalogo_por_feed" && estado.moduloLigado),
}));
// Fork: o portão é `lib/catalogo/modulo-do-feed` (módulo de TABELA + empresa operante, migration 1140).
vi.mock("@/lib/catalogo/modulo-do-feed", () => ({
  catalogoPorFeedInstalado: vi.fn(async () => estado.moduloLigado),
  catalogoPorFeedLigado: vi.fn(async () => estado.moduloLigado && estado.empresaOperante),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
// O contador do rate limit mora no Redis: a fronteira é trocada, a regra da rota não.
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: vi.fn(async (balde: string, limit: number, window_sec: number) => {
    estado.baldes.push(balde);
    return { allowed: !estado.limiteEstourado, count: estado.limiteEstourado ? limit + 1 : 1, limit, window_sec };
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/catalogo/feed-remoto", () => ({ buscarFeedDaUrl: vi.fn() }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: vi.fn(async () => "BRL") }));
vi.mock("@/lib/catalogo/fotos-por-url", () => ({
  guardarFotosPorUrl: vi.fn(async ({ produtoId, urls }: { produtoId: string; urls: string[] }) => ({
    ok: true,
    caminhos: urls.map((url: string, i: number) => `${ORG_ID}/${produtoId}/${i}-${url.split("/").pop()}`),
  })),
}));
vi.mock("@/lib/catalogo/fotos-no-bucket", () => ({ apagarDoBucket: vi.fn(async () => undefined) }));

function pedido(corpo: unknown): NextRequest {
  return new NextRequest("http://localhost/api/v1/products/feed", {
    method: "POST",
    body: JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  });
}

const existente = {
  id: "p-existente",
  id_externo: "SKU-1",
  nome: "Fone Bluetooth",
  descricao: null,
  preco_cents: 100_000,
  fotos: null,
  quantidade: 0,
  controla_estoque: true,
  ativo: true,
};

const ITENS = [
  // existe, preço novo
  { id: "SKU-1", nome: "Fone Bluetooth", preco: "1.200,00" },
  // novo
  { id: "SKU-2", nome: "Carregador turbo", preco: 89.9 },
];

/** O produto que sumiu do feed — precisa ser DESATIVADO, e continuar na tabela. */
const SUMIU = {
  ...existente,
  id: "p-sumiu",
  id_externo: "SKU-9",
  nome: "Capa antiga",
};

beforeEach(() => {
  vi.clearAllMocks();
  estado.escritas = [];
  estado.equais = [];
  estado.produtos = [existente, SUMIU];
  estado.limiteDaResposta = 1000;
  estado.falhaNaProximaPagina = false;
  estado.moduloLigado = true;
  estado.empresaOperante = true;
  estado.limiteEstourado = false;
  estado.baldes = [];
  estado.fontesApagadas = [];
  vi.mocked(createClient).mockResolvedValue(clienteFalso as never);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER_ID, idioma: "pt" },
    org: { orgId: ORG_ID },
  } as never);
  vi.mocked(moedaDaOrganizacao).mockResolvedValue("BRL");
});

describe("POST /api/v1/products/feed — dry_run", () => {
  it.each([1000, 650])("compares products beyond the first %i returned rows", async (limite) => {
    estado.limiteDaResposta = limite;
    const produtos = Array.from({ length: 1002 }, (_, i) => ({
      ...existente,
      id: `p-${String(i).padStart(4, "0")}`,
      id_externo: `SKU-${i}`,
    }));
    estado.produtos = produtos;
    const itens = produtos.slice(0, 1001).map((p, i) => ({
      id: p.id_externo,
      nome: p.nome,
      preco: i === 1000 ? 1200 : 1000,
    }));
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens }));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      data: {
        resumo: { criar: 0, atualizar: 1, desativar: 1 },
        plano: {
          criar: [],
          atualizar: [{ id_externo: "SKU-1000", mudou: ["preco_cents"] }],
          desativar: [{ id_externo: "SKU-1001" }],
        },
      },
    });
    expect(estado.escritas).toEqual([]);
  });

  it("leaves the catalog untouched when the second page fails", async () => {
    estado.limiteDaResposta = 1;
    estado.falhaNaProximaPagina = true;
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: ITENS, dry_run: false }));

    expect(res.status).toBe(500);
    expect(estado.escritas).toEqual([]);
  });

  it("devolve o plano e NÃO escreve nada", async () => {
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: ITENS }));
    const corpo = (await res.json()) as { data: { aplicado: boolean; resumo: Record<string, number> } };

    expect(res.status).toBe(200);
    expect(corpo.data.aplicado).toBe(false);
    expect(corpo.data.resumo).toMatchObject({ criar: 1, atualizar: 1, desativar: 1, inalterados: 0 });
    // A prova do critério: nenhuma escrita de qualquer tipo.
    expect(estado.escritas).toEqual([]);
  });

  it("dry_run com URL também não grava a fonte", async () => {
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    const res = await POST(pedido({ url: "https://revenda.example/feed.json" }));

    expect(res.status).toBe(200);
    expect(estado.escritas).toEqual([]);
  });
});

describe("POST /api/v1/products/feed — aplicar", () => {
  it("writes feed prices already expressed in cents without scaling them again", async () => {
    const { POST } = await import("./route");
    const itens = [
      { id: "SKU-1", nome: "Fone Bluetooth", preco_cents: 8990 },
      { id: "SKU-2", nome: "Carregador turbo", "preco em centavos": 2500 },
    ];

    const res = await POST(pedido({ itens, dry_run: false }));

    expect(res.status).toBe(200);
    expect(estado.escritas).toContainEqual(expect.objectContaining({
      tabela: "catalog_products",
      tipo: "update",
      valor: expect.objectContaining({ preco_cents: 8990 }),
    }));
    expect(estado.escritas).toContainEqual(expect.objectContaining({
      tabela: "catalog_products",
      tipo: "insert",
      valor: expect.objectContaining({ id_externo: "SKU-2", preco_cents: 2500 }),
    }));
  });

  it("rejects a CSV cut inside a quoted field before writing even the complete rows", async () => {
    const { POST } = await import("./route");
    const conteudo = 'id,nome,preco\nSKU-1,Headphones,50\nSKU-2,"Cable';

    const res = await POST(pedido({ formato: "csv", conteudo, dry_run: false }));

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      error: { code: "validation_failed", message: expect.stringContaining("CSV") },
    });
    expect(estado.escritas).toEqual([]);
  });

  it("cria, atualiza e DESATIVA (nunca apaga)", async () => {
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: ITENS, dry_run: false }));
    const corpo = (await res.json()) as { data: { aplicado: boolean; resumo: Record<string, number> } };

    expect(res.status).toBe(200);
    expect(corpo.data.aplicado).toBe(true);
    expect(corpo.data.resumo).toMatchObject({ criados: 1, atualizados: 1, desativados: 1 });

    const inserts = estado.escritas.filter((e) => e.tipo === "insert");
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.valor).toMatchObject({ id_externo: "SKU-2", origem: "feed", organization_id: ORG_ID });

    // O desfecho do que saiu do feed é UPDATE com `ativo = false`…
    const desativacao = estado.escritas.find(
      (e) => e.tipo === "update" && (e.valor as { ativo?: boolean }).ativo === false,
    );
    expect(desativacao).toBeDefined();
    // …e NÃO existe DELETE em lugar nenhum: a linha fica para a conversa e a
    // proposta que apontam para ela.
    expect(estado.escritas.filter((e) => e.tipo === "delete")).toEqual([]);
  });

  it("guarda a fonte quando veio por URL", async () => {
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    const res = await POST(pedido({ url: "https://revenda.example/feed.json", dry_run: false }));

    expect(res.status).toBe(200);
    const upsert = estado.escritas.find((e) => e.tipo === "upsert");
    expect(upsert?.tabela).toBe("catalog_feed_sources");
    expect(upsert?.valor).toMatchObject({ organization_id: ORG_ID, url: "https://revenda.example/feed.json" });
  });

  it("baixa as fotos do feed e grava CAMINHO, não URL", async () => {
    const { POST } = await import("./route");

    await POST(
      pedido({
        dry_run: false,
        itens: [{ id: "SKU-3", nome: "Película", preco: 19.9, fotos: "https://cdn.example/a.jpg|https://cdn.example/b.jpg" }],
      }),
    );

    const insert = estado.escritas.find((e) => e.tipo === "insert");
    const fotos = (insert?.valor as { fotos?: string[] }).fotos ?? [];
    expect(fotos).toHaveLength(2);
    expect(fotos.every((caminho) => caminho.startsWith(`${ORG_ID}/`))).toBe(true);
    expect(fotos.some((caminho) => caminho.startsWith("http"))).toBe(false);
  });
});

describe("POST /api/v1/products/feed — autoridade e escopo", () => {
  it("sem papel `manager` responde 403 e não escreve", async () => {
    const negado = new Response(JSON.stringify({ error: { code: "forbidden_role" } }), { status: 403 });
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: negado,
    } as never);
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: ITENS, dry_run: false }));

    expect(res.status).toBe(403);
    expect(estado.escritas).toEqual([]);
    expect(vi.mocked(requireRole).mock.calls[0]?.[0]).toBe("manager");
  });

  it("a organização vem do COOKIE — o `organization_id` do corpo é ignorado", async () => {
    const { POST } = await import("./route");

    await POST(
      pedido({
        dry_run: false,
        organization_id: "99999999-9999-4999-8999-999999999999",
        itens: [{ id: "SKU-4", nome: "Suporte", preco: 49 }],
      }),
    );

    const escopos = estado.equais.filter(([coluna]) => coluna === "organization_id").map(([, valor]) => valor);
    expect(escopos.length).toBeGreaterThan(0);
    expect(new Set(escopos)).toEqual(new Set([ORG_ID]));
    const insert = estado.escritas.find((e) => e.tipo === "insert");
    expect((insert?.valor as { organization_id?: string }).organization_id).toBe(ORG_ID);
  });
});

describe("POST /api/v1/products/feed — módulo `catalogo_por_feed` desligado (doc 322, A)", () => {
  it("responde 404, não busca a URL, não lê o catálogo e não escreve", async () => {
    estado.moduloLigado = false;
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    const res = await POST(pedido({ url: "https://revenda.example/feed.json", dry_run: false }));

    expect(res.status).toBe(404);
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(vi.mocked(requireRole)).not.toHaveBeenCalled();
    expect(estado.equais).toEqual([]);
    expect(estado.escritas).toEqual([]);
  });

  it("módulo instalado, empresa da sessão PARADA: 404 depois do papel, sem buscar URL nem escrever", async () => {
    estado.empresaOperante = false;
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    const res = await POST(pedido({ url: "https://revenda.example/feed.json", dry_run: false }));

    expect(res.status).toBe(404);
    expect(vi.mocked(requireRole)).toHaveBeenCalled();
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(estado.escritas).toEqual([]);
  });

  it("aplicar pela URL zera a conta de falhas da fonte e resolve o aviso da Central", async () => {
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    await POST(pedido({ url: "https://revenda.example/feed.json", dry_run: false }));

    const upsert = estado.escritas.find((e) => e.tipo === "upsert");
    expect(upsert?.valor).toMatchObject({ falhas_seguidas: 0, ultimo_erro: null });
    const resolvido = estado.escritas.find((e) => e.tabela === "agent_inbox_items" && e.tipo === "update");
    expect(resolvido?.valor).toMatchObject({ status: "resolved" });
  });
});

describe("POST /api/v1/products/feed — o teto proporcional", () => {
  const muitos = () =>
    Array.from({ length: 12 }, (_, i) => ({ ...existente, id: `p-${i}`, id_externo: `SKU-${i}`, nome: `Item ${i}` }));

  it("dry_run devolve a recusa para a tela mostrar", async () => {
    estado.produtos = muitos();
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: [{ id: "SKU-0", nome: "Item 0", preco: "1.000,00" }] }));
    const corpo = (await res.json()) as { data: { recusa: string | null } };

    expect(res.status).toBe(200);
    expect(corpo.data.recusa).toContain("11 de 12");
  });

  it("aplicar a rodada recusada responde 422 e não escreve nada", async () => {
    estado.produtos = muitos();
    const { POST } = await import("./route");

    const res = await POST(pedido({ itens: [{ id: "SKU-0", nome: "Item 0", preco: "1.000,00" }], dry_run: false }));

    expect(res.status).toBe(422);
    expect(estado.escritas).toEqual([]);
  });
});

describe("POST /api/v1/products/feed — tetos da rodada (auditoria de 03/12)", () => {
  it("rate limit por ORGANIZAÇÃO: estourado, 429 com Retry-After, sem buscar URL nem escrever", async () => {
    estado.limiteEstourado = true;
    const { POST } = await import("./route");

    const res = await POST(pedido({ url: "https://revenda.example/feed.json" }));

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3600");
    expect(estado.baldes).toEqual([`catalog-feed:${ORG_ID}`]);
    expect(vi.mocked(buscarFeedDaUrl)).not.toHaveBeenCalled();
    expect(estado.escritas).toEqual([]);
  });

  it("o dry_run também conta no balde (ele também sai para a internet)", async () => {
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    await POST(pedido({ url: "https://revenda.example/feed.json" }));

    expect(estado.baldes).toHaveLength(1);
  });

  it("fonte salva por URL: a auditoria leva o host (nunca a URL inteira) e `fonte_salva`", async () => {
    const { audit } = await import("@/lib/audit");
    vi.mocked(buscarFeedDaUrl).mockResolvedValue({ ok: true, texto: JSON.stringify(ITENS) });
    const { POST } = await import("./route");

    const res = await POST(pedido({ url: "https://revenda.example/feed.json?token=SEGREDO", dry_run: false }));

    expect(res.status).toBe(200);
    const entrada = vi.mocked(audit).mock.calls.at(-1)![0];
    expect(entrada.metadata).toMatchObject({ host: "revenda.example/••••", fonte_salva: true });
    expect(JSON.stringify(entrada)).not.toContain("SEGREDO");
  });

  it("sem fonte salva (conteudo): a auditoria não leva host nem fonte_salva", async () => {
    const { audit } = await import("@/lib/audit");
    const { POST } = await import("./route");

    await POST(pedido({ conteudo: JSON.stringify(ITENS), dry_run: false }));

    const entrada = vi.mocked(audit).mock.calls.at(-1)![0];
    expect(entrada.metadata).not.toHaveProperty("host");
    expect(entrada.metadata).not.toHaveProperty("fonte_salva");
  });

  it("feed por `conteudo` acima do teto de itens é RECUSADO (422), nunca cortado, e nada é escrito", async () => {
    const { POST } = await import("./route");
    const muitos = Array.from({ length: MAXIMO_DE_ITENS + 1 }, (_, i) => ({ id: `SKU-${i}`, nome: "X", preco: 1 }));

    const res = await POST(pedido({ conteudo: JSON.stringify(muitos), dry_run: false }));

    expect(res.status).toBe(422);
    expect(estado.escritas).toEqual([]);
  });
});

function pedidoDelete(corpo?: unknown): NextRequest {
  return new NextRequest("http://localhost/api/v1/products/feed", {
    method: "DELETE",
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo), headers: { "content-type": "application/json" } }),
  });
}

describe("DELETE /api/v1/products/feed — desligar o feed", () => {
  it("gerente apaga a fonte DA PRÓPRIA organização, resolve o aviso e audita só o host", async () => {
    const { audit } = await import("@/lib/audit");
    estado.fontesApagadas = [{ id: "fonte-1", url: "https://loja.example/feed.json?token=SEGREDO" }];
    const { DELETE } = await import("./route");

    const res = await DELETE(pedidoDelete());

    expect(res.status).toBe(200);
    expect(estado.escritas.filter((e) => e.tabela === "catalog_feed_sources")).toEqual([
      { tabela: "catalog_feed_sources", tipo: "delete", valor: undefined },
    ]);
    expect(estado.equais).toContainEqual(["organization_id", ORG_ID]);
    // Nenhum produto muda.
    expect(estado.escritas.filter((e) => e.tabela === "catalog_products")).toEqual([]);
    expect(estado.escritas.some((e) => e.tabela === "agent_inbox_items" && e.tipo === "update")).toBe(true);
    const entrada = vi.mocked(audit).mock.calls[0]![0];
    expect(entrada).toMatchObject({ organizationId: ORG_ID, action: "catalog_feed_source.deleted", resourceId: "fonte-1" });
    expect(JSON.stringify(entrada)).not.toContain("SEGREDO");
  });

  it("sem fonte cadastrada: 404 e nada auditado", async () => {
    const { audit } = await import("@/lib/audit");
    const { DELETE } = await import("./route");

    const res = await DELETE(pedidoDelete());

    expect(res.status).toBe(404);
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });

  it("sem papel `manager` responde 403 e não apaga", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }),
    } as never);
    const { DELETE } = await import("./route");

    const res = await DELETE(pedidoDelete());

    expect(res.status).toBe(403);
    expect(estado.escritas).toEqual([]);
  });

  it("módulo desligado: 404 antes de qualquer escrita", async () => {
    estado.moduloLigado = false;
    const { DELETE } = await import("./route");

    const res = await DELETE(pedidoDelete());

    expect(res.status).toBe(404);
    expect(estado.escritas).toEqual([]);
  });

  it("Zod: corpo com campo (ex.: `organization_id`) é recusado com 422", async () => {
    const { DELETE } = await import("./route");

    const res = await DELETE(pedidoDelete({ organization_id: "outra" }));

    expect(res.status).toBe(422);
    expect(estado.escritas).toEqual([]);
  });
});
