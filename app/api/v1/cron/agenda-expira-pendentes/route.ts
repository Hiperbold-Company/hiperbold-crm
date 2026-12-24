/**
 * O PEDIDO QUE NINGUÉM DECIDIU LIBERA O HORÁRIO.
 *
 * Um tipo de agendamento com `requires_confirmation` cria o compromisso em
 * `pending`, e `pending` OCUPA o horário — medido: o slot some da lista de
 * livres e uma segunda marcação no mesmo horário é recusada com
 * `agenda_horario_indisponivel`. É a garantia que faz o modo "o cliente pede, uma
 * pessoa confirma" funcionar: entre o pedido e a conferência, ninguém mais leva
 * aquele horário.
 *
 * O que faltava é o outro lado dessa garantia. Sem expiração, **indecisão vira
 * horário travado para sempre**: o pedido que ninguém abriu segura a agenda por
 * semanas, e o efeito é indistinguível de agenda cheia — o próximo cliente ouve
 * "não tenho horário" por causa de um pedido abandonado.
 *
 * ═══ O PRAZO É EM HORAS, E NÃO "A VIRADA DO DIA" ═══
 *
 * A especificação de origem dizia "expira na virada do dia". Não segui, e o
 * motivo é medido: aquela regra vinha de duas migrations que **nunca foram
 * aplicadas** no sistema de origem — ela nunca rodou, então não há comportamento
 * a preservar, só uma escolha a fazer.
 *
 * E ela tem um defeito que só aparece no uso: um pedido feito às 23h expiraria
 * em uma hora, de madrugada, antes de qualquer pessoa acordar para decidir. O
 * prazo em horas trata todo pedido igual, independentemente da hora em que
 * chegou.
 *
 * `pending_expires_after_minutes` é por organização, com default de 24h — quem
 * confere a fila uma vez por dia não perde nada.
 *
 * ═══ O QUE ESTA ROTA NÃO FAZ ═══
 *
 * **Não fala com o cliente.** Expirar é operação interna: a pessoa pediu, não
 * confirmaram, e o horário voltou para a prateleira. Mandar "seu pedido
 * expirou" é uma decisão de produto diferente, e cara — seria a primeira
 * mensagem automática do sistema a dar má notícia.
 *
 * **Não fecha o caso.** O pedido do cliente vive em `agent_cases`, que é outra
 * coisa: quem confere continua vendo que alguém pediu horário, e pode remarcar.
 * O que expira é a RESERVA, não o pedido.
 *
 * **Não toca no que já foi decidido.** Só `pending`. `confirmed`, `cancelled`,
 * `completed` e `no_show` estão fora do filtro — e o `.eq("status","pending")`
 * do UPDATE é a segunda barreira, para o caso de alguém confirmar entre a
 * leitura e a escrita.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { agendaSettingsSchema, MIN_AGENDA_PENDING_EXPIRY_MINUTES } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { buscaEmLotes, IDS_POR_LOTE } from "@/lib/supabase/em-lotes";
import { autorizaCron } from "@/lib/auth/cron-auth";

export const dynamic = "force-dynamic";

/**
 * Teto de EXPIRADOS por rodada (e tamanho da página). A varredura roda a cada
 * 15 min; sobra volta na seguinte. Pedido ainda no prazo não gasta este teto.
 */
