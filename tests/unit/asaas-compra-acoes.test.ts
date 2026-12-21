/**
 * `app/actions/settings/compraDoPlano.ts` (fase F5, Tarefa 15).
 *
 * `iniciarCompra`/`cancelarAssinaturaDoCliente` (`lib/billing/asaas/
 * compra.ts`) já têm a suíte própria (`asaas-compra.test.ts`, Tarefa 14):
 * aqui os dois são DUBLÊS, porque o que este arquivo prova é a CAMADA DA
 * AÇÃO: sessão, papel, as duas chaves da decisão 18, IDOR e auditoria,
 * nunca a lógica de compra em si. Nenhuma chamada real ao Asaas: nem a ação
 * nem os dublês tocam rede (o `fetch` nunca é usado quando `iniciarCompra`/
 * `cancelarAssinaturaDoCliente` estão mockados).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const USER = "11111111-1111-4111-8111-111111111111";
const CHAVE = "44444444-4444-4444-8444-444444444444";

let papel = "admin";
let ehPlatformAdmin = false;
let supportBloqueado = false;
let habilitado = true;
let configValida = true;
let compraLigadaValor = true;
let platformAdminScope: string | null = "full";
let mfaPendente = false;
let pixAtivo = true;
/** 1130: o provedor que o servidor resolve (contrato primeiro, país depois); "erro" simula leitura que falha. */
let provedorDaOrg: "asaas" | "stripe" | "erro" = "asaas";
/** O país da organização, quando o caso precisa de um diferente do padrão do provedor (Stripe: US; Asaas: BR). */
let paisDaOrg: string | null | undefined = undefined;
const provedoresLidos: string[] = [];

const auditadas: Array<Record<string, unknown>> = [];
const chamadasIniciar: Array<Record<string, unknown>> = [];
const chamadasCancelar: Array<{ org: string; actor: string }> = [];
const chamadasRpc: Array<{ nome: string; args: Record<string, unknown> }> = [];
let erroDoMotivo: unknown = null;

let resultadoIniciar: unknown = { tipo: "redirecionar", url: "https://sandbox.asaas.com/i/fake" };
let resultadoCancelar: unknown = { tipo: "ok", cancelAtPeriodEnd: true };

