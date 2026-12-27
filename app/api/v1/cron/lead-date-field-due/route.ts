/**
 * A DATA DO FUNIL AVISA QUANDO FALTAM N DIAS (issue #989) — a varredura.
 *
 * O gatilho "quando faltarem N dias para uma data do funil" não tem
 * acontecimento: a data mora no `custom_fields` do negócio e o dia em que ela
 * chega passa em silêncio. Quem percebe é o relógio — este cron. Ele existe
 * para transformar a data em ACONTECIMENTO (`lead.date_field_due` no
 * `event_log`), e quem decide o que fazer com ele é a automação que a
 * organização configurar: as ações (etiqueta, WhatsApp, mover o card) já vivem
 * no motor de regras.
 *
 * ═══ SÓ AS ORGANIZAÇÕES QUE PEDIRAM ═══
 *
 * A varredura começa pelas REGRAS, não pelos negócios. Sem isso, toda
 * instalação pagaria a varredura do `custom_fields` todo dia para ninguém
 * ouvir — evento sem consumer é linha no `event_log` de quem não usa a
 * automação. O recorte é o MESMO do aniversário (`contact-birthdays`): só
 * entram as organizações com regra ATIVA deste gatilho.
 *
 * ═══ A HORA É LOCAL ═══
 *
 * "Hoje" depende do fuso da organização. Um cron que decidisse pelo UTC
 * avisaria no dia errado metade do mundo. A varredura roda de hora em hora e só
 * age na organização cujo relógio de parede marca `HORA_DA_VARREDURA` — uma
 * regra só resolve o dia certo e uma hora decente para mandar mensagem.
 *
 * ═══ UMA VEZ POR NEGÓCIO, POR REGRA ═══
 *
 * A trava vive no `event_log` (o par `regra:negócio`, em `payload.rule_id` +
 * `entity_id`), e NÃO tem janela de tempo — de propósito. O dia inteiro é o
 * mesmo dia, e sem trava a mensagem do ateliê sairia tantas vezes quantas a
 * varredura rodasse; com uma janela de horas, a segunda cobrança de um negócio
 * antigo (a de 60 dias DEPOIS do casamento) ficaria de fora. A consequência
 * mudou na #1540: a chave passou a levar o VALOR da data
 * (`regra:negócio:valor`), então **mudar a data rearma o aviso** — remarcou o
 * casamento, a cobrança de 60 dias depois dele volta a existir. O que NÃO
 * rearma é trocar só o formato do campo (`01/05/2026` → `2026-05-01` é a mesma
 * data) e voltar à data já avisada: por aquele valor a regra já cumpriu o papel.
 *
 * ═══ O EVENTO É DIRIGIDO A UMA REGRA ═══
 *
 * Duas regras do mesmo gatilho com `dias` diferentes são o caso que manda no
 * desenho (240 dias antes do casamento, 60 depois dele). O motor casa regra por
 * `event_type`, então um evento que não dissesse PARA QUAL regra vale acordaria
 * as duas: a confirmação de entrega sairia junto com o aviso de 240 dias. Por
 * isso o payload leva `rule_id` — e `lib/automation/engine.ts` o respeita.
 *
 * ═══ O QUE NÃO FOI MEDIDO ═══
 *
 * O custo de varrer o `custom_fields` numa base grande. Não há índice para o
 * caminho `custom_fields->>campo` (nenhum campo do funil tem), e o recorte por
 * `pipeline_id` é o que segura o trabalho. O `or` do PostgREST estreita o
 * conjunto pelas duas formas que o produto grava (ISO e `dd/mm/aaaa`) e o
 * filtro de verdade é o TypeScript (`casaNaData`), mas o plano de execução numa
 * tabela de milhões de linhas não foi exercitado.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  ORCAMENTO_DA_VARREDURA_MS,
  TAMANHO_DO_LOTE,
  diaLocal,
  eHoraDaVarredura,
  fusoDaOrganizacao,
  lerHistoricoComNovaTentativa,
} from "@/lib/automation/cron-de-data";
import {
  GATILHO_DE_DATA_DO_FUNIL,
  casaNaData,
  chaveDeDisparo,
  chaveDeDisparoComValor,
  configDoGatilhoDeData,
  diaAlvo,
  diaBrasileiro,
} from "@/lib/automation/gatilho-de-data-do-funil";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { createSupabaseDataDoNegocioDb, varrerDatasDasAutomacoes } from "@/lib/automacoes/varredura-de-data";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { TAMANHO_DA_PAGINA, lerPorCursor } from "@/lib/supabase/pagina";

export const dynamic = "force-dynamic";

/** A forma crua de `crm_leads.custom_fields` — jsonb sem esquema declarado. */
type CamposDoNegocio = Record<string, unknown> | null;

