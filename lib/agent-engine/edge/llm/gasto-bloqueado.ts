/**
 * "A IA desta empresa pode gastar agora?", perguntado ANTES de prometer um turno.
 *
 * As mesmas réguas do gate de `runModelCall` (teto do plano, orçamento da
 * empresa, carteira de tokens), com a mesma escolha de chave para o ponto
 * `followup_turn`, mas sem recusar chamada nenhuma: não grava em `llm_calls`.
 * A assinatura suspensa fica de fora: quem chama já a pergunta
 * (`contaEmModoLeituraPeloPool`).
 *
 * Leitura que falha vale como no gate: a chamada seguiria, então `false`.
 */
import type pg from "pg";

import { chaveDeOrcamentoDaInstalacao } from "@/lib/instalacao/comportamento";
import { cobrancaLigadaComMemo } from "@/lib/instalacao/modulos";

import type { Logger } from "../../obs/logger";
import { decidirParaOSeam } from "./binding-do-ponto";
import {
  aplicarChaveNoVeredicto,
  deveConsultarCarteira,
  interpretarVeredictoDaCarteira,
  normalizarModoDeBilling,
  SQL_MODO_DE_BILLING,
} from "./carteira";
import { LlmNotConfiguredError, resolveOrgLlmConfig, type LlmEdgeConfig, type OrgLlmConfig } from "./credentials";
import {
  AVISO_CORPO,
  AVISO_TITULO,
  decidirOrcamento,
  decidirTetoDoPlano,
  LIMIAR_PADRAO_PCT,
  lerTetoDoPlano,
  normalizarModoDeOrcamento,
  SQL_ORCAMENTO,
} from "./orcamento";

const PONTO = "followup_turn";

export async function gastoDeIaBloqueado(
  db: pg.Pool,
  cfg: LlmEdgeConfig,
  alvo: {
    organizationId: string;
    agente: { provider: string; credentialId: string | null; model: string };
    agora: Date;
  },
  log: Logger,
): Promise<boolean> {
  const { organizationId, agente, agora } = alvo;
  try {
    const padrao = await resolveOrgLlmConfig(db, cfg, organizationId, agente);
    const decisao = await decidirParaOSeam(
      db,
      {
        organizationId,
        purpose: PONTO,
        modeloDoCallSite: agente.model,
        overrideDoAgente: agente,
        padraoDaOrganizacao: { provider: padrao.provider, defaultModel: padrao.defaultModel },
        modelosHabilitados: padrao.enabledModels,
      },
      { log },
    );
    const mesmaChave =
      decisao.provider === padrao.provider &&
      (decisao.credentialId === null || decisao.credentialId === agente.credentialId);
    const config = mesmaChave
      ? padrao
      : await resolveOrgLlmConfig(db, cfg, organizationId, {
          provider: decisao.provider,
          credentialId: decisao.credentialId,
        });
    return (
      (await tetoDeGastoBloqueia(db, cfg, organizationId, config, agora)) ||
      (await carteiraBloqueia(db, cfg, organizationId, config))
    );
  } catch (err) {
    log.warn("gasto de IA não pôde ser lido antes de agendar; quem decide é o gate do turno", {
      organization_id: organizationId,
      sem_chave: err instanceof LlmNotConfiguredError,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
    return false;
  }
}

async function tetoDeGastoBloqueia(
  db: pg.Pool,
  cfg: LlmEdgeConfig,
  organizationId: string,
  config: OrgLlmConfig,
  agora: Date,
): Promise<boolean> {
  const chave = chaveDeOrcamentoDaInstalacao(cfg.budgetEnforcement ?? "on");
  if (chave === "off") return false;

  if (config.origemDaChave === "chave_da_instalacao" && (await cobrancaLigadaComMemo(db))) {
    const plano = await lerTetoDoPlano(db, organizationId);
    if (
      !("indisponivel" in plano) &&
      decidirTetoDoPlano({
        tetoUsdCents: plano.tetoUsdCents,
        gastoUsdCents: plano.gastoUsdCents,
        origemDaChave: config.origemDaChave,
        purpose: PONTO,
        chave,
      }).acao === "bloquear"
    ) {
      return true;
    }
  }

  if (config.orcamentoIndisponivelPorque !== null || config.orcamento.modo === "off") return false;
  const { rows } = await db.query<{
    teto: number | string | null;
    gasto: number | string | null;
    modo: string | null;
    efetivo_em: Date | null;
    limiar_pct: number | string | null;
  }>(SQL_ORCAMENTO, [organizationId, AVISO_TITULO, AVISO_CORPO]);
  const linha = rows[0];
  if (!linha) return false;
  return (
    decidirOrcamento({
      modo: normalizarModoDeOrcamento(linha.modo),
      tetoCents: Number(linha.teto ?? 0),
      gastoCents: Number(linha.gasto ?? 0),
      efetivoEm: linha.efetivo_em ?? null,
      agora,
      purpose: PONTO,
      chave,
      limiarPct: Number(linha.limiar_pct ?? LIMIAR_PADRAO_PCT),
      // No primeiro cruzamento o gate avisa e deixa passar UMA chamada. A
      // consulta acima já gastou esse aviso: a próxima, a do turno, será recusada.
      avisadoNesteMes: true,
    }).acao === "bloquear"
  );
}

async function carteiraBloqueia(
  db: pg.Pool,
  cfg: LlmEdgeConfig,
  organizationId: string,
  config: OrgLlmConfig,
): Promise<boolean> {
  const chave = cfg.bloqueioDePlanos ?? "on";
  const { rows: modos } = await db.query<{ modo: string | null }>(SQL_MODO_DE_BILLING);
  const modoDoBanco = normalizarModoDeBilling(modos[0]?.modo ?? null);
  if (!deveConsultarCarteira({ chave, modoDoBanco, origemDaChave: config.origemDaChave, purpose: PONTO })) return false;
  const { rows } = await db.query<{ veredito: unknown }>(
    "select public.fn_billing_ia_pode_responder($1) as veredito",
    [organizationId],
  );
  return aplicarChaveNoVeredicto(interpretarVeredictoDaCarteira(rows[0]?.veredito), chave).acao === "bloquear";
}