vi.mock("next/headers", () => ({
  headers: async () => new Map<string, string>([["x-request-id", "req-teste"]]),
}));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: Record<string, unknown>) => {
    auditadas.push(e);
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({
  supportWriteError: vi.fn(() => (supportBloqueado ? "bloqueado" : null)),
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({ id: USER, is_platform_admin: ehPlatformAdmin, support: null })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG, name: "Org Teste", role: papel })),
  mfaEmDivida: vi.fn(async () => mfaPendente),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    marca: "admin-falso",
    rpc: async (nome: string, args: Record<string, unknown>) => {
      chamadasRpc.push({ nome, args });
      return { data: "id-do-motivo", error: erroDoMotivo };
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          is: () => ({
            maybeSingle: async () => ({
              data: platformAdminScope ? { scope: platformAdminScope } : null,
              error: null,
            }),
          }),
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/billing/asaas/db-compra-supabase", () => ({ dbCompraSupabase: vi.fn(() => ({ marca: "db-falso" })) }));
vi.mock("@/lib/billing/asaas/cliente", () => ({ criarClienteAsaas: vi.fn(() => ({ marca: "asaas-falso" })) }));
vi.mock("@/lib/billing/asaas/config", () => ({
  configDoAsaas: vi.fn(() => {
    if (!configValida) throw new Error("ASAAS_API_KEY e ASAAS_BASE_URL apontam para ambientes diferentes");
    return {
      habilitado,
      baseUrl: "https://api-sandbox.asaas.com/v3",
      apiKey: "$aact_hmlg_x",
      webhookToken: "t",
      webhookId: "",
      ambiente: "sandbox" as const,
    };
  }),
  compraLigada: vi.fn(async () => compraLigadaValor),
}));
vi.mock("@/lib/billing/stripe/db-supabase", () => ({
  provedorDaOrganizacao: vi.fn(async (_admin: unknown, org: string) => {
    provedoresLidos.push(org);
    if (provedorDaOrg === "erro") throw new Error("ler organizations.country: 500");
    return { provedor: provedorDaOrg, pais: paisDaOrg !== undefined ? paisDaOrg : provedorDaOrg === "stripe" ? "US" : "BR", contrato: null };
  }),
}));
vi.mock("@/lib/billing/asaas/pix", () => ({ pixDisponivel: vi.fn(async () => pixAtivo) }));
vi.mock("@/lib/billing/asaas/compra", () => ({
  iniciarCompra: vi.fn(async (_deps: unknown, entrada: Record<string, unknown>) => {
    chamadasIniciar.push(entrada);
    return resultadoIniciar;
  }),
  cancelarAssinaturaDoCliente: vi.fn(async (_deps: unknown, org: string, actor: string) => {
    chamadasCancelar.push({ org, actor });
    return resultadoCancelar;
  }),
}));

import { cancelarAssinatura, comprarPacote, iniciarAssinatura } from "@/app/actions/settings/compraDoPlano";
import { VERSAO_DOS_TERMOS } from "@/lib/legal/versao-dos-termos";
import { VERSAO_DOS_TERMOS_EM_INGLES } from "@/lib/legal/termos-do-pais";
import { MENSAGEM_ASSINATURA_PELA_STRIPE } from "@/lib/billing/stripe/provedor";

/** O cadastro completo de quem paga: obrigatório em toda compra (só o complemento é opcional). */
const PAGADOR = {
  nome: "Fulano de Tal",
  documento: "111.444.777-35",
  email: "fulano@example.com",
  celular: "11999998888",
  cep: "01310-100",
  rua: "Avenida Paulista",
  numero: "1000",
  bairro: "Bela Vista",
  cidade: "São Paulo",
  uf: "SP",
};

const ENTRADA_ASSINATURA = {
  planCode: "pro",
  ciclo: "monthly" as const,
  metodo: "CREDIT_CARD" as const,
  chave: CHAVE,
  termosVersao: VERSAO_DOS_TERMOS,
  pagador: PAGADOR,
};

/** O cancelamento pede o motivo (migration 0957). */
const CANCELAMENTO = { motivo: "preco", detalhe: "caro demais" };

const ENTRADA_PACOTE = {
  pacote: "mil_tokens",
  metodo: "PIX" as const,
  chave: CHAVE,
  termosVersao: VERSAO_DOS_TERMOS,
  pagador: PAGADOR,
};


beforeEach(() => {
  papel = "admin";
  ehPlatformAdmin = false;
  supportBloqueado = false;
  habilitado = true;
  configValida = true;
  compraLigadaValor = true;
  platformAdminScope = "full";
  mfaPendente = false;
  pixAtivo = true;
  provedorDaOrg = "asaas";
  paisDaOrg = undefined;
  provedoresLidos.length = 0;
  auditadas.length = 0;
  chamadasIniciar.length = 0;
  chamadasCancelar.length = 0;
  chamadasRpc.length = 0;
  erroDoMotivo = null;
  resultadoIniciar = { tipo: "redirecionar", url: "https://sandbox.asaas.com/i/fake" };
  resultadoCancelar = { tipo: "ok", cancelAtPeriodEnd: true };
});

describe("compraDoPlano: só o papel admin da organização compra e cancela (N41)", () => {
  for (const papelSemPoder of ["viewer", "agent", "manager"]) {
    it(`${papelSemPoder} recebe erro e não chama iniciarCompra`, async () => {
      papel = papelSemPoder;
      const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
      expect(r.tipo).toBe("erro");
      expect(chamadasIniciar).toEqual([]);
      expect(auditadas).toEqual([]);
    });

    it(`${papelSemPoder} recebe erro e não chama cancelarAssinaturaDoCliente`, async () => {
      papel = papelSemPoder;
      const r = await cancelarAssinatura(CANCELAMENTO);
      expect(r.tipo).toBe("erro");
      expect(chamadasCancelar).toEqual([]);
    });
  }

  it("platform admin passa mesmo sem papel de admin no tenant", async () => {
    papel = "viewer";
    ehPlatformAdmin = true;
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r.tipo).not.toBe("erro");
    expect(chamadasIniciar.length).toBe(1);
  });

  it("platform admin com escopo diferente de full NÃO bypassa o papel", async () => {
    papel = "viewer";
    ehPlatformAdmin = true;
    platformAdminScope = "support_readonly";
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r.tipo).toBe("erro");
    expect(chamadasIniciar).toEqual([]);
  });

  it("platform admin com MFA em dívida NÃO bypassa o papel", async () => {
    papel = "viewer";
    ehPlatformAdmin = true;
    mfaPendente = true;
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r.tipo).toBe("erro");
    expect(chamadasIniciar).toEqual([]);
  });

  it("admin DO TENANT com fator e sessão sem MFA provada: comprar, cancelar e pacote são recusados (MFA para todo ator)", async () => {
    mfaPendente = true;
    const r1 = await iniciarAssinatura(ENTRADA_ASSINATURA);
    const r2 = await comprarPacote(ENTRADA_PACOTE);
    const r3 = await cancelarAssinatura(CANCELAMENTO);
    for (const r of [r1, r2, r3]) {
      expect(r).toEqual({ tipo: "erro", mensagem: "Confirme a verificação em duas etapas." });
    }
    expect(chamadasIniciar).toEqual([]);
    expect(chamadasCancelar).toEqual([]);
    expect(auditadas).toEqual([]);
  });

  it("admin do tenant SEM dívida de MFA (sem fator, ou com a sessão provada) compra e cancela normalmente", async () => {
    mfaPendente = false;
    expect((await iniciarAssinatura(ENTRADA_ASSINATURA)).tipo).not.toBe("erro");
    expect((await cancelarAssinatura(CANCELAMENTO)).tipo).not.toBe("erro");
    expect(chamadasIniciar.length).toBe(1);
    expect(chamadasCancelar.length).toBe(1);
  });

  it("platform admin sem linha em platform_admins NÃO bypassa o papel", async () => {
    papel = "viewer";
    ehPlatformAdmin = true;
    platformAdminScope = null;
    const r = await cancelarAssinatura(CANCELAMENTO);
    expect(r.tipo).toBe("erro");
    expect(chamadasCancelar).toEqual([]);
  });

  it("sessão de suporte em modo só-leitura/encerrada não compra nem cancela", async () => {
    supportBloqueado = true;
    const r1 = await iniciarAssinatura(ENTRADA_ASSINATURA);
    const r2 = await cancelarAssinatura(CANCELAMENTO);
    expect(r1.tipo).toBe("erro");
    expect(r2.tipo).toBe("erro");
    expect(chamadasIniciar).toEqual([]);
    expect(chamadasCancelar).toEqual([]);
  });
});