/**
 * `organização:dia` que a rodada da hora marcada não terminou por falta de tempo. A
 * hora só acontece uma vez por dia, então a rodada da hora seguinte as retoma; quem
 * já foi avisado é barrado pelo `event_log`. Em memória: se o processo reiniciar
 * nesse intervalo, elas ficam sem o aviso do dia, e o log do corte diz quais.
 */
const naoTerminadas = new Set<string>();

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const agora = new Date();

  // As AUTOMAÇÕES com gatilho "Data de um campo do negócio" (lote 3) iniciam
  // execução direto pelo `fn_automacao_iniciar`, sem evento: cada uma tem o
  // próprio horário e a origem determinística torna a rodada idempotente. As
  // regras antigas, abaixo, seguem com o evento dirigido por `rule_id`.
  let automacoes = { automacoes: 0, candidatos: 0, iniciadas: 0, ignoradas: 0, falhas: 0 };
  try {
    automacoes = await varrerDatasDasAutomacoes(createSupabaseDataDoNegocioDb(admin), agora);
  } catch (err) {
    logger.error("[lead-date-field-due] varredura das automações falhou", {
      error: err instanceof Error ? err.message : String(err),
      requestId,
    });
  }
  if (automacoes.iniciadas > 0) {
    await audit({
      action: "automacao.data_do_negocio_sweep_run",
      resourceType: "followup_flow_pointer",
      metadata: { ...automacoes },
      requestId,
    });
  }

  const { data: regras, error: erroRegras } = await admin
    .from("automation_rules")
    .select("id, organization_id, trigger_config")
    .eq("trigger_event", GATILHO_DE_DATA_DO_FUNIL)
    .eq("is_active", true);

  if (erroRegras) {
    logger.error("[lead-date-field-due] consulta de regras falhou", {
      error: erroRegras.message,
      requestId,
    });
    return fail("internal_error", "Falha ao buscar regras.", 500, { requestId });
  }

  const todasAsRegras = regras ?? [];
  if (todasAsRegras.length === 0) {
    return ok(
      { organizacoes: 0, regras: 0, examinados: 0, emitidos: 0, pulados: {}, automacoes },
      { requestId },
    );
  }

  const orgsComRegra = [...new Set(todasAsRegras.map((r) => r.organization_id as string))];
  const { data: organizacoes, error: erroOrganizacoes } = await buscaEmLotes(orgsComRegra, (lote) =>
    lerHistoricoComNovaTentativa(() => admin.from("organizations").select("id, timezone").in("id", lote)),
  );
  if (erroOrganizacoes) {
    logger.error("[lead-date-field-due] consulta de organizações falhou", {
      error: erroOrganizacoes.message,
      requestId,
    });
    return fail("internal_error", "Falha ao buscar organizações.", 500, { requestId });
  }
  let regrasAvaliadas = 0;

  let emitidos = 0;
  let examinados = 0;
  const pulados: Record<string, number> = {};
  const pular = (motivo: string, quantos = 1) => {
    pulados[motivo] = (pulados[motivo] ?? 0) + quantos;
  };

  for (const organizacao of organizacoes) {
    const org = organizacao.id as string;
    const fuso = fusoDaOrganizacao(organizacao.timezone as string | null);

    let hojeLocal: string;
    try {
      // `partesNoFuso` lança em fuso inexistente, de propósito: uma organização
      // com o campo digitado errado não pode derrubar a varredura das outras.
      hojeLocal = diaLocal(agora, fuso);
      // `delete` responde se ela tinha ficado da hora anterior.
      const retomada = naoTerminadas.delete(`${org}:${hojeLocal}`);
      if (!retomada && !eHoraDaVarredura(agora, fuso)) continue;
    } catch {
      pular("fuso_invalido");
      continue;
    }

    for (const regra of todasAsRegras) {
      if (regra.organization_id !== org) continue;
      if (regrasAvaliadas > 0 && Date.now() - agora.getTime() > ORCAMENTO_DA_VARREDURA_MS) {
        naoTerminadas.add(`${org}:${hojeLocal}`);
        pular("sem_tempo");
        logger.warn("[lead-date-field-due] sem tempo, a organização continua na próxima hora", {
          organization_id: org,
          requestId,
        });
        break;
      }
      regrasAvaliadas += 1;

      const config = configDoGatilhoDeData(regra.trigger_config);
      if (!config) {
        // Linha torta (preenchida à mão, ou de antes de a tela existir) não
        // casa com nada, e não impede as irmãs de rodar.
        pular("config_invalida");
        continue;
      }

      const alvo = diaAlvo(hojeLocal, config.dias);
      if (!alvo) {
        pular("config_invalida");
        continue;
      }

      const { linhas: candidatos, erro } = await lerPorCursor<{ id: string; custom_fields: unknown }>((ultima) => {
        const consulta = admin
          .from("crm_leads")
          .select("id, custom_fields")
          .eq("organization_id", org)
          .eq("pipeline_id", config.pipeline_id)
          // Só NEGÓCIOS ABERTOS (#1540): avançar uma data de um ganho ou perdido
          // mandava o time cobrar quem já saiu do funil. É o padrão — quem quiser
          // avisar sobre fechados escreve uma regra nova quando isso existir.
          .eq("status", "open")
          // O SQL ESTREITA; o TypeScript DECIDE. As duas formas que o produto
          // grava — o ISO do formulário (e o timestamp de quem entrou por API) e
          // o `dd/mm/aaaa` da importação — viram um superconjunto aqui, e
          // `casaNaData` (a mesma função que os testes da parte pura exercitam)
          // é quem diz sim ou não. Sem o `or`, toda a carteira do funil viria
          // para a memória a cada rodada.
          .or(
            `custom_fields->>${config.campo}.like.*${alvo}*,custom_fields->>${config.campo}.like.*${diaBrasileiro(alvo)}*`,
          )
          // Todos: a data só casa hoje, e quem ficasse fora de um teto perderia o aviso.
          .order("id", { ascending: true })
          .limit(TAMANHO_DA_PAGINA);
        return ultima ? consulta.gt("id", ultima.id) : consulta;
      });

      if (erro !== null) {
        logger.error("[lead-date-field-due] consulta de negócios falhou", {
          organization_id: org,
          rule_id: regra.id,
          error: erro,
          requestId,
        });
        pular("consulta_falhou");
        continue;
      }

      const casam = candidatos.filter((lead) =>
        casaNaData(
          (lead.custom_fields as CamposDoNegocio)?.[config.campo],
          hojeLocal,
          config.dias,
        ),
      );
      if (casam.length === 0) continue;
      examinados += casam.length;

      // Quem já disparou ESTA regra COM ESTE VALOR não dispara de novo (#1540):
      // a mesma data continua valendo um aviso, e uma data MOVIDA rearma o
      // par (regra, negócio). Sem o valor na chave a trava era para sempre —
      // remarcou o casamento, a cobrança de 60 dias depois dele nunca saía.
      const jaEmitidos = new Set<string>();
      // Lote cujo histórico não pôde ser lido: não se sabe se já saiu, então não sai.
      const naoVerificados = new Set<string>();
      for (let i = 0; i < casam.length; i += TAMANHO_DO_LOTE) {
        const lote = casam.slice(i, i + TAMANHO_DO_LOTE).map((l) => l.id as string);
        // Uma linha por data que cada negócio já teve: o lote pode passar do teto
        // de linhas do PostgREST, que corta sem erro. Por isso pagina.
        const { linhas: anteriores, erro: erroHistorico } = await lerPorCursor<{
          id: string;
          entity_id: string | null;
          payload: unknown;
        }>((ultima) =>
          lerHistoricoComNovaTentativa(() => {
            const consulta = admin
              .from("event_log")
              .select("id, entity_id, payload")
              .eq("organization_id", org)
              .eq("event_type", GATILHO_DE_DATA_DO_FUNIL)
              // Primeira coluna do `event_log_entity_idx`; é o que a emissão abaixo grava.
              .eq("entity_kind", "crm_lead")
              .eq("payload->>rule_id", regra.id)
              .in("entity_id", lote)
              .order("id", { ascending: true })
              .limit(TAMANHO_DA_PAGINA);
            return ultima ? consulta.gt("id", ultima.id) : consulta;
          }),
        );
        if (erroHistorico !== null) {
          logger.error("[lead-date-field-due] consulta do histórico falhou", {
            organization_id: org,
            rule_id: regra.id,
            error: erroHistorico,
            requestId,
          });
          for (const id of lote) naoVerificados.add(id);
          pular("historico_falhou", lote.length);
          continue;
        }
        for (const anterior of anteriores) {
          const valor = (anterior.payload as { valor?: unknown } | null)?.valor;
          const leadId = anterior.entity_id as string;
          if (valor === undefined || valor === null) {
            // Linha anterior à #1540: sem valor não há como rearmar, e DESERDIR
            // a trava antiga reemitiria o aviso de todo par já avisado no
            // primeiro deploy. A regra antiga continua valendo para quem já
            // disparou; o rearme vale para o que disparar daqui pra frente.
            jaEmitidos.add(chaveDeDisparo(regra.id, leadId));
            continue;
          }
          jaEmitidos.add(chaveDeDisparoComValor(regra.id, leadId, valor));
        }
      }

      const verificados = casam.filter((lead) => !naoVerificados.has(lead.id as string));
      const novos = verificados
        .filter(
          (lead) =>
            !jaEmitidos.has(
              chaveDeDisparoComValor(
                regra.id,
                lead.id as string,
                (lead.custom_fields as CamposDoNegocio)?.[config.campo],
              ),
            ) &&
            !jaEmitidos.has(chaveDeDisparo(regra.id, lead.id as string)),
        )
        .map((lead) => ({
          id: lead.id as string,
          valor: (lead.custom_fields as CamposDoNegocio)?.[config.campo] ?? null,
        }));
      if (novos.length < verificados.length) pular("ja_emitido", verificados.length - novos.length);

      for (const candidato of novos) {
        const { error: erroEvento } = await admin.rpc("emit_event" as never, {
          p_event_type: GATILHO_DE_DATA_DO_FUNIL,
          p_entity_kind: "crm_lead",
          p_entity_id: candidato.id,
          // `rule_id` é o que faz o evento valer só para a regra que o pediu:
          // sem ele, a regra irmã de `dias` diferente rodaria junto.
          p_payload: {
            rule_id: regra.id,
            pipeline_id: config.pipeline_id,
            campo: config.campo,
            dias: config.dias,
            local_date: hojeLocal,
            date: alvo,
            // O VALOR que casou — é ele quem entra na trava e permite o rearme
            // quando a data muda (#1540).
            valor: candidato.valor,
          },
          p_metadata: { actor_kind: "system", source: "cron/lead-date-field-due" },
          p_organization_id: org,
        });
        if (erroEvento) {
          logger.error("[lead-date-field-due] emit_event falhou", {
            organization_id: org,
            rule_id: regra.id,
            lead_id: candidato.id,
            error: erroEvento.message,
            requestId,
          });
          pular("emissao_falhou");
          continue;
        }
        emitidos += 1;
      }
    }
  }

  // Rodada que não emitiu nada NÃO é mutação, e não audita — a lei está no
  // CLAUDE.md §Audit log, e `tests/unit/cron-audita-so-quando-ha-efeito.test.ts`
  // varre o AST de toda rota deste diretório atrás de `audit` incondicional.
  if (emitidos > 0) {
    await audit({
      action: "lead.data_do_funil_emitida",
      resourceType: "automation_rule",
      metadata: { emitidos, examinados, pulados },
      requestId,
    });
  }

  return ok(
    {
      organizacoes: organizacoes.length,
      regras: todasAsRegras.length,
      examinados,
      emitidos,
      pulados,
      automacoes,
    },
    { requestId },
  );
}

export const GET = handle;
export const POST = handle;
