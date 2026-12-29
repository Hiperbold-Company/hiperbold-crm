/**
 * O link fixo de pagamento da empresa (`/pagar/<código>`, migration 1266). Decisão do dono do produto
 * (18/12/2026): quem usa o CRM é a secretária ou o atendente, e o "Assinar" de Meu plano exige o login do
 * admin. Quem abre o link vê empresa, plano e valor, e o "Pagar" cria o Checkout da Stripe NA HORA (ele
 * vence; o link não).
 *
 * Nada aqui decide cobrança por conta própria: a organização sai do LINK (hash do código, nunca do
 * navegador), e a compra é a MESMA do "Assinar" (`iniciarCheckoutStripe`), com o mesmo portão de venda
 * (`vendaPelaStripe`), o mesmo plano à venda, as mesmas recusas (assinatura viva, período pago ou cobrança
 * em aberto) e o mesmo webhook que ativa a assinatura.
 *
 * - Código malformado, desconhecido e revogado dão a MESMA resposta (`invalido`): o link não enumera.
 * - O limite por IP vem ANTES de qualquer leitura.
 * - O e-mail do customer é o de cobrança, escolhido no painel e gravado no link (1319); sem ele, o do admin mais
 *   antigo da EMPRESA (`emailDoAdmin`). Nunca o de quem abriu o link. O de um dono da plataforma não é escolhido
 *   sozinho nem sugerido, mas vale se alguém o digitar no painel. Sem conseguir lê-lo, a compra não segue (falha
 *   fechada); sem nenhum dos dois é `sem_admin`, porque tentar de novo não resolve.
 * - O código e o hash nunca vão para log, auditoria nem para a Stripe.
 *
 * Só a Stripe por enquanto: a compra do Asaas exige CPF/CNPJ, endereço e forma de pagamento do pagador
 * (`iniciarCompra`), um formulário que esta página não tem. Empresa do Asaas vê o estado `indisponivel`.
 */
import { CICLOS_STRIPE, assinaturaViva, iniciarCheckoutStripe, precoDoCiclo, type CicloStripe, type CodigoDaRecusa, type DbDaStripePlanos } from "@/lib/billing/stripe/checkout";
import type { ClienteStripePlanos } from "@/lib/billing/stripe/cliente";
import { IMPEDIMENTO_CHECKOUT_STRIPE_ABERTO } from "@/lib/billing/stripe/impedimento";
import type { ModoDaChaveStripe } from "@/lib/stripe/comum";

import { codigoBemFormado, hashDoCodigo } from "./codigo";

export interface LinkResolvido {
  id: string;
  organizationId: string;
  criadoPor: string;
  /** O e-mail de cobrança escolhido no painel (1319); `null` = vale o do admin da empresa. */
  emailDeCobranca: string | null;
}

export interface EmpresaDoLink {
  nome: string;
  pais: string | null;
}

export interface ContratoDoLink {
  /** A VERSÃO contratada (`billing_contracts.plan_id`): é ela que se cobra, nunca outra versão do mesmo code. */
  planId: string;
  planCode: string | null;
  cycle: string | null;
}

export interface DbDoLink {
  /** Só o link VIVO (sem `revogado_em`). Lança no erro de leitura. */
  resolver(hash: string): Promise<LinkResolvido | null>;
  /** `null` para organização inexistente, anonimizada ou arquivada. */
  empresa(organizationId: string): Promise<EmpresaDoLink | null>;
  contrato(organizationId: string): Promise<ContratoDoLink | null>;
}

export type VendaDoLink =
  | { ok: true; modo: ModoDaChaveStripe; cliente: ClienteStripePlanos }
  | { ok: false; motivo: "stripe_desligada" | "provedor_diferente" };

export interface DependenciasDoLink {
  db: DbDoLink;
  /** O mesmo adaptador do "Assinar" (`dbDaStripePlanos`): plano à venda, contrato, impedimento, customer. */
  stripe: DbDaStripePlanos;
  /** `vendaPelaStripe` mais o cliente HTTP da chave: a mesma régua do checkout logado. */
  venda(organizationId: string): Promise<VendaDoLink>;
  /** `true` = pode seguir. A chave já vem com o prefixo do uso; o teto (por janela) é decidido aqui. */
  limitar(chave: string, teto: number): Promise<boolean>;
}

export type MotivoIndisponivel = "provedor_diferente" | "stripe_desligada" | "sem_plano";