describe("compraDoPlano: organização SEMPRE da sessão (IDOR)", () => {
  it("um organizationId injetado na entrada é ignorado: a chamada usa o org da SESSÃO", async () => {
    const entradaComOutraOrg = { ...ENTRADA_ASSINATURA, organizationId: OUTRA_ORG };
    const r = await iniciarAssinatura(entradaComOutraOrg as never);
    expect(r.tipo).not.toBe("erro");
    expect(chamadasIniciar.length).toBe(1);
    expect(chamadasIniciar[0]!.organizationId).toBe(ORG);
    expect(chamadasIniciar[0]!.organizationId).not.toBe(OUTRA_ORG);
  });

  it("o mesmo vale para comprarPacote", async () => {
    const entradaComOutraOrg = { ...ENTRADA_PACOTE, organizationId: OUTRA_ORG };
    await comprarPacote(entradaComOutraOrg as never);
    expect(chamadasIniciar[0]!.organizationId).toBe(ORG);
  });

  it("e para cancelarAssinatura (org e actor vêm da sessão, não de parâmetro)", async () => {
    await cancelarAssinatura(CANCELAMENTO);
    expect(chamadasCancelar).toEqual([{ org: ORG, actor: USER }]);
  });
});

describe("compraDoPlano: as duas chaves da decisão 18 para comprar", () => {
  it("ASAAS_ENABLED desligado: recusa, nunca chama iniciarCompra", async () => {
    habilitado = false;
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r).toEqual({ tipo: "erro", mensagem: expect.stringContaining("suporte") });
    expect(chamadasIniciar).toEqual([]);
  });

  it("compra_pelo_cliente desligado (ASAAS_ENABLED ligado): recusa, nunca chama iniciarCompra", async () => {
    compraLigadaValor = false;
    const r = await comprarPacote(ENTRADA_PACOTE);
    expect(r.tipo).toBe("erro");
    expect(chamadasIniciar).toEqual([]);
  });

  it("as duas ligadas: chama iniciarCompra normalmente", async () => {
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r.tipo).not.toBe("erro");
    expect(chamadasIniciar.length).toBe(1);
  });

  it("ASAAS_ENABLED=true mas configuração incoerente: erro genérico, nunca a mensagem crua da exceção", async () => {
    configValida = false;
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r.tipo).toBe("erro");
    if (r.tipo === "erro") {
      expect(r.mensagem).not.toContain("ASAAS_API_KEY");
      expect(r.mensagem).not.toContain("ambientes diferentes");
    }
    expect(chamadasIniciar).toEqual([]);
  });
});

