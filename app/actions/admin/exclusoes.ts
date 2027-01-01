"use server";

/**
 * As ações do admin da PLATAFORMA sobre a exclusão dos dados das organizações (migration 0959, D-209): listar o
 * que está programado, programar à mão (conta de acesso concedido pelo admin, que a regra automática nunca
 * programa), cancelar e excluir agora. O mesmo gate de `reembolsos.ts`: `requirePlatformAdmin`, escopo `full` e
 * MFA em dia, inclusive na leitura (o suporte só leitura nem vê a lista).
 *
 * "Excluir agora" é destrutivo e irreversível: exige digitar o nome da organização EXATAMENTE como está no
 * cadastro e confirmar. Executa a mesma exclusão do cron (Storage, conexões, banco) com `forcar`: não cria nem
 * altera programação nenhuma, então uma falha no meio não deixa nada agendado para o cron das 06:00.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { mfaEmDivida } from "@/lib/auth/server";
import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { logger } from "@/lib/logger";
import { estaSuspensa } from "@/lib/organizacao/operante";
import { valorDaInstalacao } from "@/lib/instalacao/config";
import {
  DIAS_DE_GUARDA_PADRAO,
  diaCivil,
  diasRestantes,
  interpretarDiasDeGuarda,
} from "@/lib/retencao/exclusao-de-organizacao/datas";
import { excluirOrganizacao } from "@/lib/retencao/exclusao-de-organizacao/rodada";
import { createAdminClient } from "@/lib/supabase/admin";
import { assinaturaValendo, type AssinaturaValendo } from "@/lib/tenants/assinatura-valendo";
import { reguaDaCobrancaPermiteExcluir } from "@/lib/tenants/regua-de-cobranca";

const MENSAGEM_MFA = "Confirme a verificação em duas etapas.";
const MENSAGEM_DADOS_INVALIDOS = "Dados inválidos.";
const MENSAGEM_GENERICA = "Não foi possível concluir. Tente de novo.";
const MENSAGEM_LEITURA = "Não foi possível carregar as exclusões.";
const MENSAGEM_SEM_ESCOPO = "Seu acesso de suporte não permite mexer nas exclusões.";
const CAMINHO_DA_TELA = "/admin/sistema/exclusoes";
const CAMINHO_DOS_TENANTS = "/admin/tenants";
const MENSAGEM_JA_COMECOU = "A exclusão desta empresa já começou e não pode mais ser cancelada.";
const MENSAGEM_ASSINATURA_VALENDO = "A assinatura desta empresa ainda vale. Confirme que quer programar a exclusão mesmo assim.";
const MENSAGEM_SITUACAO_MUDOU = "A situação da assinatura desta empresa mudou. Confira antes de programar a exclusão.";
const MENSAGEM_SO_SUSPENSA = "Suspenda a organização antes de excluir.";
const LIMITE_DA_LISTA = 200;

export interface ExclusaoListada {
  organizationId: string;
  empresa: string;
  origem: "automatica" | "manual";
  motivo: "cancelada" | "suspensa" | "manual";
  estado: "programada" | "cancelada" | "executando";
  excluirEm: string;
  fimDaAssinaturaEm: string | null;
  aviso30DiasEm: string | null;
  aviso7DiasEm: string | null;
}

export interface OrganizacaoParaProgramar {
  id: string;
  empresa: string;
}

async function contextoDaRequisicao() {
  const hdrs = await headers();
  return { requestId: hdrs.get("x-request-id"), ip: ipDoCliente(hdrs), userAgent: hdrs.get("user-agent") };
}

async function autorizar(): Promise<{ ok: true; userId: string } | { ok: false; error: string }> {
  const { user, platformAdmin } = await requirePlatformAdmin();
  if (platformAdmin.scope !== "full") return { ok: false, error: MENSAGEM_SEM_ESCOPO };
  if (await mfaEmDivida()) return { ok: false, error: MENSAGEM_MFA };
  return { ok: true, userId: user.id };
}

function nomeDaEmpresa(valor: string | null | undefined): string {
  const nome = typeof valor === "string" ? valor.trim() : "";
  return nome.length > 0 ? nome : "Sem nome";
}

export async function listarExclusoes(): Promise<
  { ok: true; exclusoes: ExclusaoListada[]; organizacoes: OrganizacaoParaProgramar[] } | { ok: false; error: string }
> {
  const gate = await autorizar();
  if (!gate.ok) return gate;
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("org_exclusoes_programadas" as never)
      .select("organization_id, origem, motivo, estado, fim_da_assinatura_em, excluir_em, aviso_30_dias_em, aviso_7_dias_em")
      .order("excluir_em", { ascending: true })
      .limit(LIMITE_DA_LISTA);
    if (error) throw new Error((error as { message: string }).message);
    const linhas =
      (data as unknown as {
        organization_id: string;
        origem: ExclusaoListada["origem"];
        motivo: ExclusaoListada["motivo"];
        estado: ExclusaoListada["estado"];
        fim_da_assinatura_em: string | null;
        excluir_em: string;
        aviso_30_dias_em: string | null;
        aviso_7_dias_em: string | null;
      }[] | null) ?? [];

    const { data: orgs, error: erroOrgs } = await admin
      .from("organizations")
      .select("id, display_name")
      .order("display_name", { ascending: true })
      .limit(500);
    if (erroOrgs) throw new Error(`organizations: ${erroOrgs.message}`);
    const nomes = new Map<string, string>();
    for (const o of (orgs as { id: string; display_name: string | null }[] | null) ?? []) {
      nomes.set(o.id, nomeDaEmpresa(o.display_name));
    }
    const programadas = new Set(linhas.map((l) => l.organization_id));
    return {
      ok: true,
      exclusoes: linhas.map((l) => ({
        organizationId: l.organization_id,
        empresa: nomes.get(l.organization_id) ?? "Sem nome",
        origem: l.origem,
        motivo: l.motivo,
        estado: l.estado,
        excluirEm: l.excluir_em,
        fimDaAssinaturaEm: l.fim_da_assinatura_em,
        aviso30DiasEm: l.aviso_30_dias_em,
        aviso7DiasEm: l.aviso_7_dias_em,
      })),
      organizacoes: [...nomes.entries()]
        .filter(([id]) => !programadas.has(id))
        .map(([id, empresa]) => ({ id, empresa })),
    };
  } catch (err) {
    logger.error("[exclusao] listar falhou", { erro: err instanceof Error ? err.message.slice(0, 200) : "erro" });
    return { ok: false, error: MENSAGEM_LEITURA };
  }
}

export interface SituacaoDaExclusaoDaOrganizacao {
  /** A exclusão programada que está valendo (a cancelada não conta), ou `null`. */
  programada: { excluirEm: string; origem: "automatica" | "manual" } | null;
  /** Dia civil `aaaa-mm-dd` sugerido: suspensão (ou fim do prazo extra) + dias de guarda, nunca antes de amanhã. */
  dataPadrao: string;
  diasDeGuarda: number;
  /** De onde `dataPadrao` conta: a suspensão, ou o fim do prazo extra quando ele é mais tarde. */
  contaDoPrazoExtra: boolean;
  /** A situação da assinatura que não terminou: programar pede confirmação própria. `null` = terminou ou não há. */
  assinaturaValendo: AssinaturaValendo | null;
  /** Com prazo extra correndo, o primeiro dia civil em que uma exclusão programada à mão vale; senão `null`. */
  primeiraDataPeloPrazo: string | null;
}