export type EstadoDoLink =
  | { tipo: "limitado" }
  | { tipo: "invalido" }
  | { tipo: "em_dia"; empresa: string; pais: string | null }
  | { tipo: "indisponivel"; motivo: MotivoIndisponivel; empresa: string; pais: string | null }
  | {
      tipo: "pagavel";
      empresa: string;
      pais: string | null;
      plano: { code: string; nome: string };
      ciclo: CicloStripe;
      precoCents: number;
      moeda: "USD";
    };

/** Tetos por IP: abrir a página e iniciar o pagamento. O código não é adivinhável; a rota não aceita varredura. */
export const LIMITE_DA_PAGINA_POR_IP = 30;
export const LIMITE_DO_PAGAMENTO_POR_IP = 10;
/** O mesmo teto por organização do checkout logado (`stripe-planos-checkout:<org>`). */
export const LIMITE_DO_PAGAMENTO_POR_ORG = 10;
export const JANELA_DO_LIMITE_S = 60;
/**
 * Sem IP confiável (proxy sem cabeçalho declarado) TODO visitante cai no MESMO balde `sem-ip`: com o teto de
 * 30, um só varredor travaria o link de todas as empresas. Esse balde tem teto alto; a proteção que sobra é a
 * do código (256 bits) e o teto por organização no pagamento.
 */
export const LIMITE_SEM_IP = 300;

function balde(prefixo: string, ip: string | null, teto: number): [string, number] {
  return ip ? [`${prefixo}:${ip}`, teto] : [`${prefixo}:sem-ip`, LIMITE_SEM_IP];
}

interface Preparado {
  estado: EstadoDoLink;
  link?: LinkResolvido;
  venda?: Extract<VendaDoLink, { ok: true }>;
}

function cicloDoContrato(cycle: string | null): CicloStripe {
  return (CICLOS_STRIPE as readonly string[]).includes(cycle ?? "") ? (cycle as CicloStripe) : "monthly";
}

async function preparar(deps: DependenciasDoLink, codigo: string | null | undefined): Promise<Preparado> {
  if (!codigoBemFormado(codigo)) return { estado: { tipo: "invalido" } };
  const link = await deps.db.resolver(hashDoCodigo(codigo));
  if (!link) return { estado: { tipo: "invalido" } };
  const empresa = await deps.db.empresa(link.organizationId);
  if (!empresa) return { estado: { tipo: "invalido" } };
  const base = { empresa: empresa.nome, pais: empresa.pais };

  // Os MESMOS predicados que `iniciarCheckoutStripe` usa para recusar: assinatura viva (Stripe ou Asaas),
  // período pago vigente ou cobrança em aberto. Antes do provedor: quem assina pelo Asaas está em dia, não
  // "indisponível".
  if (assinaturaViva(await deps.stripe.lerContrato(link.organizationId))) {
    return { estado: { tipo: "em_dia", ...base }, link };
  }
  // O checkout que o próprio link abriu (1268, D-254) trava a troca de país, não o pagamento: quem voltou sem
  // pagar tem de conseguir abrir o link de novo. A mesma exceção de `iniciarCheckoutStripe`.
  const impedimento = await deps.stripe.lerImpedimento(link.organizationId);
  if (impedimento !== null && impedimento !== IMPEDIMENTO_CHECKOUT_STRIPE_ABERTO) {
    return { estado: { tipo: "em_dia", ...base }, link };
  }

  const venda = await deps.venda(link.organizationId);
  if (!venda.ok) return { estado: { tipo: "indisponivel", motivo: venda.motivo, ...base }, link };

  // Plano e ciclo do CONTRATO (o que o admin pôs na aba Plano), lidos pela mesma função do checkout:
  // o valor mostrado e o cobrado saem da mesma leitura.
  const contrato = await deps.db.contrato(link.organizationId);
  const plano = contrato?.planCode ? await deps.stripe.lerPlanoAVenda(contrato.planCode) : null;
  // O checkout vende a versão ATIVA e à venda do code (`lerPlanoAVenda`). Só segue quando ela É a versão do
  // contrato: versão antiga, sob medida ou fora da venda não vira cobrança de outro preço.
  if (!plano || !contrato || plano.id !== contrato.planId) return { estado: { tipo: "indisponivel", motivo: "sem_plano", ...base }, link };
  let ciclo = cicloDoContrato(contrato?.cycle ?? null);
  let precoCents = precoDoCiclo(plano, ciclo);
  if (precoCents === null && ciclo !== "monthly") {
    ciclo = "monthly";
    precoCents = precoDoCiclo(plano, ciclo);
  }
  if (precoCents === null) return { estado: { tipo: "indisponivel", motivo: "sem_plano", ...base }, link };

  return {
    estado: { tipo: "pagavel", ...base, plano: { code: plano.code, nome: plano.name }, ciclo, precoCents, moeda: "USD" },
    link,
    venda,
  };
}