describe("compraDoPlano: cancelar exige só ASAAS_ENABLED (decisão 18)", () => {
  it("compra_pelo_cliente desligado NÃO bloqueia o cancelamento", async () => {
    compraLigadaValor = false;
    const r = await cancelarAssinatura(CANCELAMENTO);
    expect(r.tipo).toBe("ok");
    expect(chamadasCancelar.length).toBe(1);
  });

  it("ASAAS_ENABLED desligado bloqueia o cancelamento", async () => {
    habilitado = false;
    const r = await cancelarAssinatura(CANCELAMENTO);
    expect(r.tipo).toBe("erro");
    expect(chamadasCancelar).toEqual([]);
  });
});

describe("compraDoPlano: entrada validada por zod", () => {
  it("planCode fora do formato: erro, sem chamar iniciarCompra", async () => {
    const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, planCode: "PLANO INVÁLIDO!" });
    expect(r.tipo).toBe("erro");
    expect(chamadasIniciar).toEqual([]);
  });

  it("ciclo fora do enum: erro", async () => {
    const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, ciclo: "semanal" as never });
    expect(r.tipo).toBe("erro");
    expect(chamadasIniciar).toEqual([]);
  });

  it("chave que não é uuid: erro", async () => {
    const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, chave: "não-é-uuid" });
    expect(r.tipo).toBe("erro");
    expect(chamadasIniciar).toEqual([]);
  });

  it("código de pacote fora do formato: erro", async () => {
    const r = await comprarPacote({ ...ENTRADA_PACOTE, pacote: "Pacote Grande" });
    expect(r.tipo).toBe("erro");
    expect(chamadasIniciar).toEqual([]);
  });
});

describe("compraDoPlano: frase fixa, nunca erro cru", () => {
  it("erro devolvido por iniciarCompra é repassado sem alteração", async () => {
    resultadoIniciar = { tipo: "erro", mensagem: "O preço desta oferta ainda não foi definido." };
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r).toEqual(resultadoIniciar);
  });

  it("dados inválidos nunca expõem o erro do zod, só a frase fixa", async () => {
    const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, chave: "" });
    expect(r.tipo).toBe("erro");
    if (r.tipo === "erro") {
      expect(r.mensagem).not.toContain("ZodError");
      expect(r.mensagem).not.toContain("invalid_string");
    }
  });
});

describe("compraDoPlano: CPF/CNPJ do pagador validado no servidor", () => {
  it.each(["000.000.000-00", "111.444.777-36", "123", "111.444.777-355", "11.222.333/0001-82"])(
    "iniciarAssinatura recusa o documento %s sem chegar à compra",
    async (documento) => {
      const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, pagador: { ...PAGADOR, documento } });
      expect(r.tipo).toBe("erro");
      expect(chamadasIniciar.length).toBe(0);
    },
  );

  it("comprarPacote recusa o CPF inválido sem chegar à compra", async () => {
    const r = await comprarPacote({ ...ENTRADA_PACOTE, pagador: { ...PAGADOR, documento: "000.000.000-00" } });
    expect(r.tipo).toBe("erro");
    expect(chamadasIniciar.length).toBe(0);
  });

  it("aceita CPF e CNPJ válidos, com ou sem máscara", async () => {
    for (const documento of ["111.444.777-35", "11144477735", "11.222.333/0001-81"]) {
      const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, pagador: { ...PAGADOR, documento }, chave: CHAVE });
      expect(r.tipo).not.toBe("erro");
    }
  });
});

