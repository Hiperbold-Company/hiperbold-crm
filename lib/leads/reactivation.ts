import type { SupabaseClient } from "@supabase/supabase-js";

import type { createAdminClient } from "@/lib/supabase/admin";

import { portaDaAplicacao } from "@/lib/db";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { registraFalhaDeAtividade } from "@/lib/leads/activity-write-failure";
import { logger } from "@/lib/logger";

/**
 * A PROPOSTA DE REATIVAÇÃO: nasce quando o negócio esfria, vence sozinha, e o
 * vencimento tem destino.
 *
 * ⚠️ O PRAZO É O CORAÇÃO DISTO, e a forma vale além daqui: promessa cujo fim
 * depende de outra pessoa agir NÃO É PRAZO — é condição. Sem um fallback
 * declarado, ela não é quebrada por decisão: **expira sozinha e ninguém percebe
 * que decidiu**. Aqui o fallback é o item de caixa, e ele existe justamente
 * para o vencimento não ser silêncio.
 *
 * ⚠️ E O VENCIMENTO NÃO MEXE NO BUCKET DE RISCO. O bucket mede SILÊNCIO DO
 * CLIENTE; ninguém falou com ele, então nada mudou do lado dele. A inação foi do
 * TIME, e misturar as duas coisas corromperia o significado do bucket — um
 * negócio pareceria mais frio porque a gente demorou a decidir, não porque o
 * cliente sumiu mais.
 */

/** Nasce sem rascunho de propósito — ver `propoeReativacao`. */
export interface PropostaCriada {
  id: string;
  leadId: string;
  expiresAt: Date;
}

/**
 * Propõe a reativação de um negócio que acabou de esfriar.
 *
 * ⚠️ O RASCUNHO NASCE VAZIO e o agente preenche depois. Se a proposta só
 * existisse com texto de LLM, uma indisponibilidade do provedor viraria
 * SILÊNCIO — e silêncio é exatamente a doença que esta wave existe para curar.
 * "Sem rascunho ainda" é um estado honesto que a tela sabe mostrar; "proposta
 * que não nasceu" não é estado nenhum, é ausência.
 *
 * Devolve `null` quando já existe proposta viva — o índice único parcial
 * garante no banco, e aqui a gente evita o erro em vez de tratá-lo.
 */
export async function propoeReativacao(
  admin: ReturnType<typeof createAdminClient>,
  input: {
    organizationId: string;
    leadId: string;
    /** A MESMA janela que definiu o esfriamento — ver o cabeçalho da 0082. */
    coldHours: number;
    now?: Date;
  },
): Promise<PropostaCriada | null> {
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + input.coldHours * 3_600_000);

  // ⚠️ NEGÓCIO SEM CONTATO NÃO RECEBE PROPOSTA, e isso não é detalhe: a
  // proposta é "retomar CONTATO", e o envio viaja por `cron_jobs`, que é
  // indexado por `contact_id`. Sem contato não há para quem enviar — a proposta
  // nasceria com um botão que não pode funcionar, e clicar nele produziria uma
  // decisão registrada sem consequência nenhuma. É a simulação de atenção pela
  // porta dos fundos.
  //
  // E não é caso de canto: 25% dos negócios não têm contato (medido na wave 6,
  // quando isso deixou o dossiê mudo). Eles continuam esfriando e aparecendo no
  // radar — o que muda é que a saída deles é humana, não automática.
  const { data: alvo } = await admin
    .from("crm_leads")
    .select("contact_id, status")
    .eq("id", input.leadId)
    .eq("organization_id", input.organizationId)
    .maybeSingle();
  const negocio = alvo as { contact_id: string | null; status: string | null } | null;
  if (!negocio?.contact_id) return null;
  // Negócio já encerrado não recebe proposta. Esta leitura fecha o caso comum;
  // a corrida com o fecho é o INSERT condicionado abaixo que fecha.
  if (negocio.status !== "open") return null;

  const { data: viva } = await admin
    .from("crm_lead_reactivations")
    .select("id")
    .eq("lead_id", input.leadId)
    .eq("organization_id", input.organizationId)
    .eq("status", "pending")
    .maybeSingle();
  if (viva) return null;

  // ⚠️ O INSERT É CONDICIONADO AO NEGÓCIO AINDA ABERTO.
  //
  // Ler o negócio e só então inserir deixava uma janela: se ele fosse fechado
  // entre as duas coisas, a proposta nascia `pending` num negócio já encerrado.
  // O gatilho do fecho (migration 1288) dispara em UPDATE de `crm_leads`; proposta que
  // nasce depois do fechamento ele não vê. Aqui quem confere o status é o
  // próprio INSERT ... SELECT: o negócio precisa estar `open`, com contato e
  // sem proposta viva. O `FOR UPDATE` segura a linha do negócio até o fim da
  // instrução — um fecho simultâneo espera, e depois ou o `WHERE` não casa
  // (fecho committou antes) ou o gatilho vê a proposta (fecho committou depois).
  //
  // `on conflict do nothing` mantém a regra da corrida entre dois ticks: o
  // índice único parcial decide, e perder não é erro — é o outro tick tendo
  // criado a mesma proposta.
  const criada = await portaDaAplicacao().queryOne<{ id: string }>(
    `insert into public.crm_lead_reactivations (lead_id, organization_id, expires_at)
     select l.id, l.organization_id, $3::timestamptz
       from public.crm_leads l
      where l.id = $1::uuid
        and l.organization_id = $2::uuid
        and l.status = 'open'
        and l.contact_id is not null
        and not exists (
          select 1
            from public.crm_lead_reactivations r
           where r.lead_id = l.id
             and r.status = 'pending'
        )
      for update of l
     on conflict do nothing
     returning id`,
    [input.leadId, input.organizationId, expiresAt.toISOString()],
  );
  if (!criada) return null;

  // NÃO emite atividade ao nascer: o esfriamento já emitiu `lead_cooled` no
  // mesmo instante, e duas linhas para um acontecimento só fariam a timeline
  // parecer que o sistema fala sozinho. A proposta aparece no CARD; o que vira
  // linha é a DECISÃO sobre ela — ou a falta dela, no vencimento.
  return { id: criada.id, leadId: input.leadId, expiresAt };
}