/**
 * O que o modal "Excluir organização" do painel de tenants precisa saber: se já há exclusão programada e qual
 * data a regra existente sugere (a mesma contagem de `fn_exclusao_sincronizar`: início do estado, ou o fim do prazo
 * extra se for mais tarde, + dias de guarda da instalação, 90 por padrão). Só leitura; mesmo gate das demais ações.
 */
export async function situacaoDaExclusaoDaOrganizacao(input: {
  organizationId: string;
}): Promise<({ ok: true } & SituacaoDaExclusaoDaOrganizacao) | { ok: false; error: string }> {
  const gate = await autorizar();
  if (!gate.ok) return gate;
  const parsed = z.object({ organizationId: z.string().uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: MENSAGEM_DADOS_INVALIDOS };
  try {
    const admin = createAdminClient();
    const { data: org, error: erroOrg } = await admin
      .from("organizations")
      .select("suspended_at")
      .eq("id", parsed.data.organizationId)
      .maybeSingle();
    if (erroOrg || !org) return { ok: false, error: "Organização não encontrada." };

    const { data: linha, error } = await admin
      .from("org_exclusoes_programadas" as never)
      .select("origem, estado, excluir_em")
      .eq("organization_id", parsed.data.organizationId)
      .maybeSingle();
    if (error) throw new Error((error as { message: string }).message);
    const prog = linha as unknown as { origem: "automatica" | "manual"; estado: string; excluir_em: string } | null;

    // Configuração inválida: a rodada do cron aborta; aqui só se sugere uma data, então vale o padrão.
    const dias = interpretarDiasDeGuarda((await valorDaInstalacao("DIAS_DE_GUARDA_APOS_CANCELAMENTO")).valor);
    const diasDeGuarda = dias.ok ? dias.dias : DIAS_DE_GUARDA_PADRAO;
    const inicio = (org as { suspended_at: string | null }).suspended_at
      ? new Date((org as { suspended_at: string }).suspended_at)
      : new Date();

    // Prazo extra (migration 1325): os dias de guarda contam do maior entre a suspensão e o fim do prazo.
    const { data: linhaContrato, error: erroContrato } = await admin
      .from("billing_contracts")
      .select("status, bloqueio_a_partir_de")
      .eq("organization_id", parsed.data.organizationId)
      .maybeSingle();
    if (erroContrato) throw new Error(`billing_contracts: ${erroContrato.message}`);
    const contrato = linhaContrato as ContratoDoPrazo;
    const fimDoPrazo = fimDoPrazoExtra(contrato);
    const sugerida = diaCivil(new Date(Math.max(inicio.getTime(), fimDoPrazo) + diasDeGuarda * 86_400_000));
    const amanha = diaCivil(new Date(Date.now() + 86_400_000));
    return {
      ok: true,
      programada: prog && prog.estado === "programada" ? { excluirEm: prog.excluir_em, origem: prog.origem } : null,
      dataPadrao: sugerida < amanha ? amanha : sugerida,
      diasDeGuarda,
      assinaturaValendo: assinaturaValendo(contrato?.status),
      contaDoPrazoExtra: fimDoPrazo > inicio.getTime() && sugerida >= amanha,
      primeiraDataPeloPrazo: primeiraDataDoPrazo(contrato),
    };
  } catch (err) {
    logger.error("[exclusao] situação da organização falhou", { erro: err instanceof Error ? err.message.slice(0, 200) : "erro" });
    return { ok: false, error: MENSAGEM_LEITURA };
  }
}

const entradaProgramar = z.object({
  organizationId: z.string().uuid(),
  /** Dia civil `aaaa-mm-dd`, de amanhã em diante (fuso de São Paulo). */
  data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** O admin viu que a assinatura está valendo e confirmou assim mesmo. */
  confirmarAssinaturaValendo: z.boolean().optional(),
  /** A situação que a tela mostrou quando ele confirmou; se mudou desde então, a confirmação não vale. */
  assinaturaVista: z.enum(["ativa", "avaliacao", "atrasada"]).optional(),
});

export interface ProgramacaoFeita {
  ok: true;
  /** A data EFETIVA, a que o banco gravou. */
  excluirEm: string;
  /** O banco levou a data para depois do prazo extra da empresa. */
  adiadaPeloPrazo: boolean;
}

export interface ProgramacaoRecusada {
  ok: false;
  error: string;
  /** A assinatura não é a que a tela mostrou: a situação dela pede a confirmação, `terminada` pede conferir de novo. */
  assinatura?: AssinaturaValendo | "terminada";
  /** Como em `SituacaoDaExclusaoDaOrganizacao`: com prazo extra correndo, a exclusão só vale a partir deste dia. */
  primeiraDataPeloPrazo?: string | null;
}

type ContratoDoPrazo = { status: string; bloqueio_a_partir_de: string | null } | null;

/** O fim do prazo extra do contrato em milissegundos, ou 0. */
function fimDoPrazoExtra(contrato: ContratoDoPrazo): number {
  return contrato?.bloqueio_a_partir_de && ["atrasada", "suspensa", "cancelada"].includes(contrato.status)
    ? Date.parse(contrato.bloqueio_a_partir_de)
    : 0;
}

/** A mesma conta de `fn_exclusao_data_da_manual` (prazo + 31 dias): só para a tela avisar antes; quem decide é o banco. */
function primeiraDataDoPrazo(contrato: ContratoDoPrazo): string | null {
  const fim = fimDoPrazoExtra(contrato);
  return fim > Date.now() ? diaCivil(new Date(fim + 31 * 86_400_000)) : null;
}

export async function programarExclusao(input: {
  organizationId: string;
  data: string;
  confirmarAssinaturaValendo?: boolean;
  assinaturaVista?: AssinaturaValendo;
}): Promise<ProgramacaoFeita | ProgramacaoRecusada> {
  const gate = await autorizar();
  if (!gate.ok) return gate;
  const parsed = entradaProgramar.safeParse(input);
  if (!parsed.success) return { ok: false, error: MENSAGEM_DADOS_INVALIDOS };

  // 05:00 UTC do dia escolhido = 02:00 em São Paulo, antes da rodada das 06:00 UTC.
  const quando = new Date(`${parsed.data.data}T05:00:00.000Z`);
  if (Number.isNaN(quando.getTime()) || diasRestantes(quando, new Date()) < 1) {
    return { ok: false, error: "Escolha uma data a partir de amanhã." };
  }

  const admin = createAdminClient();
  // Hiperbold: programar à mão uma data dentro da régua de cobrança encurtaria a régua; recusa como "Excluir
  // agora". Leitura que falha recusa (lib/tenants/regua-de-cobranca.ts).
  const regua = await reguaDaCobrancaPermiteExcluir(admin, parsed.data.organizationId);
  if (!regua.liberada) return { ok: false, error: regua.mensagem };
  const confirmou = parsed.data.confirmarAssinaturaValendo === true;
  if (confirmou) {
    // A confirmação vale para a situação que o admin viu; se ela mudou nesse meio tempo, ele confere de novo.
    const { data: contrato, error: erroContrato } = await admin
      .from("billing_contracts")
      .select("status, bloqueio_a_partir_de")
      .eq("organization_id", parsed.data.organizationId)
      .maybeSingle();
    if (erroContrato) return { ok: false, error: MENSAGEM_GENERICA };
    const agora = assinaturaValendo(contrato?.status);
    if (!agora || agora !== parsed.data.assinaturaVista) {
      return {
        ok: false,
        error: MENSAGEM_SITUACAO_MUDOU,
        assinatura: agora ?? "terminada",
        primeiraDataPeloPrazo: primeiraDataDoPrazo(contrato),
      };
    }
  }
  const { data: gravada, error } = await admin.rpc("fn_exclusao_programar" as never, {
    p_org: parsed.data.organizationId,
    p_quando: quando.toISOString(),
    p_actor: gate.userId,
    p_confirmar_assinatura_valendo: confirmou,
  } as never);
  if (error) {
    const motivo = (error as { message?: string }).message ?? "";
    if (motivo.includes("exclusao_org_inexistente")) return { ok: false, error: "Organização não encontrada." };
    if (motivo.includes("exclusao_em_execucao")) return { ok: false, error: MENSAGEM_JA_COMECOU };
    // Quem decide é o banco, com o contrato travado: pega também quem pagou depois de a tela abrir.
    if (motivo.includes("exclusao_assinatura_valendo")) {
      const { data: contrato } = await admin
        .from("billing_contracts")
        .select("status, bloqueio_a_partir_de")
        .eq("organization_id", parsed.data.organizationId)
        .maybeSingle();
      // Terminou logo depois da recusa (ou a leitura falhou): o admin confere de novo.
      const agora = assinaturaValendo(contrato?.status);
      if (!agora) return { ok: false, error: MENSAGEM_SITUACAO_MUDOU, assinatura: "terminada" };
      return {
        ok: false,
        error: MENSAGEM_ASSINATURA_VALENDO,
        assinatura: agora,
        primeiraDataPeloPrazo: primeiraDataDoPrazo(contrato),
      };
    }
    logger.error("[exclusao] programar falhou", { code: (error as { code?: string }).code ?? null });
    return { ok: false, error: MENSAGEM_GENERICA };
  }
  const efetiva = new Date((gravada as { excluir_em?: string } | null)?.excluir_em ?? quando.toISOString());

  const { requestId, ip, userAgent } = await contextoDaRequisicao();
  await audit({
    action: "org.deletion_scheduled",
    actorUserId: gate.userId,
    actingAsPlatformAdmin: true,
    organizationId: parsed.data.organizationId,
    resourceType: "organization",
    resourceId: parsed.data.organizationId,
    metadata: {
      origem: "manual",
      excluir_em: efetiva.toISOString(),
      pedida_para: quando.toISOString(),
      ...(confirmou ? { assinatura_valendo: true } : {}),
    },
    requestId,
    ip,
    userAgent,
  });
  revalidatePath(CAMINHO_DA_TELA);
  revalidatePath(CAMINHO_DOS_TENANTS);
  return { ok: true, excluirEm: efetiva.toISOString(), adiadaPeloPrazo: efetiva.getTime() > quando.getTime() };
}

export async function cancelarExclusao(input: {
  organizationId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await autorizar();
  if (!gate.ok) return gate;
  const parsed = z.object({ organizationId: z.string().uuid() }).safeParse(input);
  if (!parsed.success) return { ok: false, error: MENSAGEM_DADOS_INVALIDOS };

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("fn_exclusao_cancelar" as never, {
    p_org: parsed.data.organizationId,
    p_actor: gate.userId,
  } as never);
  if (error) {
    logger.error("[exclusao] cancelar falhou", { code: (error as { code?: string }).code ?? null });
    return { ok: false, error: MENSAGEM_GENERICA };
  }
  // A exclusão já começou: nada foi cancelado, então nada se audita.
  if (data === "em_execucao") return { ok: false, error: MENSAGEM_JA_COMECOU };
  if (data === "inexistente" || data === "ja_cancelada") return { ok: false, error: "Esta exclusão já não está programada." };

  const { requestId, ip, userAgent } = await contextoDaRequisicao();
  await audit({
    action: "org.deletion_cancelled",
    actorUserId: gate.userId,
    actingAsPlatformAdmin: true,
    organizationId: parsed.data.organizationId,
    resourceType: "organization",
    resourceId: parsed.data.organizationId,
    metadata: { origem: "admin", resultado: data },
    requestId,
    ip,
    userAgent,
  });
  revalidatePath(CAMINHO_DA_TELA);
  revalidatePath(CAMINHO_DOS_TENANTS);
  return { ok: true };
}

const entradaExcluirAgora = z
  .object({
    organizationId: z.string().uuid(),
    /** Tela de Exclusões: o nome da organização, exatamente como está no cadastro. */
    nomeDigitado: z.string().min(1).max(300).optional(),
    /** Painel de tenants: o slug. Quando vem, a organização TEM de estar suspensa. */
    slugDigitado: z.string().min(1).max(300).optional(),
    confirmar: z.literal(true),
  })
  .refine((v) => (v.nomeDigitado === undefined) !== (v.slugDigitado === undefined));

export async function excluirAgora(input: {
  organizationId: string;
  nomeDigitado?: string;
  slugDigitado?: string;
  confirmar: boolean;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await autorizar();
  if (!gate.ok) return gate;
  const parsed = entradaExcluirAgora.safeParse(input);
  if (!parsed.success) return { ok: false, error: MENSAGEM_DADOS_INVALIDOS };

  const admin = createAdminClient();
  const { data: org, error: erroOrg } = await admin
    .from("organizations")
    .select("display_name, slug, status")
    .eq("id", parsed.data.organizationId)
    .maybeSingle();
  if (erroOrg || !org) return { ok: false, error: "Organização não encontrada." };
  const linhaDaOrg = org as { display_name: string | null; slug: string | null; status: string | null };
  if (parsed.data.slugDigitado !== undefined) {
    // Pelo painel de tenants a exclusão vem DEPOIS da suspensão, e o que se digita é o slug, exato.
    if (!estaSuspensa(linhaDaOrg.status)) return { ok: false, error: MENSAGEM_SO_SUSPENSA };
    if (parsed.data.slugDigitado !== linhaDaOrg.slug) {
      return { ok: false, error: "O identificador digitado não confere com o da organização." };
    }
  } else if (parsed.data.nomeDigitado !== nomeDaEmpresa(linhaDaOrg.display_name)) {
    // O nome EXATO, sem aparar e sem ignorar maiúsculas: quem digita precisa estar olhando para o nome.
    return { ok: false, error: "O nome digitado não confere com o da organização." };
  }

  // Hiperbold: no meio da régua de cobrança (contrato atrasada ou suspensa) a exclusão manual é recusada; quem
  // exclui no fim da régua é a rodada programada. Leitura que falha recusa (lib/tenants/regua-de-cobranca.ts).
  const regua = await reguaDaCobrancaPermiteExcluir(admin, parsed.data.organizationId);
  if (!regua.liberada) return { ok: false, error: regua.mensagem };

  const { requestId, ip, userAgent } = await contextoDaRequisicao();
  // Antes: a exclusão apaga a organização, e a linha de quem pediu precisa existir. A auditoria final
  // (`org.data_purged`) é gravada pelo banco dentro da própria exclusão.
  await audit({
    action: "org.deletion_scheduled",
    actorUserId: gate.userId,
    actingAsPlatformAdmin: true,
    organizationId: parsed.data.organizationId,
    resourceType: "organization",
    resourceId: parsed.data.organizationId,
    metadata: { origem: "manual", excluir_agora: true },
    requestId,
    ip,
    userAgent,
  });

  // `forcar`: a exclusão pedida à mão não cria nem altera programação. Se falhar, a programação que existia
  // (automática ou manual) continua exatamente como estava, e o cron das 06:00 não herda nada.
  const r = await excluirOrganizacao(admin, parsed.data.organizationId, gate.userId, { forcar: true });
  if (!r.ok) {
    return {
      ok: false,
      error:
        r.etapa === "armazenamento"
          ? "Não foi possível apagar os arquivos da organização. Nada foi excluído; tente de novo."
          : MENSAGEM_GENERICA,
    };
  }
  revalidatePath(CAMINHO_DA_TELA);
  revalidatePath(CAMINHO_DOS_TENANTS);
  return { ok: true };
}