describe("compraDoPlano: cadastro completo do pagador exigido no servidor", () => {
  const FRASE = "Preencha os dados de quem paga";

  it("compra sem pagador é recusada com a frase do cadastro, sem chegar à compra", async () => {
    const { pagador: _semPagador, ...semPagador } = ENTRADA_ASSINATURA;
    const r = await iniciarAssinatura(semPagador);
    expect(r).toMatchObject({ tipo: "erro", mensagem: expect.stringContaining(FRASE) });
    expect(chamadasIniciar.length).toBe(0);
  });

  it.each(["email", "celular", "cep", "rua", "numero", "bairro", "cidade", "uf"] as const)(
    "iniciarAssinatura recusa o pagador sem %s",
    async (campo) => {
      const { [campo]: _fora, ...incompleto } = PAGADOR;
      const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, pagador: incompleto as typeof PAGADOR });
      expect(r).toMatchObject({ tipo: "erro", mensagem: expect.stringContaining(FRASE) });
      expect(chamadasIniciar.length).toBe(0);
    },
  );

  it.each([
    ["celular sem DDD", { celular: "99999-8888" }],
    ["CEP com 7 dígitos", { cep: "0131010" }],
    ["UF que não existe", { uf: "XX" }],
    ["e-mail inválido", { email: "fulano" }],
  ])("comprarPacote recusa %s", async (_nome, troca) => {
    const r = await comprarPacote({ ...ENTRADA_PACOTE, pagador: { ...PAGADOR, ...troca } });
    expect(r).toMatchObject({ tipo: "erro", mensagem: expect.stringContaining(FRASE) });
    expect(chamadasIniciar.length).toBe(0);
  });

  it("o pagador chega à compra normalizado: celular e CEP só com dígitos, UF em maiúsculas, complemento vazio fora", async () => {
    await iniciarAssinatura({
      ...ENTRADA_ASSINATURA,
      pagador: { ...PAGADOR, celular: "+55 (11) 99999-8888", cep: "01310-100", uf: "sp", complemento: "  " },
    });
    expect(chamadasIniciar.length).toBe(1);
    const pagador = chamadasIniciar[0]!.pagador as Record<string, unknown>;
    expect(pagador).toMatchObject({ celular: "11999998888", cep: "01310100", uf: "SP" });
    expect(pagador.complemento).toBeUndefined();
  });
});

