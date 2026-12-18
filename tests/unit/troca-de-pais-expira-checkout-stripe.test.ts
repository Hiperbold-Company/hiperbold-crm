/**
 * 1268 (D-254): a Checkout Session da Stripe segue pagável por 31 a 41 min, e a trava de troca de gateway a
 * conta (`checkout_stripe_aberto`). Trocar o país com ela aberta expira a sessão NA STRIPE
 * (`POST /v1/checkout/sessions/{id}/expire`) e só então relê a trava; sessão já paga, falha da Stripe, modo de
 * chave diferente ou chave ausente recusam a troca. Sem isso: checkout aberto (US), país trocado para BR, Pix do
 * Asaas pago e a Stripe concluída em outra aba (cobrança em dobro).
 *
 * A régua do banco (a trava conta a sessão viva e ignora a expirada) é provada no invariante
 * `tests/invariants/checkout-stripe-na-trava.test.ts`. Aqui o dublê do Supabase devolve o que o banco diria, o
 * cliente HTTP da Stripe é o REAL com o fetch dublado, e o que se testa é a decisão da porta.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(),
  resolveActiveOrg: vi.fn(),
  mfaEmDivida: vi.fn(async () => false),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { criarClienteStripePlanos } from "@/lib/billing/stripe/cliente";
import {
  ERRO_PAIS_COM_ASSINATURA_VIVA,
  ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO,
  recusaDaTrocaDePais,
} from "@/lib/organizacao/configuracao";

const ORG = "22222222-2222-4222-8222-222222222222";
const SESSAO = "cs_test_b4C5d6";
const CHAVE = "sk_test_0123456789abcdef";

interface Banco {
  country: string;
  /** Sessões abertas, como `fn_billing_stripe_sessoes_checkout_abertas` devolveria. */
  abertas: Array<{ stripe_session_id: string; modo: string }>;
  /** Outro impedimento, além da sessão (assinatura viva, período pago, pedido do Asaas). */
  outro: string | null;
}

let banco: Banco;
let rpcs: string[];

/** O banco dublado: a trava devolve `checkout_stripe_aberto` só enquanto há sessão aberta e nada mais impede. */
function adminFalso() {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { country: banco.country }, error: null }) }),
      }),
    }),
    rpc: async (nome: string, args: Record<string, unknown>) => {
      rpcs.push(nome);
      if (nome === "fn_billing_impedimento_de_troca_de_gateway") {
        return { data: banco.outro ?? (banco.abertas.length > 0 ? "checkout_stripe_aberto" : null), error: null };
      }
      if (nome === "fn_billing_stripe_sessoes_checkout_abertas") return { data: banco.abertas, error: null };
      if (nome === "fn_billing_stripe_marcar_sessao_concluida") {
        banco.abertas = banco.abertas.filter((s) => s.stripe_session_id !== args.p_sessao);
        banco.outro = "checkout_stripe_pago";
        return { data: true, error: null };
      }
      if (nome === "fn_billing_stripe_encerrar_sessao_checkout") {
        banco.abertas = banco.abertas.filter((s) => s.stripe_session_id !== args.p_sessao);
        return { data: true, error: null };
      }
      return { data: null, error: { code: "42883" } };
    },
  };
}

function resposta(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
}

/** A Stripe dublada no fetch; `responder` decide cada chamada. */
function stripe(responder: (url: string, metodo: string) => Response) {
  const chamadas: Array<{ url: string; metodo: string }> = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const metodo = String(init.method);
    chamadas.push({ url, metodo });
    return responder(url, metodo);
  }) as unknown as typeof globalThis.fetch;
  return { chamadas, dep: { cliente: criarClienteStripePlanos({ chave: CHAVE, fetch }), modo: "teste" as const } };
}

beforeEach(() => {
  rpcs = [];
  banco = { country: "US", abertas: [{ stripe_session_id: SESSAO, modo: "teste" }], outro: null };
});

describe("troca de país com checkout da Stripe aberto (1268, D-254)", () => {
  it("expira a sessão na Stripe, encerra no banco e deixa a troca seguir", async () => {
    const s = stripe(() => resposta(200, { id: SESSAO, status: "expired" }));
    const r = await recusaDaTrocaDePais(adminFalso() as never, ORG, "BR", s.dep);
    expect(r).toBeNull();
    expect(s.chamadas).toEqual([{ url: `https://api.stripe.com/v1/checkout/sessions/${SESSAO}/expire`, metodo: "POST" }]);
    expect(rpcs).toContain("fn_billing_stripe_encerrar_sessao_checkout");
    expect(banco.abertas).toEqual([]);
  });

  it("sessão já paga (a Stripe recusa o expire e a releitura diz complete): recusa como assinatura, marca concluída", async () => {
    const s = stripe((_url, metodo) =>
      metodo === "POST" ? resposta(400, { error: { code: "checkout_session_not_open" } }) : resposta(200, { id: SESSAO, status: "complete" }),
    );
    const r = await recusaDaTrocaDePais(adminFalso() as never, ORG, "BR", s.dep);
    expect(r).toEqual({ ok: false, error: ERRO_PAIS_COM_ASSINATURA_VIVA });
    expect(s.chamadas.map((c) => c.metodo)).toEqual(["POST", "GET"]);
    expect(rpcs).toContain("fn_billing_stripe_marcar_sessao_concluida");
    expect(rpcs).not.toContain("fn_billing_stripe_encerrar_sessao_checkout");
  });

  it("a Stripe fora do ar: recusa com o código próprio do checkout aberto (tentar de novo), não o de assinatura", async () => {
    const s = stripe(() => resposta(503, { error: { type: "api_error" } }));
    const r = await recusaDaTrocaDePais(adminFalso() as never, ORG, "BR", s.dep);
    expect(r).toEqual({ ok: false, error: ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO });
    expect(banco.abertas).toHaveLength(1);
  });

  it("sessão de outro modo de chave, ou chave da Stripe ausente: recusa (checkout aberto) sem chamar a Stripe", async () => {
    banco.abertas = [{ stripe_session_id: SESSAO, modo: "producao" }];
    const s = stripe(() => resposta(200, { id: SESSAO, status: "expired" }));
    expect(await recusaDaTrocaDePais(adminFalso() as never, ORG, "BR", s.dep)).toEqual({ ok: false, error: ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO });
    expect(await recusaDaTrocaDePais(adminFalso() as never, ORG, "BR", null)).toEqual({ ok: false, error: ERRO_PAIS_COM_CHECKOUT_STRIPE_ABERTO });
    expect(s.chamadas).toEqual([]);
  });

  it("outro impedimento (pedido do Asaas em aberto) recusa sem expirar a sessão", async () => {
    banco.outro = "pedido_de_assinatura_aberto";
    const s = stripe(() => resposta(200, { id: SESSAO, status: "expired" }));
    expect(await recusaDaTrocaDePais(adminFalso() as never, ORG, "BR", s.dep)).toEqual({ ok: false, error: ERRO_PAIS_COM_ASSINATURA_VIVA });
    expect(s.chamadas).toEqual([]);
  });

  it("o mesmo país (só o formulário salvando) não toca a Stripe", async () => {
    const s = stripe(() => resposta(200, { id: SESSAO, status: "expired" }));
    expect(await recusaDaTrocaDePais(adminFalso() as never, ORG, "US", s.dep)).toBeNull();
    expect(s.chamadas).toEqual([]);
  });
});