const LIMITE_DA_VARREDURA = 500;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const agora = new Date();

  // Nenhuma organização expira pedido mais novo que o mínimo do schema.
  const corte = new Date(
    agora.getTime() - MIN_AGENDA_PENDING_EXPIRY_MINUTES * 60_000,
  ).toISOString();

  // O prazo é POR ORGANIZAÇÃO, então o corte fino não cabe no SQL. A leitura
  // PAGINA: só com a primeira página, muitos pedidos antigos ainda no prazo
  // (organização de prazo longo) escondiam o vencido mais novo de outra, que
  // segurava o horário. O cursor leva `id` porque vários pedidos podem ter o
  // mesmo `created_at`.
  const prazoPorOrg = new Map<string, number>();
  const expirados: string[] = [];
  let examinados = 0;
  let mantidos = 0;
  let cursor: { created_at: string; id: string } | null = null;

  while (expirados.length < LIMITE_DA_VARREDURA) {
    let consulta = admin
      .from("calendar_appointments")
      .select("id, organization_id, created_at, starts_at")
      .eq("status", "pending")
      .lte("created_at", corte);
    if (cursor) {
      consulta = consulta.or(
        `created_at.gt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.gt.${cursor.id})`,
      );
    }
    const { data, error } = await consulta
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(LIMITE_DA_VARREDURA);

    if (error) {
      logger.error("[agenda-expira-pendentes] consulta falhou", { error: error.message, requestId });
      return fail("internal_error", "Falha ao buscar pendentes.", 500, { requestId });
    }
    const linhas = data ?? [];
    const ultima = linhas[linhas.length - 1];
    if (!ultima) break;
    cursor = { created_at: ultima.created_at, id: ultima.id };

    // Um SELECT por organização presente, não um por linha.
    const orgs = [...new Set(linhas.map((l) => l.organization_id))].filter(
      (id) => !prazoPorOrg.has(id),
    );
    const { data: configs, error: erroConfigs } = await buscaEmLotes(orgs, (lote) =>
      admin.from("organizations").select("id, settings").in("id", lote),
    );
    if (erroConfigs) {
      logger.error("[agenda-expira-pendentes] prazos não lidos", {
        error: erroConfigs.message,
        requestId,
      });
      return fail("internal_error", "Falha ao buscar pendentes.", 500, { requestId });
    }
    for (const o of configs) {
      const s = (o.settings as { agenda?: unknown } | null)?.agenda;
      prazoPorOrg.set(o.id, agendaSettingsSchema.parse(s ?? {}).pending_expires_after_minutes);
    }

    for (const linha of linhas) {
      if (expirados.length === LIMITE_DA_VARREDURA) break;
      examinados += 1;
      const prazo = prazoPorOrg.get(linha.organization_id);
      const nasceu = Date.parse(linha.created_at);
      // `prazo` ausente: organização que sumiu entre as duas consultas. Não
      // decide nada por ela.
      if (prazo === undefined || Number.isNaN(nasceu) || nasceu + prazo * 60_000 > agora.getTime()) {
        mantidos += 1;
        continue;
      }
      expirados.push(linha.id);
    }
  }

  if (expirados.length === 0) {
    return ok({ examinados, expirados: 0, mantidos }, { requestId });
  }

  // `.eq("status","pending")` de novo: se alguém confirmou entre a leitura e
  // aqui, o UPDATE não alcança a linha — e é isso que se quer. Cancelar um
  // compromisso que acabou de ser confirmado seria o pior desfecho possível
  // desta rota.
  //
  // `cancelled_at` é obrigatório: a constraint
  // `calendar_appointments_cancelamento_coerente` recusa `cancelled` sem ele, e
  // sem o campo o UPDATE inteiro falhava e nenhum horário era liberado.
  //
  // Em lotes, porque os ids vão na URL. Cada lote é um UPDATE só, e uma linha
  // recusada (gatilho, constraint) derruba as outras junto: o lote que falha é
  // repetido linha a linha, uma tentativa por linha.
  const cancelar = (ids: string[]) =>
    admin
      .from("calendar_appointments")
      .update({
        status: "cancelled",
        cancelled_at: agora.toISOString(),
        cancellation_reason: "Pedido expirado: ninguém confirmou dentro do prazo.",
      })
      .in("id", ids)
      .eq("status", "pending")
      .select("id");

  let quantos = 0;
  let falhouEscrita = false;
  for (let i = 0; i < expirados.length; i += IDS_POR_LOTE) {
    const lote = expirados.slice(i, i + IDS_POR_LOTE);
    const { data: efetivados, error: erroUpdate } = await cancelar(lote);

    if (!erroUpdate) {
      quantos += efetivados?.length ?? 0;
      continue;
    }

    logger.warn("[agenda-expira-pendentes] lote recusado, repetindo linha a linha", {
      error: erroUpdate.message,
      tentados: lote.length,
      requestId,
    });
    const recusados: Array<{ id: string; error: string }> = [];
    for (const id of lote) {
      const { data, error } = await cancelar([id]);
      if (error) recusados.push({ id, error: error.message });
      else quantos += data?.length ?? 0;
    }
    if (recusados.length > 0) {
      logger.error("[agenda-expira-pendentes] update falhou", { recusados, requestId });
      falhouEscrita = true;
    }
  }

  // Rodada que não expirou nada NÃO é mutação e não audita — a lei está no
  // CLAUDE.md §Audit log, e `cron-audita-so-quando-ha-efeito.test.ts` varre o
  // AST desta pasta atrás de `audit` incondicional.
  if (quantos > 0) {
    await audit({
      action: "agenda.pendente_expirado",
      resourceType: "calendar_appointment",
      requestId,
      metadata: { expirados: quantos, examinados },
    });
  }

  if (falhouEscrita) {
    return fail("internal_error", "Falha ao expirar pendentes.", 500, { requestId });
  }

  return ok({ examinados, expirados: quantos, mantidos }, { requestId });
}

export const GET = handle;
export const POST = handle;