describe("compraDoPlano: auditoria sem dado sensível", () => {
  it("iniciarAssinatura com pagador audita billing.order_created sem CPF/e-mail/telefone/valor", async () => {
    const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, pagador: PAGADOR });
    expect(r.tipo).not.toBe("erro");
    expect(auditadas.length).toBe(1);
    expect(auditadas[0]!.action).toBe("billing.order_created");
    expect(auditadas[0]!.organizationId).toBe(ORG);
    expect(auditadas[0]!.actorUserId).toBe(USER);

    const metadata = JSON.stringify(auditadas[0]!.metadata);
    expect(metadata).not.toContain(PAGADOR.documento);
    expect(metadata).not.toContain(PAGADOR.email);
    expect(metadata).not.toContain(PAGADOR.celular);
    expect(metadata).not.toContain(PAGADOR.nome);
    expect(metadata).not.toContain("amountCents");
    expect(metadata).not.toContain("amount_cents");
  });

  it("comprarPacote audita billing.order_created com o código do pacote, sem dado do pagador", async () => {
    await comprarPacote({ ...ENTRADA_PACOTE, pagador: PAGADOR });
    expect(auditadas.length).toBe(1);
    expect(auditadas[0]!.action).toBe("billing.order_created");
    const metadata = auditadas[0]!.metadata as Record<string, unknown>;
    expect(metadata.pacote).toBe(ENTRADA_PACOTE.pacote);
    expect(JSON.stringify(metadata)).not.toContain(PAGADOR.documento);
  });

  it("cancelarAssinatura audita billing.subscription_cancel_requested com o motivo, sem o texto livre", async () => {
    await cancelarAssinatura(CANCELAMENTO);
    expect(auditadas.length).toBe(1);
    expect(auditadas[0]!.action).toBe("billing.subscription_cancel_requested");
    expect(auditadas[0]!.metadata).toEqual({ cancel_at_period_end: true, motivo: "preco", com_detalhe: true });
    expect(JSON.stringify(auditadas[0])).not.toContain("caro demais");
  });

  it("cancelarAssinatura grava o motivo do cancelamento (org e ator da sessão) só depois de cancelar", async () => {
    await cancelarAssinatura(CANCELAMENTO);
    expect(chamadasRpc).toEqual([
      {
        nome: "fn_billing_cancelamento_motivo_registrar",
        args: { p_org: ORG, p_actor: USER, p_motivo: "preco", p_detalhe: "caro demais" },
      },
    ]);
  });

  it("sem motivo (ou fora do vocabulário) o cancelamento é recusado antes de qualquer efeito", async () => {
    for (const entrada of [{ motivo: "" }, { motivo: "porque_sim" }, { motivo: "outro", detalhe: "x".repeat(1001) }]) {
      const r = await cancelarAssinatura(entrada);
      expect(r).toEqual({ tipo: "erro", mensagem: "Diga por que está cancelando para continuar." });
    }
    expect(chamadasCancelar).toEqual([]);
    expect(chamadasRpc).toEqual([]);
    expect(auditadas).toEqual([]);
  });

  it("cancelamento com erro não grava motivo", async () => {
    resultadoCancelar = { tipo: "erro", mensagem: "Esta organização não tem uma assinatura Asaas ativa para cancelar." };
    await cancelarAssinatura(CANCELAMENTO);
    expect(chamadasRpc).toEqual([]);
  });

  it("falha ao gravar o motivo não desfaz nem esconde o cancelamento", async () => {
    erroDoMotivo = { code: "XX000", message: "boom" };
    const r = await cancelarAssinatura(CANCELAMENTO);
    expect(r).toEqual({ tipo: "ok", cancelAtPeriodEnd: true });
    expect(auditadas).toHaveLength(1);
  });

  it("nenhuma auditoria quando o resultado é erro (tentativa recusada não vira 'pedido criado')", async () => {
    resultadoIniciar = { tipo: "erro", mensagem: "Este plano não está disponível para compra no momento." };
    await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(auditadas).toEqual([]);

    resultadoCancelar = { tipo: "erro", mensagem: "Esta organização não tem uma assinatura Asaas ativa para cancelar." };
    await cancelarAssinatura(CANCELAMENTO);
    expect(auditadas).toEqual([]);
  });
});

describe("D-133: o servidor recusa a compra sem o aceite da versão vigente dos Termos", () => {
  it("sem versão: pede o aceite e nunca chama iniciarCompra", async () => {
    const { termosVersao: _ignorada, ...semAceite } = ENTRADA_ASSINATURA;
    const r = await iniciarAssinatura(semAceite);
    expect(r).toEqual({ tipo: "erro", mensagem: "Aceite os Termos de Uso para continuar." });
    const p = await comprarPacote({ pacote: "mil_tokens", metodo: "PIX", chave: CHAVE, pagador: PAGADOR });
    expect(p).toEqual({ tipo: "erro", mensagem: "Aceite os Termos de Uso para continuar." });
    expect(chamadasIniciar).toHaveLength(0);
  });

  it("versão velha: pede para recarregar e nunca chama iniciarCompra", async () => {
    const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, termosVersao: "2020-01-01" });
    expect(r.tipo).toBe("erro");
    expect((r as { mensagem: string }).mensagem).toMatch(/atualizados/);
    expect(chamadasIniciar).toHaveLength(0);
  });

  it("versão vigente: a entrada de iniciarCompra leva a versão do SERVIDOR e a auditoria também", async () => {
    await iniciarAssinatura(ENTRADA_ASSINATURA);
    await comprarPacote(ENTRADA_PACOTE);
    expect(chamadasIniciar.map((e) => e.termosVersao)).toEqual([VERSAO_DOS_TERMOS, VERSAO_DOS_TERMOS]);
    expect(auditadas.map((a) => (a.metadata as Record<string, unknown>).termos_versao)).toEqual([VERSAO_DOS_TERMOS, VERSAO_DOS_TERMOS]);
  });

  it("empresa do Brasil não compra com o aceite do texto em inglês", async () => {
    const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, termosVersao: VERSAO_DOS_TERMOS_EM_INGLES });
    const p = await comprarPacote({ ...ENTRADA_PACOTE, termosVersao: VERSAO_DOS_TERMOS_EM_INGLES });
    for (const x of [r, p]) expect((x as { mensagem: string }).mensagem).toMatch(/atualizados/);
    expect(chamadasIniciar).toHaveLength(0);
  });

  it("empresa dos EUA (ainda no Asaas pelo contrato) aceita o texto em inglês, e só ele, e grava essa versão", async () => {
    paisDaOrg = "US";
    const comPortugues = await iniciarAssinatura(ENTRADA_ASSINATURA);
    const pacoteComPortugues = await comprarPacote(ENTRADA_PACOTE);
    for (const x of [comPortugues, pacoteComPortugues]) expect((x as { mensagem: string }).mensagem).toMatch(/atualizados/);
    expect(chamadasIniciar).toHaveLength(0);

    await iniciarAssinatura({ ...ENTRADA_ASSINATURA, termosVersao: VERSAO_DOS_TERMOS_EM_INGLES });
    await comprarPacote({ ...ENTRADA_PACOTE, termosVersao: VERSAO_DOS_TERMOS_EM_INGLES });
    expect(chamadasIniciar.map((e) => e.termosVersao)).toEqual([VERSAO_DOS_TERMOS_EM_INGLES, VERSAO_DOS_TERMOS_EM_INGLES]);
    expect(auditadas.map((a) => (a.metadata as Record<string, unknown>).termos_versao)).toEqual([
      VERSAO_DOS_TERMOS_EM_INGLES,
      VERSAO_DOS_TERMOS_EM_INGLES,
    ]);
  });

  it("pacote: leitura do país que falha recusa, sem comprar", async () => {
    provedorDaOrg = "erro";
    const p = await comprarPacote(ENTRADA_PACOTE);
    expect(p.tipo).toBe("erro");
    expect(chamadasIniciar).toHaveLength(0);
  });
});

