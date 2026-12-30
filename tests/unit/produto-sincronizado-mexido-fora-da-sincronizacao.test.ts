// @vitest-environment node
/**
 * O produto que vem do WhatsApp ou do feed e é mexido por OUTRO caminho (planilha, tela) continua
 * sendo da sincronização: ela o encontra na rodada seguinte e repõe as fotos dela. As rotas e o
 * planejador são os de verdade; de fora ficam a sessão, o download e o bucket.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BancoEmMemoria } from "@/tests/helpers/banco-em-memoria";
import { lojaEmMemoria, ORG, produtoGravado } from "@/tests/unit/helpers/loja-do-whatsapp";

const estado = vi.hoisted(() => ({ banco: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.banco }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => estado.banco }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    user: { id: "u", idioma: "pt-BR" },
    org: { orgId: "22222222-2222-4222-8222-222222222222", role: "manager" },
  })),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/billing/assinatura/modo-leitura", () => ({ contaEmModoLeitura: vi.fn(async () => false) }));
vi.mock("@/lib/catalogo/fotos-no-bucket", () => ({ apagarDoBucket: vi.fn(async () => undefined) }));
vi.mock("@/lib/catalogo/fotos-por-url", () => ({
  guardarFotosPorUrl: vi.fn(async (p: { urls: string[] }) => ({ ok: true, caminhos: p.urls.map((_, i) => `planilha-${i}.jpg`) })),
}));

import { PUT } from "@/app/api/v1/products/[id]/fotos/route";
import { POST as importar } from "@/app/api/v1/products/import/route";
import { planejarRodada } from "@/lib/catalogo/feed";
import { lerProdutosDoFeed } from "@/lib/catalogo/produtos-do-feed";

const FOTOS = ["a.jpg", "b.jpg"];
const DAS_FOTOS = { whatsapp: ["whatsapp:a", "whatsapp:b"], feed: ["https://loja.example/a.jpg", "https://loja.example/b.jpg"] };
const produto = () => (estado.banco as BancoEmMemoria).tabelas.catalog_products![0]!;

async function rodadaSeguinte(origem: "whatsapp" | "feed") {
  const lidos = await lerProdutosDoFeed(estado.banco as never, ORG, origem);
  if (!lidos.ok) throw new Error(lidos.erro);
  const item = { id: "1", nome: "Produto 1", preco_cents: "1000", fotos: DAS_FOTOS[origem] };
  return planejarRodada([item], { existentes: lidos.produtos, origem });
}

async function planilha(conteudo: string) {
  const form = new FormData();
  form.set("file", new File([conteudo], "catalogo.csv", { type: "text/csv" }));
  const res = await importar(new NextRequest("http://localhost/api/v1/products/import", { method: "POST", body: form }));
  expect(res.status).toBe(200);
}

describe.each(["whatsapp", "feed"] as const)("produto de origem %s", (origem) => {
  beforeEach(() => {
    estado.banco = lojaEmMemoria({
      produtos: [produtoGravado("1", { origem, moeda: "USD", fotos: FOTOS, fotos_origem: DAS_FOTOS[origem] })],
    });
  });

  it("controle: sem ninguém mexer, a rodada não muda nada", async () => {
    expect(await rodadaSeguinte(origem)).toMatchObject({ inalterados: 1, criar: [], atualizar: [] });
  });

  it("a planilha não troca a origem nem a moeda, e a rodada seguinte o encontra", async () => {
    await planilha("codigo,nome,preco\n1,Nome da planilha,99\n2,Produto novo,5\n");
    expect(produto()).toMatchObject({ nome: "Nome da planilha", origem, moeda: "USD", fotos_origem: DAS_FOTOS[origem] });
    expect((estado.banco as BancoEmMemoria).tabelas.catalog_products![1]).toMatchObject({ codigo: "2", origem: "planilha", moeda: "BRL" });
    const plano = await rodadaSeguinte(origem);
    expect(plano.criar).toEqual([]);
    expect(plano.atualizar[0]!.mudou).toEqual(["nome", "preco_cents"]);
  });

  it("fotos trocadas pela planilha, na mesma quantidade, são repostas", async () => {
    await planilha("codigo,nome,preco,foto\n1,Produto 1,10,https://outra.example/1.jpg|https://outra.example/2.jpg\n");
    expect(produto().fotos).toEqual(["planilha-0.jpg", "planilha-1.jpg"]);
    expect((await rodadaSeguinte(origem)).atualizar[0]!.mudou).toEqual(["fotos"]);
  });

  it("fotos reordenadas na tela são repostas", async () => {
    produto().id = "33333333-3333-4333-8333-333333333333";
    const res = await PUT(
      new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify({ fotos: ["b.jpg", "a.jpg"] }) }),
      { params: Promise.resolve({ id: String(produto().id) }) },
    );
    expect(res.status).toBe(200);
    expect(produto().fotos).toEqual(["b.jpg", "a.jpg"]);
    expect((await rodadaSeguinte(origem)).atualizar[0]!.mudou).toEqual(["fotos"]);
  });
});
