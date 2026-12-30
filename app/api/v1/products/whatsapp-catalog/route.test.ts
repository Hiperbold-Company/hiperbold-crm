/**
 * POST/DELETE /api/v1/products/whatsapp-catalog — a rota inteira sobre um banco em memória que
 * aplica os filtros. De fora ficam só as fronteiras: a sessão, a leitura do WhatsApp (provada em
 * `lib/channels/catalogo-do-whatsapp.test.ts`), o download das fotos, o Redis e a trava do Postgres.
 */
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Remoto from "@/lib/channels/catalogo-do-whatsapp";
import type { BancoEmMemoria } from "@/tests/helpers/banco-em-memoria";
import {
  CONEXAO,
  CONEXAO_DA_OUTRA,
  CONEXAO_DE_OUTRO_CANAL,
  fonteGravada,
  lojaEmMemoria,
  ORG,
  OUTRA_ORG,
  poolDaTrava,
  produtoDoWhatsApp,
  produtoGravado,
  SEGUNDA_CONEXAO,
  TOKEN,
} from "@/tests/unit/helpers/loja-do-whatsapp";

const estado = vi.hoisted(() => ({
  banco: null as unknown,
  papel: true,
  instalado: true,
  suporteNegado: false,
  limite: true,
  ocupadas: new Set<string>(),
  leitura: vi.fn(),
  fotos: vi.fn(),
  audit: vi.fn(async (_entrada: unknown) => undefined),
  emLeitura: false,
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.banco }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async (minimo: string) =>
    estado.papel && minimo === "manager"
      ? { ok: true, org: { orgId: "22222222-2222-4222-8222-222222222222" }, user: { id: "u", idioma: "pt-BR" } }
      : { ok: false, response: NextResponse.json({ error: { code: "forbidden_role" } }, { status: 403 }) },
  ),
}));
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: vi.fn(async (_db: unknown, modulo: string) => modulo === "catalogo_do_whatsapp" && estado.instalado),
}));
vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: vi.fn(async () => (estado.suporteNegado ? NextResponse.json({}, { status: 403 }) : null)),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: vi.fn(async (_b: string, limit: number) => ({ allowed: estado.limite, count: 1, limit })),
}));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => poolDaTrava(estado.ocupadas) }));
vi.mock("@/lib/billing/assinatura/modo-leitura", () => ({ contaEmModoLeitura: vi.fn(async () => estado.emLeitura) }));
vi.mock("@/lib/audit", () => ({ audit: estado.audit }));
vi.mock("@/lib/channels/catalogo-do-whatsapp", async (original) => ({
  ...(await original<typeof Remoto>()),
  lerCatalogoDoWhatsApp: estado.leitura,
}));
vi.mock("@/lib/catalogo/fotos-por-url", () => ({ guardarFotosPorUrl: estado.fotos }));
vi.mock("@/lib/catalogo/fotos-no-bucket", () => ({ apagarDoBucket: vi.fn(async () => undefined) }));

import { apagarDoBucket } from "@/lib/catalogo/fotos-no-bucket";

import { DELETE, POST } from "./route";

const banco = () => estado.banco as BancoEmMemoria;
const produtos = () => banco().tabelas.catalog_products!;
const fonte = (org = ORG) => banco().tabelas.catalog_whatsapp_sources!.find((f) => f.organization_id === org);
const catalogo = (...itens: unknown[]) => estado.leitura.mockResolvedValue({ ok: true, produtos: itens });

async function pedir(corpo: unknown) {
  const res = await POST(
    new NextRequest("http://localhost/api/v1/products/whatsapp-catalog", {
      method: "POST",
      body: JSON.stringify(corpo),
    }),
  );
  const texto = await res.text();
  expect(texto).not.toContain(TOKEN);
  return { status: res.status, corpo: JSON.parse(texto) as { data?: Record<string, unknown>; error?: { message: string } } };
}
const sincronizar = (id = CONEXAO, numero_conferido?: string) =>
  pedir({ channel_session_id: id, dry_run: false, numero_conferido });

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(estado, { papel: true, instalado: true, suporteNegado: false, limite: true, emLeitura: false, banco: lojaEmMemoria() });
  estado.ocupadas.clear();
  estado.fotos.mockImplementation(async (p: { orgId: string; produtoId: string; urls: string[]; nomear: (u: string) => string }) => ({
    ok: true,
    caminhos: p.urls.map((u) => `${p.orgId}/${p.produtoId}/${p.nomear(u)}.jpg`),
  }));
});