describe("compraDoPlano: Pix só com chave Pix ativa na conta Asaas", () => {
  const MENSAGEM = "Pix indisponível no momento. Use o cartão de crédito.";

  it("assinatura no Pix com a conta sem chave ativa é recusada ANTES de criar o pedido", async () => {
    pixAtivo = false;
    const r = await iniciarAssinatura({ ...ENTRADA_ASSINATURA, ciclo: "yearly", metodo: "PIX" });
    expect(r).toEqual({ tipo: "erro", mensagem: MENSAGEM });
    expect(chamadasIniciar).toEqual([]);
    expect(auditadas).toEqual([]);
  });

  it("pacote no Pix com a conta sem chave ativa é recusado ANTES de criar o pedido", async () => {
    pixAtivo = false;
    const r = await comprarPacote(ENTRADA_PACOTE);
    expect(r).toEqual({ tipo: "erro", mensagem: MENSAGEM });
    expect(chamadasIniciar).toEqual([]);
  });

  it("o cartão segue passando quando o Pix está indisponível", async () => {
    pixAtivo = false;
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r.tipo).not.toBe("erro");
    expect(chamadasIniciar.length).toBe(1);
  });

  it("com chave Pix ativa o Pix passa", async () => {
    pixAtivo = true;
    const r = await comprarPacote(ENTRADA_PACOTE);
    expect(r.tipo).not.toBe("erro");
    expect(chamadasIniciar.length).toBe(1);
  });
});

describe("iniciarAssinatura: quem é da Stripe não assina pelo Asaas (1130, achado 1c)", () => {
  it("provedor Stripe: recusa com a mensagem própria, sem chamar iniciarCompra nem auditar pedido", async () => {
    provedorDaOrg = "stripe";
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r).toEqual({ tipo: "erro", mensagem: MENSAGEM_ASSINATURA_PELA_STRIPE });
    expect(provedoresLidos).toEqual([ORG]);
    expect(chamadasIniciar).toHaveLength(0);
    expect(auditadas).toHaveLength(0);
  });

  it("leitura do provedor que falha: recusa, sem iniciarCompra", async () => {
    provedorDaOrg = "erro";
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r.tipo).toBe("erro");
    expect(chamadasIniciar).toHaveLength(0);
  });

  it("provedor Asaas: segue para iniciarCompra com a organização da sessão", async () => {
    const r = await iniciarAssinatura(ENTRADA_ASSINATURA);
    expect(r).toEqual({ tipo: "redirecionar", url: "https://sandbox.asaas.com/i/fake" });
    expect(provedoresLidos).toEqual([ORG]);
    expect(chamadasIniciar).toHaveLength(1);
  });
});