/** O que a página `/pagar/<código>` mostra. Lança só no erro de leitura do banco (a página mostra a falha). */
export async function estadoDoLink(
  deps: DependenciasDoLink,
  entrada: { codigo: string | null | undefined; ip: string | null },
): Promise<EstadoDoLink> {
  if (!(await deps.limitar(...balde("pagar-link", entrada.ip, LIMITE_DA_PAGINA_POR_IP)))) return { tipo: "limitado" };
  return (await preparar(deps, entrada.codigo)).estado;
}

export type ResultadoDoPagamento =
  | { tipo: "limitado" }
  | { tipo: "termos" }
  | { tipo: "voltar" }
  | { tipo: "sem_admin"; organizationId: string }
  | { tipo: "recusado"; codigo: CodigoDaRecusa }
  | {
      tipo: "checkout";
      url: string;
      organizationId: string;
      linkId: string;
      planCode: string;
      ciclo: CicloStripe;
      modo: ModoDaChaveStripe;
      /** A versão dos Termos aceita (a do país da empresa), para a auditoria. */
      termosVersao: string;
    };

/**
 * O "Pagar": confere tudo de novo (o estado pode ter mudado desde que a página abriu) e cria o Checkout.
 * `voltar` = a página explica (link inválido, em dia, indisponível); `sem_admin` = o link não tem
 * e-mail de cobrança e a empresa não tem admin com e-mail; `recusado` = a Stripe ou o banco recusaram agora.
 */
export async function pagarPeloLink(
  deps: DependenciasDoLink & {
    urlDoApp: string;
    /** `emailDoAdminDaEmpresa`: o admin mais antigo da EMPRESA, sem os donos da plataforma. Lança no erro. */
    emailDoAdmin(organizationId: string): Promise<string | null>;
    /** A versão vigente dos Termos para o país da empresa do link (`termosDoPais`): a aceita é ela e só ela. */
    termosVigentes(pais: string | null): string;
  },
  entrada: { codigo: string | null | undefined; ip: string | null; termosAceitos: string | null | undefined },
): Promise<ResultadoDoPagamento> {
  if (!(await deps.limitar(...balde("pagar-link-checkout", entrada.ip, LIMITE_DO_PAGAMENTO_POR_IP)))) return { tipo: "limitado" };
  const { estado, link, venda } = await preparar(deps, entrada.codigo);
  if (estado.tipo !== "pagavel" || !link || !venda) return { tipo: "voltar" };
  const termosVigentes = deps.termosVigentes(estado.pais);
  if (entrada.termosAceitos !== termosVigentes) return { tipo: "termos" };
  if (!(await deps.limitar(`pagar-link-checkout-org:${link.organizationId}`, LIMITE_DO_PAGAMENTO_POR_ORG))) return { tipo: "limitado" };

  let email = link.emailDeCobranca;
  if (!email) {
    try {
      email = await deps.emailDoAdmin(link.organizationId);
    } catch {
      return { tipo: "recusado", codigo: "erro_interno" };
    }
  }
  // Sem e-mail de cobrança nem admin com e-mail, a Stripe pediria o e-mail a quem abriu o link: não segue.
  if (!email) return { tipo: "sem_admin", organizationId: link.organizationId };

  const r = await iniciarCheckoutStripe(
    { db: deps.stripe, cliente: venda.cliente, modo: venda.modo, urlDoApp: deps.urlDoApp, origem: "link" },
    {
      organizationId: link.organizationId,
      actorId: link.criadoPor,
      planCode: estado.plano.code,
      ciclo: estado.ciclo,
      termosVersao: termosVigentes,
      // Determinística pelo LINK (nunca pelo código): dois cliques na mesma janela de 10 min reusam a mesma
      // sessão da Stripe (mesma chave, mesmo corpo), em vez de abrir duas.
      chave: `link-${link.id}-${estado.plano.code}-${estado.ciclo}-${estado.precoCents}`,
      email,
      // O escolhido no painel troca o que a Stripe tiver; o do admin só preenche quando ela não tem nenhum.
      substituirEmail: link.emailDeCobranca !== null,
    },
  );
  if (!r.ok) return { tipo: "recusado", codigo: r.codigo };
  return {
    tipo: "checkout",
    url: r.url,
    organizationId: link.organizationId,
    linkId: link.id,
    planCode: estado.plano.code,
    ciclo: estado.ciclo,
    modo: venda.modo,
    termosVersao: termosVigentes,
  };
}