describe("guardas", () => {
  it.each([
    ["módulo não instalado", { instalado: false }, 404],
    ["abaixo de gerente", { papel: false }, 403],
    ["suporte só leitura", { suporteNegado: true }, 403],
    ["limite por hora", { limite: false }, 429],
  ])("%s: nada é lido nem escrito", async (_nome, mudanca, status) => {
    Object.assign(estado, mudanca);
    expect((await sincronizar()).status).toBe(status);
    expect(estado.leitura).not.toHaveBeenCalled();
    expect(fonte()).toBeUndefined();
  });

  it("empresa parada: 404", async () => {
    banco().tabelas.organizations![0]!.status = "suspended";
    expect((await sincronizar()).status).toBe(404);
  });

  it.each([
    ["de outra empresa", CONEXAO_DA_OUTRA],
    ["de outro canal", CONEXAO_DE_OUTRO_CANAL],
    ["inexistente", "44444444-4444-4444-8444-444444444449"],
  ])("conexão %s é recusada sem chamar o WhatsApp", async (_nome, id) => {
    const r = await pedir({ channel_session_id: id, dry_run: false, organization_id: OUTRA_ORG });
    expect(r.status).toBe(422);
    expect(r.corpo.error!.message).toContain("não existe mais");
    expect(estado.leitura).not.toHaveBeenCalled();
  });

  it("conexão arquivada ou desconectada é recusada com o motivo", async () => {
    const [primeira, segunda] = banco().tabelas.channel_sessions!;
    primeira!.archived_at = "2026-12-01";
    segunda!.status = "STOPPED";
    expect((await sincronizar()).corpo.error!.message).toContain("não existe mais");
    expect((await sincronizar(SEGUNDA_CONEXAO)).corpo.error!.message).toContain("desconectado");
  });
});

describe("conferir", () => {
  it("é o padrão, mostra o que mudaria e não escreve nada", async () => {
    estado.banco = lojaEmMemoria({ produtos: [produtoGravado("2")] });
    const antes = structuredClone(banco().tabelas);
    catalogo(produtoDoWhatsApp("1"), produtoDoWhatsApp("3", { currency: "USD" }));
    const r = await pedir({ channel_session_id: CONEXAO });
    expect(r.corpo.data).toMatchObject({
      aplicado: false,
      recusa: null,
      resumo: { criar: 1, desativar: 1, erros: 1 },
      erros: [{ nome: "Produto 3" }],
    });
    expect(banco().tabelas).toEqual(antes);
    expect(estado.fotos).not.toHaveBeenCalled();
  });
});

