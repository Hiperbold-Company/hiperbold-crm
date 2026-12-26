/**
 * OS DOIS GATILHOS POR TEMPO (issue #1540) — a varredura.
 *
 * `lead.silent_for` (N dias sem mensagem, com direção) e `lead.stage_stale`
 * (N dias na mesma etapa) são AUSÊNCIA de acontecimento: silêncio não gera
 * linha nenhuma no `event_log`, então ninguém os emite — só o relógio. Este
 * cron existe para transformar a parada em ACONTECIMENTO, e quem decide o que
 * fazer com ele é a automação da organização (etiqueta, tarefa, mover o card).
 *
 * ═══ O MODELO É O DA `lead-date-field-due` ═══
 *
 * Regras primeiro, organização depois (só quem tem regra ATIVA paga a
 * varredura), trava no `event_log` pelo par `regra:negócio:ÂNCORA`, evento
 * DIRIGIDO a uma regra pelo `rule_id` no payload. O que muda é a âncora:
 *
 *   - silêncio: o instante da última mensagem da direção escolhida
 *     (`conversations.last_*_at`), ou o nascimento do negócio;
 *   - etapa parada: `crm_leads.stage_changed_at` (carimbada por trigger, 0071).
 *
 * A âncora é o REARME: mensagem nova muda a âncora, card arrastado muda a
 * âncora, e a trava volta a deixar a regra elegível — uma tarefa por EPISÓDIO
 * de silêncio, e não "uma tarefa para sempre" (o defeito que este par de
 * gatilhos foi desenhado para não repetir).
 *
 * ═══ POR QUE NÃO HORA LOCAL ═══
 *
 * O gatilho de data do funil só age na hora da organização porque "hoje" é uma
 * data no fuso de quem opera. Silêncio e etapa parada são DURAÇÃO medida em
 * relógio de máquina (`agora - âncora >= N*24h`), e duração não tem fuso — a
 * varredura pode rodar de hora em hora para toda organização.
 *
 * ═══ PROTEÇÃO DE AGENDA ═══
 *
 * Opt-in por regra (`proteger_pela_agenda`): negócio com compromisso futuro não
 * gera lembrete, pelo MESMO caminho das ações de mensagem
 * (`lib/agenda/protecao-followup.ts`). Opt-in porque há operação que quer o
 * lembrete mesmo com reunião marcada — e a recusa seria invisível.
 *
 * ═══ A JANELA DE RELÓGIO DA REGRA (#4595) ═══
 *
 * Opcional por regra (`agenda`): "só na sexta às 18h", lida no fuso da
 * ORGANIZAÇÃO. A espera (N dias) continua sendo medida como sempre — o que a
 * janela decide é QUANDO a varredura aceita avaliar a regra, e não há segunda
 * régua de disparo: a chave do `event_log` continua sendo a âncora, então uma
 * semana sem mensagem gera UM lembrete, mesmo com a janela semanal. Sem
 * `agenda`, nada muda: a primeira rodada depois do prazo dispara.
 *
 * A hora da agenda abre a janela, que vai até o fim daquele dia (no fuso da
 * organização): se a rodada das 18h falhar, a das 19h recupera. A âncora no
 * `event_log` é o que impede a segunda emissão, não a hora.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { protecaoAgendaSupabase } from "@/lib/agenda/protecao-followup";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  ORCAMENTO_DA_VARREDURA_MS,
  TAMANHO_DO_LOTE,
  TETO_POR_ORGANIZACAO,
  eHoraDoDisparoDaAgenda,
  fusoDaOrganizacao,
  lerHistoricoComNovaTentativa,
} from "@/lib/automation/cron-de-data";
import {
  GATILHO_ETAPA_PARADA,
  GATILHO_SILENCIO,
  ancoraDaEsperaDoCliente,
  ancoraDaEtapa,
  ancoraDoSilencio,
  chaveDeDisparoTemporal,
  colunaDaDirecao,
  configDaEtapaParada,
  configDoSilencio,
  janelaDoSilencio,
  naoDisparadosTemporais,
} from "@/lib/automation/gatilhos-de-tempo";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { TAMANHO_DA_PAGINA, lerPorCursor } from "@/lib/supabase/pagina";

export const dynamic = "force-dynamic";

type Regra = {
  id: string;
  organization_id: string;
  trigger_event: string;
  trigger_config: unknown;
};

type Candidato = { leadId: string; contactId: string | null; ancora: string };

/** Página do histórico: o teto de linhas por resposta do PostgREST. */
const PAGINA_DO_HISTORICO = 1_000;