/**
 * Encerra a proposta viva porque o negócio voltou a andar. Sem item de caixa nem
 * linha na timeline: o retorno já tem a linha dele.
 *
 * O status é `expired` porque o CHECK da tabela só aceita
 * pending/accepted/dismissed/expired. O fechamento do negócio não passa por
 * aqui. Falha baixa e registrada: o negócio já andou.
 */
export async function encerraPropostaDeReativacao(
  admin: SupabaseClient,
  input: { organizationId: string; leadId: string; now?: Date },
): Promise<boolean> {
  const now = input.now ?? new Date();
  const { data, error } = await admin
    .from("crm_lead_reactivations")
    .update({ status: "expired", decided_at: now.toISOString() })
    .eq("organization_id", input.organizationId)
    .eq("lead_id", input.leadId)
    .eq("status", "pending") // não atropela quem decidiu no mesmo instante
    .select("id");
  if (error) {
    logger.error("reativacao.encerramento_falhou", {
      organizationId: input.organizationId,
      leadId: input.leadId,
      motivo: error.message,
    });
    return false;
  }
  return (data ?? []).length > 0;
}

export interface ResultadoDoVencimento {
  vencidas: number;
  itensDeCaixa: number;
  falhasDeAtividade: number;
}

interface PropostaVencida {
  id: string;
  lead_id: string;
  organization_id: string;
  expires_at: string;
  crm_leads: { contact_id: string | null; status: string | null } | null;
}

/**
 * Vence as propostas cujo prazo passou — o FALLBACK que impede a demanda de
 * morrer por silêncio.
 *
 * Três coisas acontecem juntas e nenhuma sozinha basta:
 *  1. a proposta sai de `pending` (some do card: acaba a simulação de atenção);
 *  2. entra uma linha na timeline (o negócio registra que ninguém decidiu —
 *     isso é acontecimento, não telemetria);
 *  3. nasce UM item de caixa com ação nomeada (a demanda ganha dono e endereço),
 *     só para negócio ainda aberto.
 *
 * Sem a 3, "some do card" recria o problema anterior: negócio parado sem
 * ninguém sabendo. Sem a 2, o dossiê não sabe explicar por que o botão sumiu.
 */