describe("sincronizar", () => {
  it("cria com a origem, o id como código, as fotos pela identidade, e liga a fonte", async () => {
    catalogo(
      produtoDoWhatsApp("1", {
        price: "78900000",
        description: "Linha um\nLinha dois",
        media: { images: [{ id: "f1", original_image_url: "https://media.example/1.jpg?assinatura=a" }] },
      }),
    );
    expect((await sincronizar()).corpo.data).toMatchObject({ aplicado: true, resumo: { criados: 1, adiados: 0 } });
    expect(produtos()[0]).toMatchObject({
      organization_id: ORG,
      origem: "whatsapp",
      codigo: "1",
      id_externo: "1",
      preco_cents: 7_890_000,
      tipo_de_preco: "fixo",
      descricao: "Linha um\nLinha dois",
      controla_estoque: false,
      fotos_origem: ["whatsapp:f1"],
    });
    expect(estado.fotos.mock.calls[0]![0].urls).toEqual(["https://media.example/1.jpg?assinatura=a"]);
    expect(fonte()).toMatchObject({ channel_session_id: CONEXAO, ativo: true, falhas_seguidas: 0 });
    expect(estado.audit).toHaveBeenCalledOnce();
  });

  it("segunda rodada igual, com a assinatura das fotos trocada, não baixa nem muda nada", async () => {
    const item = (assinatura: string) =>
      produtoDoWhatsApp("1", { media: { images: [{ id: "f1", original_image_url: `https://media.example/1.jpg?a=${assinatura}` }] } });
    catalogo(item("a"));
    await sincronizar();
    const antes = structuredClone(produtos());
    estado.fotos.mockClear();
    catalogo(item("b"));
    expect((await sincronizar()).corpo.data).toMatchObject({ resumo: { criados: 0, atualizados: 0, inalterados: 1 } });
    expect(estado.fotos).not.toHaveBeenCalled();
    expect(produtos()).toEqual(antes);
  });

  it("só mexe nos produtos do WhatsApp desta empresa", async () => {
    const alheios = [
      produtoGravado("7", { id: "do-feed", origem: "feed" }),
      produtoGravado("8", { id: "manual", origem: "manual", id_externo: null }),
      produtoGravado("9", { id: "da-outra", organization_id: OUTRA_ORG }),
    ];
    estado.banco = lojaEmMemoria({
      produtos: [produtoGravado("1"), produtoGravado("2"), ...structuredClone(alheios)],
      fontes: [fonteGravada()],
    });
    catalogo(produtoDoWhatsApp("1"));
    expect((await sincronizar()).corpo.data).toMatchObject({ resumo: { desativados: 1, inalterados: 1 } });
    expect(produtos().find((p) => p.id === "linha-2")!.ativo).toBe(false);
    expect(produtos().slice(2)).toEqual(alheios);
  });

  it("trocar de número desativa os produtos do anterior, sem apagar, e a fonte passa ao novo", async () => {
    const antigos = Array.from({ length: 12 }, (_, i) => produtoGravado(`${50 + i}`));
    estado.banco = lojaEmMemoria({ produtos: antigos, fontes: [fonteGravada({ ativo: false })] });
    catalogo(produtoDoWhatsApp("1"));
    const antes = structuredClone(banco().tabelas);
    const semConferir = await sincronizar(SEGUNDA_CONEXAO);
    expect(semConferir.status).toBe(422);
    expect(semConferir.corpo.error!.message).toContain("confira antes");
    expect(banco().tabelas).toEqual(antes);

    const { numero } = (await pedir({ channel_session_id: SEGUNDA_CONEXAO })).corpo.data!;
    expect((await sincronizar(SEGUNDA_CONEXAO, numero as string)).corpo.data).toMatchObject({
      resumo: { criados: 1, desativados: 12 },
    });
    expect(produtos()).toHaveLength(13);
    expect(produtos().filter((p) => p.ativo).map((p) => p.id_externo)).toEqual(["1"]);
    expect(fonte()).toMatchObject({ channel_session_id: SEGUNDA_CONEXAO, ativo: true });
  });

  it.each([
    ["leitura que falhou", { ok: false, motivo: "a leitura do catálogo não terminou — nada foi alterado" }],
    ["lista vazia", { ok: true, produtos: [] }],
    ["mais da metade sairia", { ok: true, produtos: [produtoDoWhatsApp("50")] }],
  ])("%s: 422 e nada muda", async (_nome, leitura) => {
    estado.banco = lojaEmMemoria({
      produtos: Array.from({ length: 12 }, (_, i) => produtoGravado(`${50 + i}`)),
      fontes: [fonteGravada()],
    });
    const antes = structuredClone(banco().tabelas);
    estado.leitura.mockResolvedValue(leitura);
    expect((await sincronizar()).status).toBe(422);
    expect(banco().tabelas).toEqual(antes);
  });

  it("o que passa do teto de fotos fica adiado, e a volta seguinte termina", async () => {
    const itens = Array.from({ length: 12 }, (_, i) =>
      produtoDoWhatsApp(`${10 + i}`, {
        media: {
          images: Array.from({ length: 8 }, (_, f) => ({ id: `${i}-${f}`, original_image_url: `https://media.example/${i}/${f}` })),
        },
      }),
    );
    catalogo(...itens);
    expect((await sincronizar()).corpo.data).toMatchObject({ resumo: { criados: 10, adiados: 2 } });
    const segunda = await pedir({ channel_session_id: CONEXAO, dry_run: false, continuacao: true });
    expect(segunda.corpo.data).toMatchObject({ resumo: { criados: 2, adiados: 0, inalterados: 10 } });
    // O que fica na tela é a sincronização inteira, e a leitura seguinte recomeça a conta.
    expect(fonte()!.ultimo_resumo).toMatchObject({ criados: 12, adiados: 0 });
    await sincronizar();
    expect(fonte()!.ultimo_resumo).toMatchObject({ criados: 0, inalterados: 12 });
  });

  it("com o cron no meio de uma rodada: 409 e nada muda", async () => {
    estado.ocupadas.add(`catalog-whatsapp-sync:${ORG}`);
    catalogo(produtoDoWhatsApp("1"));
    expect((await sincronizar()).status).toBe(409);
    expect(produtos()).toEqual([]);
  });

  it("o acerto resolve o aviso da Central, só o desta empresa", async () => {
    const aviso = (id: string, organization_id: string) => ({ id, organization_id, ref_kind: "catalog_whatsapp_source", status: "open" });
    estado.banco = lojaEmMemoria({ avisos: [aviso("a", ORG), aviso("b", OUTRA_ORG)] });
    catalogo(produtoDoWhatsApp("1"));
    await sincronizar();
    expect(banco().tabelas.agent_inbox_items!.map((a) => a.status)).toEqual(["resolved", "open"]);
  });
});

