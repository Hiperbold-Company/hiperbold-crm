import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { registrarTrocaDeComando } from "@/lib/inbox/atividade-de-comando";
import { createAdminClient } from "@/lib/supabase/admin";
import { preencherCarteiraVaziaAoAssumir, preencherCarteiraVaziaPorIntegracao } from "./preenche-ao-assumir";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
// A linha do tempo da conversa é o efeito observado da troca de número (#3732).
vi.mock("@/lib/inbox/atividade-de-comando", () => ({ registrarTrocaDeComando: vi.fn(async () => undefined) }));

const entrada = {
  organizationId: "org-a",
  contactId: "contato-a",
  atorId: "atendente-a",
  requestId: "requisicao",
};

type Contato = {
  carteira_user_id: string | null;
  is_personal: boolean | null;
  is_merged_into: string | null;
};

function bancoComContato(
  contato: Contato | null,
  opcoes: {
    erroDeLeitura?: boolean;
    erroDaFuncao?: boolean;
    /** `settings` da empresa; o padrão é a opção LIGADA. */
    settings?: unknown;
    /** O que `fn_assumir_carteira_vazia` devolve; o padrão é quem assumiu (gravou). */
    gravado?: string | null;
    /** As conversas do contato antes e depois da gravação (foto dos números). */
    conversas?: { antes: unknown[]; depois: unknown[] };
  } = {},
) {
  const filtros: Array<[string, unknown]> = [];
  const maybeSingle = vi.fn(async () =>
    opcoes.erroDeLeitura
      ? { data: null, error: { message: "banco fora" } }
      : { data: contato, error: null },
  );
  const consulta: Record<string, unknown> = {};
  consulta.select = vi.fn(() => consulta);
  consulta.eq = vi.fn((coluna: string, valor: unknown) => {
    filtros.push([coluna, valor]);
    return consulta;
  });
  consulta.maybeSingle = maybeSingle;
  const rpc = vi.fn(async () =>
    opcoes.erroDaFuncao
      ? { data: null, error: { message: "carteira_fora_da_posse" } }
      : { data: opcoes.gravado !== undefined ? opcoes.gravado : entrada.atorId, error: null },
  );
  const settings =
    opcoes.settings !== undefined
      ? opcoes.settings
      : { routing: { claim_fills_empty_carteira: true } };
  const consultaDaEmpresa: Record<string, unknown> = {};
  consultaDaEmpresa.select = vi.fn(() => consultaDaEmpresa);
  consultaDaEmpresa.eq = vi.fn(() => consultaDaEmpresa);
  consultaDaEmpresa.maybeSingle = vi.fn(async () => ({ data: { settings }, error: null }));
  let leiturasDeConversa = 0;
  const consultaDeConversas = () => {
    const fotos = opcoes.conversas ?? { antes: [], depois: [] };
    const q: Record<string, unknown> = {};
    q.select = vi.fn(() => q);
    q.eq = vi.fn(() => q);
    q.then = (ok: (r: unknown) => unknown) => {
      leiturasDeConversa += 1;
      return Promise.resolve(ok({ data: leiturasDeConversa === 1 ? fotos.antes : fotos.depois, error: null }));
    };
    return q;
  };
  const from = vi.fn((tabela: string) =>
    tabela === "organizations" ? consultaDaEmpresa : tabela === "conversations" ? consultaDeConversas() : consulta,
  );
  vi.mocked(createAdminClient).mockReturnValue({ from, rpc } as never);
  return { from, rpc, filtros };
}

