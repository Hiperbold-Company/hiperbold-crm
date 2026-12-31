/**
 * ASSUMIR UMA CONVERSA DÁ CARTEIRA AO CLIENTE QUE NÃO TINHA — e só a ele.
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * Há DOIS donos no CRM: o responsável pela conversa (e pelo negócio) e a
 * carteira do contato (`contacts.carteira_user_id`). O botão Assumir grava o
 * primeiro e, quando o contato tem um negócio aberto sem dono, o negócio
 * (`fn_conversation_assign`, #4019). A carteira ficava de fora: o atendente
 * assumia, passava a ser o responsável, e o cliente continuava SEM dono — sem
 * aparecer em "minha carteira", sem receber aviso de "cliente da sua carteira
 * falou" e sem um humano de referência para as automações de passagem.
 *
 * ─── A regra ────────────────────────────────────────────────────────────────
 *
 * Com a opção da empresa LIGADA, quem assume a conversa de um cliente que NÃO
 * tem carteira passa a ser o dono dele. Só isso. Quem já tem dono — o próprio atendente ou um colega — não é
 * tocado: a carteira de um colega é decisão do gerente (doc 250, 1-B), e esta
 * função nunca "rouba" cliente. Contato pessoal (não é cliente) e contato
 * mesclado em outro também ficam de fora.
 *
 * O segundo caminho é a INTEGRAÇÃO: um sistema de fora, por chave de API, entrega a
 * conversa a alguém da equipe, e o cliente sem dono passa a ser dessa pessoa. A
 * regra é a mesma, o interruptor é outro (`preencherCarteiraVaziaPorIntegracao`).
 *
 * ─── Por que não é um caminho novo de dono ──────────────────────────────────
 *
 * A escrita é a MESMA porta única da tela da carteira
 * (`fn_definir_carteira_do_cliente`, origem `manual`, ator = quem assumiu),
 * chamada por `fn_assumir_carteira_vazia`, que trava o contato e só grava se
 * ele ainda estiver sem dono (migration 1246). A
 * função do banco repete a régua de posse: o atendente (`agent`) pode dar
 * carteira ao cliente SEM dono cuja conversa está com ele, e a conversa acabou
 * de ficar com ele. Nada aqui afrouxa permissão, e quem não passar na régua do
 * banco recebe a recusa dela — que esta função engole com log.
 *
 * ─── A falha NUNCA vira falha de assumir ────────────────────────────────────
 *
 * Quando isto roda, a conversa JÁ é de quem clicou (ou de quem respondeu, no
 * "assumir ao responder"). Falhar aqui devolveria erro a um claim que
 * funcionou, e o operador tentaria de novo. A carteira é o efeito secundário:
 * se não deu, fica o log e o cliente segue sem dono, como era antes.
 */
import type { Actor } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { conversasDoContato, registrarNumerosQueMudaram } from "@/lib/carteira/numeros-que-mudaram";
import { assumirPreencheCarteira, atribuicaoPorIntegracaoPreencheCarteira } from "@/lib/schemas/routing";
import { createAdminClient } from "@/lib/supabase/admin";

export interface PreencherCarteiraAoAssumirParams {
  organizationId: string;
  /** O contato da conversa assumida; `null` = conversa sem contato (nada a fazer). */
  contactId: string | null | undefined;
  /** Quem assumiu — e quem passa a ser o dono, se o cliente não tinha. */
  atorId: string;
  requestId: string;
}

interface LinhaDoContato {
  carteira_user_id: string | null;
  is_personal: boolean | null;
  is_merged_into: string | null;
}

interface PreencherCarteiraVaziaParams {
  organizationId: string;
  contactId: string | null | undefined;
  /** Quem passa a ser o dono, se o cliente não tinha. É também quem passa na régua de posse do banco. */
  donoId: string;
  /** A função do banco que grava "só se ainda sem dono". Devolve o dono gravado, ou `null`. */
  gravar: (
    admin: ReturnType<typeof createAdminClient>,
    contactId: string,
  ) => PromiseLike<{ data: unknown; error: unknown }>;
  requestId: string;
  /** O interruptor da empresa que libera ESTE caminho. */
  ligado: (settings: unknown) => boolean;
  /** Quem agiu, para a linha do tempo. */
  ator: Actor;
  /** Quem agiu, nas colunas da auditoria. */
  autoria: { actorUserId: string | null; actorApiTokenId?: string };
  motivo: string;
  metadataExtra?: Record<string, unknown>;
}