describe("a mesma conexão em outro número", () => {
  const com = (numero_lido: string) => {
    estado.banco = lojaEmMemoria({
      produtos: Array.from({ length: 12 }, (_, i) => produtoGravado(`${50 + i}`)),
      fontes: [fonteGravada({ numero_lido })],
    });
    banco().tabelas.channel_sessions![0]!.phone_number = "+5535999990000";
    catalogo(produtoDoWhatsApp("1"));
  };

  it("exige conferir, e o número conferido tem de ser o de agora", async () => {
    com("5535988880000");
    const antes = structuredClone(banco().tabelas);
    for (const conferido of [undefined, "5535988880000"]) {
      const r = await sincronizar(CONEXAO, conferido);
      expect(r.status).toBe(422);
      expect(r.corpo.error!.message).toContain("o número desta conexão mudou");
    }
    expect(banco().tabelas).toEqual(antes);
    const previa = (await pedir({ channel_session_id: CONEXAO })).corpo.data!;
    expect(previa).toMatchObject({ numero: "5535999990000", troca_de_numero: true, recusa: null });
    expect((await sincronizar(CONEXAO, "5535999990000")).status).toBe(200);
    expect(fonte()).toMatchObject({ numero_lido: "5535999990000" });
  });

  it("com e sem o nono dígito é o mesmo número: não é troca, e a trava da metade vale", async () => {
    com("553599990000");
    const r = await sincronizar();
    expect(r.status).toBe(422);
    expect(r.corpo.error!.message).toContain("mais da metade");
  });
});

describe("limites", () => {
  it("a 4ª rodada ao mesmo tempo espera, e a vaga volta quando uma termina", async () => {
    let soltar!: () => void;
    const parada = new Promise<void>((r) => (soltar = r));
    estado.leitura.mockImplementation(async () => {
      await parada;
      return { ok: true, produtos: [produtoDoWhatsApp("1")] };
    });
    const tres = [1, 2, 3].map(() => pedir({ channel_session_id: CONEXAO }));
    await vi.waitFor(() => expect(estado.leitura).toHaveBeenCalledTimes(3));
    const quarta = await pedir({ channel_session_id: CONEXAO });
    expect(quarta.status).toBe(429);
    expect(quarta.corpo.error!.message).toContain("em instantes");
    soltar();
    expect((await Promise.all(tres)).map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await pedir({ channel_session_id: CONEXAO })).status).toBe(200);
  });

  it("conta suspensa por falta de pagamento confere, mas não sincroniza", async () => {
    estado.emLeitura = true;
    catalogo(produtoDoWhatsApp("1"));
    expect((await sincronizar()).status).toBe(402);
    expect(produtos()).toEqual([]);
    expect((await pedir({ channel_session_id: CONEXAO })).status).toBe(200);
  });
});