/** A mesma divisão dos crons irmãos: lotes de 50, teto por organização. */
function emLotes<T>(itens: T[], tamanho: number): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) lotes.push(itens.slice(i, i + tamanho));
  return lotes;
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const agora = new Date();

  const { data: regras, error: erroRegras } = await admin
    .from("automation_rules")
    .select("id, organization_id, trigger_event, trigger_config")
    .in("trigger_event", [GATILHO_SILENCIO, GATILHO_ETAPA_PARADA])
    .eq("is_active", true);

  if (erroRegras) {
    logger.error("[lead-time-triggers] consulta de regras falhou", {
      error: erroRegras.message,
      requestId,
    });
    return fail("internal_error", "Falha ao buscar regras.", 500, { requestId });
  }

  const todasAsRegras = (regras ?? []) as Regra[];
  if (todasAsRegras.length === 0) {
    return ok({ organizacoes: 0, regras: 0, examinados: 0, emitidos: 0, pulados: {} }, { requestId });
  }

  const orgsComRegra = [...new Set(todasAsRegras.map((r) => r.organization_id))];
  const { data: organizacoes, error: erroOrganizacoes } = await buscaEmLotes(orgsComRegra, (lote) =>
    lerHistoricoComNovaTentativa(() => admin.from("organizations").select("id, timezone").in("id", lote)),
  );
  if (erroOrganizacoes) {
    logger.error("[lead-time-triggers] consulta de organizações falhou", {
      error: erroOrganizacoes.message,
      requestId,
    });
    return fail("internal_error", "Falha ao buscar organizações.", 500, { requestId });
  }
  // A fila começa numa organização diferente a cada hora: com a rodada parando no
  // tempo, começar sempre pela mesma deixaria as do fim sem varredura para sempre.
  organizacoes.sort((a, b) => (a.id < b.id ? -1 : 1));
  const primeira = Math.floor(agora.getTime() / 3_600_000) % Math.max(organizacoes.length, 1);
  const daVez = [...organizacoes.slice(primeira), ...organizacoes.slice(0, primeira)];
  let regrasAvaliadas = 0;

  let emitidos = 0;
  let examinados = 0;
  const pulados: Record<string, number> = {};
  const pular = (motivo: string, quantos = 1) => {
    pulados[motivo] = (pulados[motivo] ?? 0) + quantos;
  };

  for (const organizacao of daVez) {
    const org = organizacao.id as string;
    // O fuso é o da ORGANIZAÇÃO (#4595): a janela de relógio da regra é lida no
    // calendário de quem a escreveu, nunca no do contêiner — que em Docker é
    // UTC e faria "sexta às 18h" disparar às 15h de Brasília.
    const fuso = fusoDaOrganizacao(organizacao.timezone as string | null);

    for (const regra of todasAsRegras) {
      if (regra.organization_id !== org) continue;
      if (regrasAvaliadas > 0 && Date.now() - agora.getTime() > ORCAMENTO_DA_VARREDURA_MS) {
        pular("sem_tempo");
        continue;
      }
      regrasAvaliadas += 1;

      const ehSilencio = regra.trigger_event === GATILHO_SILENCIO;
      const silencio = ehSilencio ? configDoSilencio(regra.trigger_config) : null;
      const etapa = ehSilencio ? null : configDaEtapaParada(regra.trigger_config);
      if ((ehSilencio && !silencio) || (!ehSilencio && !etapa)) {
        // Linha torta (preenchida à mão, ou de antes de a tela existir) não
        // casa com nada e não impede as irmãs de rodar.
        pular("config_invalida");
        continue;
      }

      // ═══ A JANELA DE RELÓGIO DA REGRA (#4595, saída 2) ═══
      //
      // "Só na sexta às 18h" é uma restrição de QUANDO avaliar, e não de quanto
      // esperar: o prazo (N dias) continua sendo medido como sempre. Sem
      // `agenda` a pergunta nem é feita — é o modo de antes desta feature, e é o
      // que toda regra gravada antes dela tem.
      const agenda = (silencio ?? etapa)?.agenda ?? null;
      if (agenda) {
        try {
          if (!eHoraDoDisparoDaAgenda(agenda, agora, fuso)) {
            pular("fora_da_agenda");
            continue;
          }
        } catch {
          // Fuso inexistente na organização: sem saber que horas são lá, a
          // regra não dispara (falha fechada) e as outras organizações seguem —
          // o mesmo tratamento de `lead-date-field-due`.
          pular("fuso_invalido");
          continue;
        }
      }

      const candidatos: Candidato[] = [];

      // ═══ O TETO É O TAMANHO DA PÁGINA, NÃO O FIM DA VARREDURA (#1540) ═══
      //
      // `limit(TETO)` sem cursor varre os 200 mais ANTIGOS e para ali. Em 201
      // negócios abertos em silêncio, os 200 mais antigos voltam a ocupar a
      // janela a cada rodada como `ja_emitido`, e o mais novo nunca recebe o
      // evento: a regra está salva, o operador espera, e nada acontece — sem
      // erro e sem log. O cursor (`id > último`) anda página a página até o
      // fim do conjunto, e a ordem é por `id`, que é TOTAL: `created_at` empatado
      // (mesmo segundo, importação em lote) deixaria a página seguinte repetir
      // ou pular linha.
      //
      // Por que o corte não vai para o SQL no silêncio: a âncora é a última
      // MENSAGEM, que pode ser anterior ao próprio negócio (contato que já
      // falava antes de o card nascer). `created_at <= agora - N dias`
      // deixaria de fora justamente o contato que nunca respondeu. Na etapa
      // parada o corte JÁ está no SQL (`stage_changed_at <= corte`), porque
      // ali a âncora é a coluna filtrada.
      let falhouNaConsulta = false;

      if (silencio) {
        const coluna = colunaDaDirecao(silencio.direcao);
        let cursor: string | null = null;

        for (;;) {
          let consulta = admin
            .from("crm_leads")
            .select("id, contact_id, created_at")
            .eq("organization_id", org)
            .eq("status", "open")
            .not("contact_id", "is", null)
            .order("id", { ascending: true })
            .limit(TETO_POR_ORGANIZACAO);
          if (cursor) consulta = consulta.gt("id", cursor);
          if (silencio.pipeline_id) consulta = consulta.eq("pipeline_id", silencio.pipeline_id);

          const { data: leads, error } = await consulta;
          if (error) {
            logger.error("[lead-time-triggers] consulta de negócios falhou", {
              organization_id: org,
              rule_id: regra.id,
              error: error.message,
              requestId,
            });
            pular("consulta_falhou");
            falhouNaConsulta = true;
            break;
          }
          if (!leads?.length) break;

          const contatos = [...new Set(leads.map((l) => l.contact_id as string))];
          // As conversas da PÁGINA, não das páginas juntas: o `.in()` do
          // PostgREST é uma lista na URL, e junção de páginas num só `in()`
          // trocaria o teto por um URL que o banco recusa.
          //
          // Todas elas: um contato tem várias, e a que ficasse fora do teto de
          // linhas do PostgREST podia ser a mais recente, a que decide a âncora.
          const { linhas: conversas, erro: erroConversas } = await lerPorCursor<{ id: string }>((ultima) => {
            const consulta = admin
              .from("conversations")
              .select(`id, contact_id, ${coluna}`)
              .eq("organization_id", org)
              .in("contact_id", contatos)
              .order("id", { ascending: true })
              .limit(TAMANHO_DA_PAGINA);
            return (ultima ? consulta.gt("id", ultima.id) : consulta) as unknown as PromiseLike<{
              data: Array<{ id: string }> | null;
              error: { message: string } | null;
            }>;
          });
          if (erroConversas !== null) {
            logger.error("[lead-time-triggers] consulta de conversas falhou", {
              organization_id: org,
              rule_id: regra.id,
              error: erroConversas,
              requestId,
            });
            pular("consulta_falhou");
            falhouNaConsulta = true;
            break;
          }

          // Um contato pode ter várias conversas: a âncora é a MAIS RECENTE delas.
          const ultimaPorContato = new Map<string, string>();
          for (const conversa of conversas as unknown as Array<Record<string, unknown>>) {
            const valor = conversa[coluna];
            if (typeof valor !== "string" || !valor) continue;
            const atual = ultimaPorContato.get(conversa.contact_id as string);
            if (!atual || valor > atual) ultimaPorContato.set(conversa.contact_id as string, valor);
          }

          // A janela em HORAS (#5356) mede só a espera do cliente e NUNCA cai no
          // nascimento do negócio: contato que nunca falou não é cliente
          // esperando. A janela em dias segue exatamente como era.
          const janela = janelaDoSilencio(silencio);
          for (const lead of leads) {
            const ultimaDoContato = ultimaPorContato.get(lead.contact_id as string) ?? null;
            const ancora =
              janela.unidade === "horas"
                ? ancoraDaEsperaDoCliente(ultimaDoContato, agora, janela.valor)
                : ancoraDoSilencio(
                    ultimaDoContato,
                    lead.created_at as string,
                    agora,
                    janela.valor,
                  );
            if (ancora) candidatos.push({ leadId: lead.id as string, contactId: lead.contact_id as string, ancora });
          }

          if (leads.length < TETO_POR_ORGANIZACAO) break;
          cursor = leads[leads.length - 1]!.id as string;
        }
        if (falhouNaConsulta) continue;

        if (candidatos.length && silencio.proteger_pela_agenda) {
          const protecoes = await protecaoAgendaSupabase(
            admin,
            org,
            candidatos.map((c) => c.contactId!).filter(Boolean),
            agora,
          );
          let bloqueados = 0;
          for (const candidato of [...candidatos]) {
            const protecao = candidato.contactId ? protecoes.get(candidato.contactId) : undefined;
            if (protecao?.adiar) {
              bloqueados += 1;
              candidatos.splice(candidatos.indexOf(candidato), 1);
            }
          }
          if (bloqueados) pular("agenda", bloqueados);
        }
      } else if (etapa) {
        const corte = new Date(agora.getTime() - etapa.dias * 86_400_000).toISOString();
        let cursor: string | null = null;

        for (;;) {
          let consulta = admin
            .from("crm_leads")
            .select("id, contact_id, stage_changed_at")
            .eq("organization_id", org)
            .eq("status", "open")
            .not("stage_changed_at", "is", null)
            .lte("stage_changed_at", corte)
            .order("id", { ascending: true })
            .limit(TETO_POR_ORGANIZACAO);
          if (cursor) consulta = consulta.gt("id", cursor);
          if (etapa.pipeline_id) consulta = consulta.eq("pipeline_id", etapa.pipeline_id);
          if (etapa.stage_id) consulta = consulta.eq("stage_id", etapa.stage_id);

          const { data: leads, error } = await consulta;
          if (error) {
            logger.error("[lead-time-triggers] consulta de negócios falhou", {
              organization_id: org,
              rule_id: regra.id,
              error: error.message,
              requestId,
            });
            pular("consulta_falhou");
            falhouNaConsulta = true;
            break;
          }

          for (const lead of leads ?? []) {
            const ancora = ancoraDaEtapa(lead.stage_changed_at as string | null, agora, etapa.dias);
            if (ancora) candidatos.push({ leadId: lead.id as string, contactId: lead.contact_id as string | null, ancora });
          }

          if (!leads || leads.length < TETO_POR_ORGANIZACAO) break;
          cursor = leads[leads.length - 1]!.id as string;
        }
        if (falhouNaConsulta) continue;

        if (candidatos.length && etapa.proteger_pela_agenda) {
          const contatos = candidatos.map((c) => c.contactId).filter((c): c is string => Boolean(c));
          const protecoes = await protecaoAgendaSupabase(admin, org, contatos, agora);
          for (const candidato of [...candidatos]) {
            const protecao = candidato.contactId ? protecoes.get(candidato.contactId) : undefined;
            if (protecao?.adiar) {
              candidatos.splice(candidatos.indexOf(candidato), 1);
              pular("agenda");
            }
          }
        }
      }

      if (candidatos.length === 0) continue;
      examinados += candidatos.length;

      // Quem já disparou ESTA regra COM A MESMA ÂNCORA não dispara de novo.
      //
      // O histórico guarda uma linha por EPISÓDIO e nunca é apagado: um lote de
      // negócios antigos passa do teto de linhas do PostgREST, que corta sem
      // erro. Por isso pagina, e só a página VAZIA é o fim: a instalação pode
      // ter um teto menor que o pedido.
      //
      // Lote cujo histórico não pôde ser lido não emite. Nada é gravado sobre
      // ele, então a rodada seguinte o reavalia.
      const jaEmitidos = new Set<string>();
      const verificados: Candidato[] = [];
      for (const lote of emLotes(candidatos, TAMANHO_DO_LOTE)) {
        let ultimoId: string | null = null;
        let mensagemDoErro: string | null = null;
        for (;;) {
          const aPartirDe: string | null = ultimoId;
          const { data: anteriores, error: erroHistorico } = await lerHistoricoComNovaTentativa(() => {
            const consulta = admin
              .from("event_log")
              .select("id, entity_id, payload")
              .eq("organization_id", org)
              .eq("event_type", regra.trigger_event)
              // Primeira coluna do `event_log_entity_idx`; é o que a emissão abaixo grava.
              .eq("entity_kind", "crm_lead")
              .eq("payload->>rule_id", regra.id)
              .in("entity_id", lote.map((c) => c.leadId))
              .order("id", { ascending: true })
              .limit(PAGINA_DO_HISTORICO);
            return aPartirDe ? consulta.gt("id", aPartirDe) : consulta;
          });
          if (erroHistorico) {
            mensagemDoErro = erroHistorico.message;
            break;
          }
          if (!anteriores?.length) break;
          for (const anterior of anteriores) {
            const payload = anterior.payload as { ancora?: unknown } | null;
            if (typeof payload?.ancora !== "string" || !payload.ancora) continue;
            jaEmitidos.add(chaveDeDisparoTemporal(regra.id, anterior.entity_id as string, payload.ancora));
          }
          ultimoId = anteriores[anteriores.length - 1]!.id as string;
        }
        if (mensagemDoErro !== null) {
          logger.error("[lead-time-triggers] consulta do histórico falhou", {
            organization_id: org,
            rule_id: regra.id,
            error: mensagemDoErro,
            requestId,
          });
          pular("historico_falhou", lote.length);
          continue;
        }
        verificados.push(...lote);
      }

      const novos = naoDisparadosTemporais(verificados, jaEmitidos, regra.id);
      if (novos.length < verificados.length) pular("ja_emitido", verificados.length - novos.length);

      for (const candidato of novos) {
        const { error: erroEvento } = await admin.rpc("emit_event" as never, {
          p_event_type: regra.trigger_event,
          p_entity_kind: "crm_lead",
          p_entity_id: candidato.leadId,
          // `rule_id` faz o evento valer só para a regra que o pediu; `ancora`
          // é a trava — a varredura seguinte lê os dois do `event_log`.
          p_payload: {
            rule_id: regra.id,
            dias: silencio?.dias ?? etapa?.dias ?? null,
            // A janela pode ser em horas (#5356): o consumidor precisa saber a
            // unidade, senão lê `dias: null` e não sabe de quanto tempo se trata.
            horas: silencio?.horas ?? null,
            ancora: candidato.ancora,
            ...(silencio
              ? { direcao: silencio.direcao, silencio_desde: candidato.ancora }
              : { etapa_desde: candidato.ancora }),
          },
          p_metadata: { actor_kind: "system", source: "cron/lead-time-triggers" },
          p_organization_id: org,
        });
        if (erroEvento) {
          logger.error("[lead-time-triggers] emit_event falhou", {
            organization_id: org,
            rule_id: regra.id,
            lead_id: candidato.leadId,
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

  // Rodada que não emitiu NÃO é mutação e não audita — a lei está no CLAUDE.md
  // §Audit log (`cron-audita-so-quando-ha-efeito` varre as rotas deste dir).
  if (emitidos > 0) {
    await audit({
      action: "lead.gatilho_de_tempo_emitido",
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
    },
    { requestId },
  );
}

export const GET = handle;
export const POST = handle;