const semDono: Contato = { carteira_user_id: null, is_personal: false, is_merged_into: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("o interruptor da empresa (desligado de fábrica)", () => {
  it.each([
    ["chave ausente", {}],
    ["routing sem a chave", { routing: { mode: "manual" } }],
    ["chave desligada", { routing: { claim_fills_empty_carteira: false } }],
    ["chave em texto", { routing: { claim_fills_empty_carteira: "true" } }],
    ["settings nulo", null],
  ])("%s: não grava carteira nenhuma", async (_nome, settings) => {
    const { rpc } = bancoComContato(semDono, { settings });
    await preencherCarteiraVaziaAoAssumir(entrada);
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("ligado: grava, como antes", async () => {
    const { rpc } = bancoComContato(semDono, {
      settings: { routing: { claim_fills_empty_carteira: true } },
    });
    await preencherCarteiraVaziaAoAssumir(entrada);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("assumir dá carteira ao cliente que não tinha", () => {
  it("cliente SEM carteira: quem assumiu vira o dono, pela porta única, e fica o rastro", async () => {
    const { rpc, filtros } = bancoComContato(semDono);

    await preencherCarteiraVaziaAoAssumir(entrada);

    expect(rpc).toHaveBeenCalledTimes(1);
    // A porta "só se ainda sem dono" (migration 1246), que chama a porta única.
    expect(rpc).toHaveBeenCalledWith("fn_assumir_carteira_vazia", {
      p_org: "org-a",
      p_actor: "atendente-a",
      p_contact: "contato-a",
    });
    // A leitura é sempre da organização da conversa (service role não tem RLS).
    expect(filtros).toContainEqual(["organization_id", "org-a"]);
    expect(filtros).toContainEqual(["id", "contato-a"]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "contact.carteira_changed",
        resourceId: "contato-a",
        metadata: expect.objectContaining({ antes: null, depois: "atendente-a", motivo: "assumiu_a_conversa" }),
      }),
    );
  });

  it("cliente que JÁ tem carteira — de um colega ou do próprio atendente — não é tocado", async () => {
    for (const dono of ["colega-b", "atendente-a"]) {
      const { rpc } = bancoComContato({ ...semDono, carteira_user_id: dono });
      await preencherCarteiraVaziaAoAssumir(entrada);
      expect(rpc).not.toHaveBeenCalled();
    }
    expect(audit).not.toHaveBeenCalled();
  });

  it("contato pessoal e contato mesclado em outra ficha ficam de fora", async () => {
    for (const contato of [
      { ...semDono, is_personal: true },
      { ...semDono, is_merged_into: "outra-ficha" },
    ]) {
      const { rpc } = bancoComContato(contato);
      await preencherCarteiraVaziaAoAssumir(entrada);
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("conversa sem contato, ou contato que não existe nesta organização: nada a fazer", async () => {
    const { rpc } = bancoComContato(null);
    await preencherCarteiraVaziaAoAssumir({ ...entrada, contactId: null });
    await preencherCarteiraVaziaAoAssumir({ ...entrada, contactId: undefined });
    await preencherCarteiraVaziaAoAssumir(entrada);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("corrida: outro assumir gravou antes (a função devolve null) — sem audit e sem nota", async () => {
    const { rpc } = bancoComContato(semDono, { gravado: null });
    await preencherCarteiraVaziaAoAssumir(entrada);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(audit).not.toHaveBeenCalled();
    expect(registrarTrocaDeComando).not.toHaveBeenCalled();
  });

  it("conversa que mudou de número na troca ganha a nota na linha do tempo, como na tela da carteira", async () => {
    bancoComContato(semDono, {
      conversas: {
        antes: [
          { id: "conv-1", channel_session_id: "numero-velho", assigned_to_user_name: null },
          { id: "conv-2", channel_session_id: "numero-x", assigned_to_user_name: null },
        ],
        depois: [
          { id: "conv-1", channel_session_id: "numero-da-ana", assigned_to_user_name: "Ana" },
          { id: "conv-2", channel_session_id: "numero-x", assigned_to_user_name: "Ana" },
        ],
      },
    });
    await preencherCarteiraVaziaAoAssumir(entrada);
    expect(registrarTrocaDeComando).toHaveBeenCalledTimes(1);
    expect(registrarTrocaDeComando).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        contactId: "contato-a",
        tipo: "conversation_transferred",
        motivo: "Continua pelo número de Ana",
        payload: { numero_anterior: "numero-velho", numero_novo: "numero-da-ana" },
      }),
    );
  });

  it("a recusa da função do banco (posse) e a falha de leitura NUNCA viram erro do assumir", async () => {
    const recusada = bancoComContato(semDono, { erroDaFuncao: true });
    await expect(preencherCarteiraVaziaAoAssumir(entrada)).resolves.toBeUndefined();
    expect(recusada.rpc).toHaveBeenCalledTimes(1);
    // Recusou: não há mudança de carteira para auditar.
    expect(audit).not.toHaveBeenCalled();

    bancoComContato(semDono, { erroDeLeitura: true });
    await expect(preencherCarteiraVaziaAoAssumir(entrada)).resolves.toBeUndefined();
  });
});

describe("a integração entrega a conversa: a carteira vai para o destinatário", () => {
  const LIGADA = { routing: { integration_assign_fills_empty_carteira: true } };
  const daIntegracao = {
    organizationId: "org-a",
    conversationId: "conversa-a",
    contactId: "contato-a",
    destinatarioId: "atendente-a",
    requestId: "requisicao",
    ator: { type: "api_token", id: "chave-1", role: "manager" } as const,
    apiTokenId: "chave-1",
  };

  it("cada caminho tem o seu interruptor: um ligado não aciona o outro", async () => {
    const soAssumir = bancoComContato(semDono, { settings: { routing: { claim_fills_empty_carteira: true } } });
    await preencherCarteiraVaziaPorIntegracao(daIntegracao);
    expect(soAssumir.rpc).not.toHaveBeenCalled();
    const soIntegracao = bancoComContato(semDono, { settings: LIGADA });
    await preencherCarteiraVaziaAoAssumir(entrada);
    expect(soIntegracao.rpc).not.toHaveBeenCalled();
  });

  it("a auditoria e a nota do número são da chave, nunca do vendedor que recebeu", async () => {
    const { rpc } = bancoComContato(semDono, {
      settings: LIGADA,
      conversas: {
        antes: [{ id: "conv-1", channel_session_id: "velho", assigned_to_user_name: null }],
        depois: [{ id: "conv-1", channel_session_id: "da-ana", assigned_to_user_name: "Ana" }],
      },
    });
    await preencherCarteiraVaziaPorIntegracao(daIntegracao);
    // A porta que confere, travada, se a conversa ainda é do destinatário.
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("fn_carteira_vazia_ao_destinatario", {
      p_org: "org-a",
      p_conversation: "conversa-a",
      p_destinatario: "atendente-a",
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "contact.carteira_changed",
        actorUserId: null,
        actorApiTokenId: "chave-1",
        metadata: expect.objectContaining({
          antes: null,
          depois: "atendente-a",
          motivo: "integracao_atribuiu_a_conversa",
          actor_type: "api_token",
        }),
      }),
    );
    expect(registrarTrocaDeComando).toHaveBeenCalledWith(expect.objectContaining({ actor: daIntegracao.ator }));
  });

  it("a conversa já não é do destinatário (a função devolve null): sem auditoria", async () => {
    bancoComContato(semDono, { settings: LIGADA, gravado: null });
    await preencherCarteiraVaziaPorIntegracao(daIntegracao);
    expect(audit).not.toHaveBeenCalled();
  });

  it("recusa do banco não vira erro", async () => {
    bancoComContato(semDono, { settings: LIGADA, erroDaFuncao: true });
    await expect(preencherCarteiraVaziaPorIntegracao(daIntegracao)).resolves.toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
  });
});