describe("item que não dá certo", () => {
  const comFotos = (id: string) =>
    produtoDoWhatsApp(id, {
      media: { images: Array.from({ length: 5 }, (_, f) => ({ id: `${id}-${f}`, original_image_url: `https://media.example/${id}/${f}` })) },
    });

  it("código já usado por outro produto é recusado sem baixar foto, já no Conferir", async () => {
    estado.banco = lojaEmMemoria({ produtos: [produtoGravado("1", { id: "manual", origem: "manual", id_externo: null })] });
    catalogo(comFotos("1"), comFotos("2"));
    const previa = (await pedir({ channel_session_id: CONEXAO })).corpo.data!;
    expect(previa).toMatchObject({ resumo: { criar: 1, erros: 1 }, erros: [{ nome: "Produto 1" }] });
    expect((await sincronizar()).corpo.data).toMatchObject({ resumo: { criados: 1, erros: 1 } });
    expect(estado.fotos).toHaveBeenCalledOnce();
  });

  it("quem falhou devolve as fotos ao orçamento e vai para o fim na rodada seguinte", async () => {
    const quebrados = new Set(Array.from({ length: 10 }, (_, i) => `${10 + i}`));
    estado.fotos.mockImplementation(async (p: { orgId: string; produtoId: string; urls: string[]; nomear: (u: string) => string }) =>
      quebrados.has(p.urls[0]!.split("/")[3]!)
        ? { ok: false, motivo: "não consegui baixar a foto" }
        : { ok: true, caminhos: p.urls.map((u) => `${p.orgId}/${p.produtoId}/${p.nomear(u)}.jpg`) },
    );
    catalogo(...[...quebrados].map(comFotos), comFotos("90"));
    expect((await sincronizar()).corpo.data).toMatchObject({ resumo: { criados: 1, erros: 10, adiados: 0 } });

    catalogo(...[...quebrados].map(comFotos), comFotos("90"), comFotos("91"));
    estado.fotos.mockClear();
    await sincronizar();
    expect(estado.fotos.mock.calls[0]![0].urls[0]).toContain("/91/");
  });

  it("produto que mudou de dono no meio da rodada conta como falha e guarda as fotos antigas", async () => {
    estado.banco = lojaEmMemoria({ produtos: [produtoGravado("1", { fotos: ["antiga.jpg"], fotos_origem: ["whatsapp:x"] })], fontes: [fonteGravada()] });
    catalogo(comFotos("1"));
    estado.fotos.mockImplementation(async (p: { urls: string[] }) => {
      produtos()[0]!.origem = "manual";
      return { ok: true, caminhos: p.urls.map((_, i) => `nova-${i}.jpg`) };
    });
    const r = await sincronizar();
    expect(r.corpo.data).toMatchObject({ resumo: { atualizados: 0, erros: 1 } });
    expect(produtos()[0]!.fotos).toEqual(["antiga.jpg"]);
    expect(vi.mocked(apagarDoBucket).mock.calls.flatMap((c) => c[2])).not.toContain("antiga.jpg");
  });
});

describe("desligar", () => {
  it("desliga só a fonte desta empresa, guarda o número e não muda produto", async () => {
    estado.banco = lojaEmMemoria({
      produtos: [produtoGravado("1")],
      fontes: [fonteGravada({ falhas_seguidas: 4 }), fonteGravada({ organization_id: OUTRA_ORG })],
    });
    expect((await DELETE()).status).toBe(200);
    expect(fonte()).toMatchObject({ ativo: false, falhas_seguidas: 0, channel_session_id: CONEXAO });
    expect(fonte(OUTRA_ORG)!.ativo).toBe(true);
    expect(produtos()[0]!.ativo).toBe(true);
    expect((await DELETE()).status).toBe(404);
  });

  it("abaixo de gerente: 403", async () => {
    estado.papel = false;
    expect((await DELETE()).status).toBe(403);
  });
});