/** O que os dois caminhos têm em comum. Nunca lança: a atribuição já aconteceu. */
async function preencherCarteiraVazia(p: PreencherCarteiraVaziaParams): Promise<void> {
  if (!p.contactId) return;

  try {
    const admin = createAdminClient();

    const { data: org, error: erroDaEmpresa } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", p.organizationId)
      .maybeSingle();
    if (erroDaEmpresa) throw erroDaEmpresa;
    // Desligado (o padrão) ou ilegível: nada a fazer, como antes desta função.
    if (!p.ligado((org as { settings?: unknown } | null)?.settings)) return;

    const { data: contato, error: erroDeLeitura } = await admin
      .from("contacts")
      .select("carteira_user_id, is_personal, is_merged_into")
      .eq("organization_id", p.organizationId)
      .eq("id", p.contactId)
      .maybeSingle();
    if (erroDeLeitura) throw erroDeLeitura;

    const linha = contato as LinhaDoContato | null;
    if (!linha) return;
    // Já tem dono (qualquer um), é pessoal, ou foi mesclado em outra ficha:
    // não é "cliente sem dono".
    if (linha.carteira_user_id !== null) return;
    if (linha.is_personal === true) return;
    if (linha.is_merged_into !== null) return;

    // A foto dos números ANTES (#3732): a carteira passa as conversas abertas
    // pela `fn_conversation_assign`, que pode trocar o número de cada uma — e a
    // linha do tempo registra isso como a tela da carteira registra.
    const numerosAntes = await conversasDoContato(admin, p.organizationId, p.contactId);

    // "Só se ainda sem dono" DENTRO do banco (migration 1246): a leitura acima
    // e a escrita viviam em requisições separadas, e dois "assumir" do mesmo
    // cliente liam "sem dono" juntos — com papel de gerente, o segundo
    // sobrescrevia o primeiro. `fn_assumir_carteira_vazia` trava a linha do
    // contato, confere de novo e só então chama a porta única
    // (`fn_definir_carteira_do_cliente`). `null` = alguém chegou antes.
    const { data: gravado, error } = await p.gravar(admin, p.contactId);
    if (error) throw error;
    if (gravado !== p.donoId) return;

    await registrarNumerosQueMudaram({
      supabase: admin,
      admin,
      organizationId: p.organizationId,
      contactId: p.contactId,
      antes: numerosAntes,
      ator: p.ator,
    });

    await audit({
      action: "contact.carteira_changed",
      ...p.autoria,
      organizationId: p.organizationId,
      resourceType: "contact",
      resourceId: p.contactId,
      requestId: p.requestId,
      metadata: {
        antes: null,
        depois: p.donoId,
        origem: "manual",
        adotados: true,
        motivo: p.motivo,
        ...p.metadataExtra,
      },
    });
  } catch (erro) {
    console.error(`[carteira] carteira do cliente não preenchida (${p.motivo})`, erro);
  }
}

/**
 * Dá a carteira de um cliente SEM dono a quem acabou de assumir a conversa dele,
 * SÓ quando a empresa ligou `settings.routing.claim_fills_empty_carteira`
 * (desligado de fábrica: a carteira nasceu como escolha de quem gerencia).
 * Nunca lança: o claim já aconteceu.
 */
export async function preencherCarteiraVaziaAoAssumir(
  p: PreencherCarteiraAoAssumirParams,
): Promise<void> {
  await preencherCarteiraVazia({
    organizationId: p.organizationId,
    contactId: p.contactId,
    donoId: p.atorId,
    gravar: (admin, contactId) =>
      admin.rpc("fn_assumir_carteira_vazia", {
        p_org: p.organizationId,
        p_actor: p.atorId,
        p_contact: contactId,
      }),
    requestId: p.requestId,
    ligado: assumirPreencheCarteira,
    ator: { type: "user", id: p.atorId },
    autoria: { actorUserId: p.atorId },
    motivo: "assumiu_a_conversa",
  });
}

export interface PreencherCarteiraPorIntegracaoParams {
  organizationId: string;
  conversationId: string;
  contactId: string | null | undefined;
  /** A pessoa que recebeu a conversa — e que passa a ser a dona do cliente. */
  destinatarioId: string;
  requestId: string;
  /** A chave de API que atribuiu. Ela é a autora; o destinatário não fez nada. */
  ator: Actor;
  apiTokenId: string;
}

/**
 * O mesmo efeito quando quem entrega a conversa é uma INTEGRAÇÃO (chave de API):
 * a carteira vazia vai para o DESTINATÁRIO. Interruptor próprio,
 * `settings.routing.integration_assign_fills_empty_carteira`, desligado de fábrica.
 * Nunca lança.
 */
export async function preencherCarteiraVaziaPorIntegracao(
  p: PreencherCarteiraPorIntegracaoParams,
): Promise<void> {
  await preencherCarteiraVazia({
    organizationId: p.organizationId,
    contactId: p.contactId,
    donoId: p.destinatarioId,
    // Trava a conversa e confere, na mesma transação, que ela ainda é do destinatário:
    // a atribuição foi outra requisição, e um colega pode ter assumido desde então.
    gravar: async (admin) => {
      const gravar = () =>
        admin.rpc("fn_carteira_vazia_ao_destinatario", {
          p_org: p.organizationId,
          p_conversation: p.conversationId,
          p_destinatario: p.destinatarioId,
        });
      const primeira = await gravar();
      // 40P01 (deadlock): a função trava as conversas do contato por id, e uma transferência
      // que leva a segunda conversa trava em outra ordem. O Postgres desfez esta chamada
      // inteira, e a outra seguiu: uma nova tentativa confere tudo de novo. Só uma.
      return primeira.error?.code === "40P01" ? gravar() : primeira;
    },
    requestId: p.requestId,
    ligado: atribuicaoPorIntegracaoPreencheCarteira,
    ator: p.ator,
    autoria: { actorUserId: null, actorApiTokenId: p.apiTokenId },
    motivo: "integracao_atribuiu_a_conversa",
    metadataExtra: { actor_type: p.ator.type, actor_id: p.ator.id, via: "mcp" },
  });
}