export async function venceReativacoes(
  admin: SupabaseClient,
  organizationId: string,
  now: Date = new Date(),
): Promise<ResultadoDoVencimento> {
  const { data, error } = await admin
    .from("crm_lead_reactivations")
    .select("id, lead_id, organization_id, expires_at, crm_leads(contact_id, status)")
    .eq("organization_id", organizationId)
    .eq("status", "pending")
    .lt("expires_at", now.toISOString());
  if (error) throw new Error(`vencimento de reativação: ${error.message}`);

  const vencidas = (data ?? []) as unknown as PropostaVencida[];
  const r: ResultadoDoVencimento = { vencidas: 0, itensDeCaixa: 0, falhasDeAtividade: 0 };
  if (vencidas.length === 0) return r;

  // Só as de negócio ainda aberto vão para a Central (#6517): avisar sobre card
  // já fechado ensina a ignorar o aviso. A timeline registra todas.
  // Só o id vai para o aviso: o nome é lido ao vivo na Central (LGPD, migration 1289).
  const deNegocioAberto: Array<{ id: string }> = [];

  for (const p of vencidas) {
    // `decided_at` preenchido porque o CHECK exige: status não-pendente sem
    // data seria registro que não sabe dizer quando aconteceu. Vencer É uma
    // decisão — a do relógio, na ausência da humana.
    const { error: upErr } = await admin
      .from("crm_lead_reactivations")
      .update({ status: "expired", decided_at: now.toISOString() })
      .eq("id", p.id)
      .eq("status", "pending"); // não atropela quem decidiu no mesmo instante
    if (upErr) continue;
    r.vencidas += 1;
    if (p.crm_leads?.status === "open") deNegocioAberto.push({ id: p.lead_id });

    const atividade = await emitLeadActivity(admin, {
      organizationId,
      leadId: p.lead_id,
      contactId: p.crm_leads?.contact_id ?? null,
      type: "reactivation_expired",
      sourceModule: "crm",
      sourceId: p.lead_id,
      actor: { type: "webhook_source", id: "reactivation-watcher" },
      // Nomeia o que aconteceu, não o conteúdo da proposta: o reason vai para a
      // tela, e a regra do §9 vale igual aqui.
      reason: "A sugestão de retomar contato venceu sem decisão",
      payload: { proposta_id: p.id, expires_at: p.expires_at },
    });
    if (!atividade.ok) {
      r.falhasDeAtividade += 1;
      await registraFalhaDeAtividade(admin, {
        organizationId,
        leadId: p.lead_id,
        tipo: "reactivation_expired",
        origem: "lib/leads/reactivation.venceReativacoes",
        erro: atividade.error,
      });
    }
  }

  if (deNegocioAberto.length > 0) {
    // UM item para o lote, não um por proposta: cinquenta avisos idênticos são
    // o mesmo ruído de cinquenta itens do acervo. E reusa o item aberto se já
    // houver — item que se duplica ao reprocessar é a praga que ele evita.
    const { data: jaAberto } = await admin
      .from("agent_inbox_items")
      .select("id, negocios")
      .eq("organization_id", organizationId)
      .eq("kind", "reactivation_expired")
      .eq("status", "open")
      .maybeSingle();
    // O nome do negócio não entra em lugar nenhum do aviso.
    const texto = (n: number) => ({
      title:
        n === 1
          ? "Decida sobre um negócio parado — a sugestão de retomar venceu"
          : `Decida sobre ${n} negócios parados — a sugestão de retomar venceu`,
      body:
        `${n === 1 ? "Um negócio esfriou" : `${n} negócios esfriaram`} e a sugestão de ` +
        `retomar contato ficou sem resposta até o prazo. Eles saíram do quadro para não ` +
        `parecerem em andamento. Retomar ou encerrar — as duas são decisões; deixar como ` +
        `está é a única que não é.`,
    });
    const referencia = (negocios: Array<{ id: string }>) =>
      negocios.length === 1 && negocios[0]
        ? { ref_kind: "lead", ref_id: negocios[0].id }
        : { ref_kind: "organization", ref_id: organizationId };
    if (!jaAberto) {
      const { data: item } = await admin
        .from("agent_inbox_items")
        .insert({
          organization_id: organizationId,
          kind: "reactivation_expired",
          severity: "warn",
          ...texto(deNegocioAberto.length),
          ...referencia(deNegocioAberto),
          negocios: deNegocioAberto,
        })
        .select("id")
        .maybeSingle();
      if (item) r.itensDeCaixa = 1;
    } else {
      // Aviso já aberto que cita negócios: os novos entram na mesma lista. O gravado antes da 1289
      // não cita nenhum e fica como está (a contagem dele não dá para completar).
      const { id, negocios } = jaAberto as { id: string; negocios: unknown };
      const antes = Array.isArray(negocios)
        ? negocios.flatMap((n) => (n && typeof (n as { id?: unknown }).id === "string" ? [(n as { id: string }).id] : []))
        : [];
      const todos = [...new Set([...antes, ...deNegocioAberto.map((n) => n.id)])].map((n) => ({ id: n }));
      if (antes.length > 0 && todos.length > antes.length) {
        await admin
          .from("agent_inbox_items")
          .update({ ...texto(todos.length), ...referencia(todos), negocios: todos })
          .eq("id", id)
          .eq("organization_id", organizationId);
      }
    }
  }

  return r;
}
