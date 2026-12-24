/**
 * GET /api/v1/pipelines/[id]/board
 *
 * Returns the full board snapshot for the Kanban: pipeline metadata + active
 * stages (ordered by position) + open leads (excluding archived). All RLS-
 * filtered to the caller's org via cookie session.
 *
 * Why this exists: previously useBoard hit supabase-js directly from the
 * browser. The auth cookie is httpOnly, which the browser Supabase client
 * cannot read — auth.uid() came back null and RLS dropped the pipeline row,
 * surfacing as PostgREST "Cannot coerce result to a single JSON object"
 * (PGRST116). Routing through the API ensures the server-side cookie reader
 * runs, same as every other authed query.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, ok, falhaInterna } from "@/lib/api/wrappers";
import { etiquetasEfetivas } from "@/lib/contacts/etiquetas-efetivas";
import { requireRole } from "@/lib/auth/require-role";
import { supportWriteError } from "@/lib/impersonate/support";
import { chavesRestritasDaOrganizacao } from "@/lib/campos/chaves-restritas";
import {
  chavesRestritasDosCampos,
  leitorVeCamposRestritos,
  recortarLinha,
  recortarSettingsDoFunil,
  unirChavesRestritas,
} from "@/lib/campos/recorte-por-papel";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  roteiaProximasAcoes,
  type EstadoDoContato,
  type PropostaAmbigua,
} from "@/lib/leads/next-action";
import type { LeadCandidate } from "@/lib/leads/active-lead";
import { COLUNA_DO_CURSOR, lerNegociosDoFunil } from "@/lib/leads/leitura-do-funil";
import {
  anexarCargoEEmpresaDoContato,
  anexarDadosDoContato,
  type LinhaDoContatoNoQuadro,
} from "@/lib/kanban/dados-do-contato";
import { linhasDoCartao, type CampoDoCartao } from "@/lib/kanban/linhas-do-cartao";
import type { LeitorDosCampos } from "@/lib/campos/recorte-por-papel";
import {
  anexarAnexosAosNegocios,
  type LinhaDoAnexoNoQuadro,
} from "@/lib/kanban/anexos-no-card";
import { camposDeArquivoDoNegocio } from "@/lib/leads/campos-do-funil";
import { diasDeRecorte, recortaEncerradosAntigos } from "@/lib/kanban/recorte-de-encerrados";
import { ocultaLevadosParaOutroFunil } from "@/lib/kanban/levados-para-outro-funil";
import { anexarTarefasAosNegocios, type LinhaDaTarefaNoQuadro } from "@/lib/kanban/tarefas-no-quadro";
import {
  idsDasEtapasEscondidas,
  PARAMETRO_INCLUIR_FECHADOS,
  pedeFechados,
} from "@/lib/kanban/ganhos-e-perdidos";
import { ehUuid } from "@/lib/query/cursor-seguro";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginadoEmLotes } from "@/lib/supabase/pagina";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { idsDeContatosPessoaisCompletos } from "@/app/api/v1/conversations/_handler";
import type { BoardData, Pipeline, Stage } from "@/lib/kanban/types";
import type { Lead } from "@/lib/types/leads";
import { lerMotivosDaOrganizacao, settingsComMotivosDaOrganizacao } from "@/lib/leads/motivos-da-organizacao";
import { ocultarProvaMetaNaResposta } from "@/lib/leads/prova-meta-lead-submitted";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

/**
 * Anexa a identidade do agente dono (nome + versão publicada) aos leads que têm
 * `owner_kind='ai'`.
 *
 * **Sem filtro de `is_active`/`archived_at` de propósito.** Quem é o dono é
 * pergunta de EXIBIÇÃO e vale para qualquer agente: desativar um bot não pode
 * transformar os negócios dele em cards anônimos. A lista de agentes que PODEM
 * receber um lead (o picker, `/api/v1/ai/agents/assignable`) é outra pergunta e
 * lá os filtros estão certos.
 *
 * `organization_id` é filtrado explicitamente — vem do pipeline já validado pela
 * RLS do caller, nunca do body.
 */
async function withOwnerAgents(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  const agentIds = [
    ...new Set(
      leads
        .filter((l) => l.owner_kind === "ai" && l.owner_agent_id)
        .map((l) => l.owner_agent_id as string),
    ),
  ];
  if (agentIds.length === 0) return { leads, error: null };

  const { data: agents, error: agentsErr } = await supabase
    .from("ai_agents")
    .select("id, name, published_version_id")
    .eq("organization_id", organizationId)
    .in("id", agentIds);
  if (agentsErr) return { leads, error: agentsErr.message };

  const agentRows = (agents ?? []) as Array<{
    id: string;
    name: string;
    published_version_id: string | null;
  }>;

  const publishedIds = agentRows
    .map((a) => a.published_version_id)
    .filter((v): v is string => !!v);
  const versionById = new Map<string, number>();
  if (publishedIds.length > 0) {
    const { data: versions, error: versionsErr } = await supabase
      .from("ai_agent_versions")
      .select("id, version_number")
      .eq("organization_id", organizationId)
      .in("id", publishedIds);
    if (versionsErr) return { leads, error: versionsErr.message };
    for (const v of (versions ?? []) as Array<{ id: string; version_number: number }>) {
      versionById.set(v.id, v.version_number);
    }
  }

  const byId = new Map(agentRows.map((a) => [a.id, a]));
  return {
    leads: leads.map((lead) => {
      if (lead.owner_kind !== "ai" || !lead.owner_agent_id) return lead;
      const agent = byId.get(lead.owner_agent_id);
      if (!agent) return lead;
      return {
        ...lead,
        owner_agent: {
          id: agent.id,
          name: agent.name,
          version_number: agent.published_version_id
            ? (versionById.get(agent.published_version_id) ?? null)
            : null,
        },
      };
    }),
    error: null,
  };
}

/**
 * Anexa a próxima ação proposta pelo agente aos leads que a receberam.
 *
 * Os candidatos são buscados por CONTATO na org inteira, e não só neste
 * pipeline: `resolveActiveLeadForContact` precisa enxergar todos os negócios
 * abertos da pessoa para poder chamar de ambíguo o que é ambíguo. Recortando a
 * lista por pipeline, dois negócios ambíguos em boards diferentes apareceriam
 * como um único negócio em cada board, e os dois exibiriam a mesma proposta.
 */
/**
 * Abre um item de caixa por proposta sem dono — no máximo um por contato.
 *
 * Deduplicado por (kind, ref_id, status='open') porque o board é lido a cada
 * refresh: sem isto, um contato ambíguo produziria um item por render até a
 * caixa virar ruído e ninguém mais olhar.
 *
 * Falha aqui NÃO derruba o board: o aviso é importante, mas menos que a tela
 * abrir. O erro sobe para o Sentry pelo caminho normal de exceção não tratada
 * do handler — o que não pode é o usuário perder o board por causa do aviso.
 */
async function avisaAmbiguas(
  organizationId: string,
  ambiguas: PropostaAmbigua[],
): Promise<void> {
  if (ambiguas.length === 0) return;

  // A Central é escrita só pelo servidor (migration 1314); a organização é a do funil, já lido pela RLS.
  const admin = createAdminClient();

  const { data: jaAbertos } = await buscaEmLotes(
    ambiguas.map((a) => a.contact_id),
    (lote) =>
      admin
        .from("agent_inbox_items")
        .select("ref_id")
        .eq("organization_id", organizationId)
        .eq("kind", "next_action_ambiguous")
        .eq("status", "open")
        .in("ref_id", lote),
  );
  const abertos = new Set(
    ((jaAbertos ?? []) as Array<{ ref_id: string }>).map((r) => r.ref_id),
  );

  const novos = ambiguas
    .filter((a) => !abertos.has(a.contact_id))
    .map((a) => ({
      organization_id: organizationId,
      kind: "next_action_ambiguous",
      severity: "warn",
      title: `A IA propôs uma próxima ação, mas o contato tem ${a.candidateIds.length} negócios abertos`,
      body: `Proposta: "${a.texto}". Escolha a qual negócio ela pertence — o sistema não adivinha para não executar no negócio errado.`,
      ref_kind: "contact",
      ref_id: a.contact_id,
      status: "open",
    }));
  if (novos.length === 0) return;

  await admin.from("agent_inbox_items").insert(novos);
}

/**
 * Anexa o score aos leads que o têm — LEFT JOIN, nunca INNER.
 *
 * Score ausente é estado legítimo (sinal insuficiente, cenário 17). Um INNER
 * apagaria do quadro justamente os leads sem sinal, que são os que mais
 * precisam de atenção humana — o oposto do que o produto existe para fazer.
 *
 * A faixa vem PERSISTIDA e é entregue como está: recalculá-la aqui (ou na UI)
 * ignoraria a histerese e devolveria o card piscando na fronteira, no único
 * lugar onde o CHECK de coerência não alcança.
 */
async function withScores(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  if (leads.length === 0) return { leads, error: null };

  const { data, error } = await buscaEmLotes(
    leads.map((l) => l.id),
    (lote) =>
      supabase
        .from("crm_lead_scores")
        .select(
          "lead_id, ai_probability, ai_probability_reason, ai_probability_band, ai_probability_evidence, ai_probability_at",
        )
        .eq("organization_id", organizationId)
        .in("lead_id", lote),
  );
  if (error) return { leads, error: error.message };

  const porLead = new Map<string, NonNullable<Lead["score"]>>();
  for (const row of (data ?? []) as Array<{
    lead_id: string;
    ai_probability: number | string | null;
    ai_probability_reason: string | null;
    ai_probability_band: string | null;
    ai_probability_evidence: { factors?: unknown } | null;
    ai_probability_at: string | null;
  }>) {
    // `numeric` chega como string no supabase-js; `null` continua null — e a
    // diferença entre null e 0 é justamente o que não pode se perder aqui.
    if (row.ai_probability === null || row.ai_probability_band === null) continue;
    const factors = Array.isArray(row.ai_probability_evidence?.factors)
      ? (row.ai_probability_evidence.factors as NonNullable<Lead["score"]>["factors"])
      : [];
    porLead.set(row.lead_id, {
      probability: Number(row.ai_probability),
      reason: row.ai_probability_reason ?? "",
      band: row.ai_probability_band as NonNullable<Lead["score"]>["band"],
      factors,
      at: row.ai_probability_at,
    });
  }

  return {
    leads: leads.map((lead) => {
      const score = porLead.get(lead.id);
      return score ? { ...lead, score } : lead;
    }),
    error: null,
  };
}

/**
 * Anexa a conversa mais recente do contato — o atalho do quadro para o inbox.
 *
 * LEFT, como o score: lead sem contato (criado à mão, vindo de webhook) e
 * contato sem conversa são estados normais, e sumir com esses cards do quadro
 * seria esconder justamente os que ninguém atendeu ainda.
 *
 * A MAIS RECENTE por contato, não todas: o card mostra uma linha, e escolher na
 * UI exigiria trazer o histórico inteiro de cada lead para descartar quase tudo.
 *
 * Ordena por `last_message_at` e fica com a primeira de cada contato — as
 * conversas já vêm ordenadas, então o primeiro visto é o mais recente.
 *
 * A MESMA consulta traz os marcadores de TODAS as conversas do contato
 * (`conversation_tags`, a terceira caixa — decisão do dono, doc 40, 19/09).
 * Aqui e não numa função própria porque ela já lê cada conversa do contato:
 * uma coluna a mais custa bytes; outra consulta com a mesma lista de ids na URL
 * custaria outra ida ao banco por quadro aberto.
 */
async function withConversas(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  const contactIds = [...new Set(leads.map((l) => l.contact_id).filter((c): c is string => !!c))];
  if (contactIds.length === 0) return { leads, error: null };

  // Em lotes, e a ordem continua valendo para o que importa: as conversas de um
  // contato caem todas no mesmo lote, e é DENTRO do contato que "a primeira vista
  // vence" lê a ordem.
  // O `provider` da conexão: conversa de rede social abre direto no card, sem a
  // escolha de conexão (que é de telefone).
  // Paginada: um contato tem uma conversa por conexão, e 100 contatos podem
  // passar das 1.000 linhas que o PostgREST devolve por consulta.
  const { linhas, erro } = await lerPaginadoEmLotes<{
    id: string;
    contact_id: string;
    last_message_preview: string | null;
    last_message_at: string | null;
    unread_count_for_assignee: number | null;
    tags: string[] | null;
    /** Objeto na resposta; o tipo inferido do embed diz lista. */
    channel_sessions?: unknown;
  }>(contactIds, (lote, inicio, fim, contar) =>
    supabase
      .from("conversations")
      .select(
        "id, contact_id, last_message_preview, last_message_at, unread_count_for_assignee, tags, channel_sessions:channel_session_id(provider)",
        contar ? { count: "exact" } : undefined,
      )
      .eq("organization_id", organizationId)
      .in("contact_id", lote)
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .order("id")
      .range(inicio, fim),
  );
  if (erro !== null) return { leads, error: erro };

  const porContato = new Map<string, NonNullable<Lead["conversa"]>>();
  const marcadoresPorContato = new Map<string, Set<string>>();
  for (const row of linhas) {
    // Os marcadores somam TODAS as conversas; a linha do card é só a mais recente.
    for (const tag of row.tags ?? []) {
      const doContato = marcadoresPorContato.get(row.contact_id) ?? new Set<string>();
      doContato.add(tag);
      marcadoresPorContato.set(row.contact_id, doContato);
    }
    // Primeira vista vence: a consulta já veio ordenada por atividade.
    if (porContato.has(row.contact_id)) continue;
    porContato.set(row.contact_id, {
      id: row.id,
      preview: row.last_message_preview,
      last_message_at: row.last_message_at,
      unread: row.unread_count_for_assignee ?? 0,
      provider: (row.channel_sessions as { provider?: string | null } | null | undefined)?.provider ?? null,
    });
  }

  return {
    leads: leads.map((lead) => {
      if (!lead.contact_id) return lead;
      const conversa = porContato.get(lead.contact_id);
      const marcadores = marcadoresPorContato.get(lead.contact_id);
      return {
        ...lead,
        // `null`, nunca ausente: contato sem conversa é "não há conversa", e é
        // assim que o card e o dossiê sabem mostrar "Abrir conversa" (#1993).
        // Ausente (`undefined`) fica para o lead SEM contato, que sai acima.
        conversa: conversa ?? null,
        // Vazio não vira campo, como `contact_tags`: o payload não engorda.
        ...(marcadores && marcadores.size > 0 ? { conversation_tags: [...marcadores] } : {}),
      };
    }),
    error: null,
  };
}

/**
 * Anexa os marcadores do CONTATO — a outra caixa de marcador do produto.
 *
 * O filtro de marcador do quadro lia só `crm_leads.tags`, escrita em "Editar
 * lead". Quem marca a PESSOA (no Inbox ou na ficha) escreve em `contacts.tags`,
 * e esse marcador não chegava ao quadro: não filtrava e nem aparecia na lista
 * de opções. É o mesmo desencontro que o Inbox tinha no filtro dele.
 *
 * LEFT, como o score e a conversa: negócio sem contato é estado normal, e o
 * card dele não pode sumir do quadro por não ter marcador de pessoa.
 *
 * Marcador vazio não vira campo: `contact_tags` só é escrito quando há alguma
 * etiqueta, para o payload do quadro não engordar com array vazio em todo card.
 *
 * A MESMA leitura de `contacts` também alimenta telefone, e-mail e links do card
 * (`anexarDadosDoContato`): uma consulta por quadro, não duas. E, quando o funil
 * pôs cargo ou empresa no cartão ("Editar cartão"), os dois saem dessa mesma
 * leitura (`anexarCargoEEmpresaDoContato`), já sem o campo restrito.
 */
async function withMarcadoresDoContato(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leadsDoQuadro: Lead[],
  cartao: {
    linhas: readonly CampoDoCartao[];
    restritas: ReadonlySet<string>;
    leitor: LeitorDosCampos | null | undefined;
  },
): Promise<{ leads: Lead[]; error: string | null }> {
  const contactIds = [
    ...new Set(leadsDoQuadro.map((l) => l.contact_id).filter((c): c is string => !!c)),
  ];
  // Sem contato nenhum: a lista efetiva é só a do negócio, normalizada.
  if (contactIds.length === 0) {
    return {
      leads: leadsDoQuadro.map((lead) => ({
        ...lead,
        tags: etiquetasEfetivas(null, lead.tags ?? []),
        tags_do_negocio: lead.tags ?? [],
      })),
      error: null,
    };
  }

  const { data, error } = await buscaEmLotes(contactIds, (lote) =>
    supabase
      .from("contacts")
      .select("id, tags, phone_number, email, custom_fields, is_anonymized")
      .eq("organization_id", organizationId)
      .in("id", lote),
  );
  if (error) return { leads: leadsDoQuadro, error: error.message };

  const linhas = (data ?? []) as Array<{ id: string; tags: string[] | null } & LinhaDoContatoNoQuadro>;
  const leads = anexarCargoEEmpresaDoContato(anexarDadosDoContato(leadsDoQuadro, linhas), linhas, cartao);

  const porContato = new Map<string, string[]>();
  // `contact_tags` vai para TODO negócio cujo contato foi lido, mesmo vazio
  // (parte 2a): o editor do funil grava a lista inteira do contato partindo
  // dele, e "ausente" precisa querer dizer "não sei", nunca "nenhuma".
  for (const row of linhas) {
    porContato.set(row.id, row.tags ?? []);
  }

  // `tags` vira a lista EFETIVA (contato + negócio, normalizada — migration
  // 1180); `tags_do_negocio` guarda a coluna crua para quem EDITA a etiqueta
  // do negócio (o editor grava a lista inteira em `crm_leads.tags`).
  return {
    leads: leads.map((lead) => {
      const contact_tags = lead.contact_id ? porContato.get(lead.contact_id) : undefined;
      const tags_do_negocio = lead.tags ?? [];
      const tags = etiquetasEfetivas(contact_tags ?? null, tags_do_negocio);
      return contact_tags
        ? { ...lead, tags, tags_do_negocio, contact_tags }
        : { ...lead, tags, tags_do_negocio };
    }),
    error: null,
  };
}

async function withNextActions(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
  defaultPipelineId: string | null,
  /** Aviso de ambiguidade é escrita: só a sessão que pode escrever o abre. */
  abreAvisos: boolean,
): Promise<{ leads: Lead[]; error: string | null }> {
  const contactIds = [
    ...new Set(leads.map((l) => l.contact_id).filter((c): c is string => !!c)),
  ];
  if (contactIds.length === 0) return { leads, error: null };

  const [{ data: estados, error: estadosErr }, { linhas: candidatos, erro: candErr }] =
    await Promise.all([
      buscaEmLotes(contactIds, (lote) =>
        supabase
          .from("lead_state")
          .select("contact_id, next_action, next_action_seq, updated_at")
          .eq("organization_id", organizationId)
          .in("contact_id", lote)
          .not("next_action", "is", null),
      ),
      lerPaginadoEmLotes<LeadCandidate & { contact_id: string | null }>(
        contactIds,
        (lote, inicio, fim, contar) =>
          supabase
            .from("crm_leads")
            .select(
              "id, organization_id, pipeline_id, status, last_activity_at, created_at, contact_id",
              contar ? { count: "exact" } : undefined,
            )
            .eq("organization_id", organizationId)
            .eq("status", "open")
            .in("contact_id", lote)
            .order("id")
            .range(inicio, fim),
      ),
    ]);
  if (estadosErr) return { leads, error: estadosErr.message };
  if (candErr !== null) return { leads, error: candErr };
  if (!estados || estados.length === 0) return { leads, error: null };

  const { porLead, ambiguas } = roteiaProximasAcoes(
    estados as EstadoDoContato[],
    candidatos,
    { defaultPipelineId },
  );

  // Recusar o palpite não pode virar silêncio: a proposta que não achou dono vai
  // para a caixa, onde um humano desambigua. Escrever a partir de um GET não é
  // bonito, e é deliberado — a ambiguidade só EXISTE quando se olha o conjunto
  // de negócios abertos AGORA, e é aqui que esse olhar acontece. Fazer no
  // momento da escrita da proposta perderia o caso em que o segundo negócio
  // nasce depois dela.
  // O acompanhamento administrativo de somente leitura também só lê.
  if (abreAvisos) await avisaAmbiguas(organizationId, ambiguas);

  if (porLead.size === 0) return { leads, error: null };

  return {
    leads: leads.map((lead) => {
      const acao = porLead.get(lead.id);
      return acao ? { ...lead, next_action: acao } : lead;
    }),
    error: null,
  };
}

/**
 * Anexa o resumo das tarefas EM ABERTO de cada negócio — o selo do card.
 *
 * Uma leitura de `crm_tasks` para o quadro inteiro, em lotes de ids como as
 * outras: o card não pode custar uma consulta por negócio. Só as abertas vêm do
 * banco, porque é só o que o selo conta; a régua de "aberta" e "atrasada" é a
 * mesma da lista do dossiê (`lib/kanban/tarefas-no-quadro.ts`).
 *
 * Erro de leitura derruba o quadro com 500, como as outras etapas desta rota:
 * um quadro que some com o selo em silêncio diria "nenhuma tarefa pendente"
 * justamente no dia em que não sabe.
 */
async function withTarefas(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
): Promise<{ leads: Lead[]; error: string | null }> {
  const leadIds = leads.map((l) => l.id);
  if (leadIds.length === 0) return { leads, error: null };

  const { linhas, erro } = await lerPaginadoEmLotes<LinhaDaTarefaNoQuadro & { id: string }>(
    leadIds,
    (lote, inicio, fim, contar) =>
      supabase
        .from("crm_tasks")
        .select("id, lead_id, due_date, status", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .in("lead_id", lote)
        .in("status", ["pending", "in_progress"])
        .order("id")
        .range(inicio, fim),
  );
  if (erro !== null) return { leads, error: erro };

  return {
    leads: anexarTarefasAosNegocios(leads, linhas),
    error: null,
  };
}

/**
 * Anexa a cada negócio do quadro o que os campos `file` do funil têm (#2829).
 *
 * Uma leitura de `crm_lead_attachments` para o quadro inteiro, em lotes de ids
 * como as outras etapas: o card não pode custar uma consulta por negócio.
 *
 * Funil SEM campo `file` sai daqui sem consultar nada — o `file` é a única forma
 * de haver anexo de campo personalizado, e quem nunca criou um não paga nem a
 * ida ao banco nem um byte na resposta.
 *
 * Erro de leitura derruba o quadro com 500, como as outras etapas: um quadro que
 * escondesse o anexo em silêncio diria "nenhum documento" justamente no dia em
 * que não sabe — e é a trava de etapa seguinte (fatia 2 da #2829) que vai
 * depender desta contagem para deixar o negócio andar.
 */
async function withAnexos(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  leads: Lead[],
  campos: ReturnType<typeof camposDeArquivoDoNegocio>,
): Promise<{ leads: Lead[]; error: string | null }> {
  if (leads.length === 0 || campos.length === 0) return { leads, error: null };

  const leadIds = leads.map((l) => l.id);
  const chaves = campos.map((campo) => campo.key);

  const { linhas, erro } = await lerPaginadoEmLotes<LinhaDoAnexoNoQuadro>(
    leadIds,
    (lote, inicio, fim, contar) =>
      supabase
        .from("crm_lead_attachments")
        .select(
          "lead_id, field_key, id, file_name, mime_type, file_size, created_at",
          contar ? { count: "exact" } : undefined,
        )
        .eq("organization_id", organizationId)
        .in("lead_id", lote)
        .in("field_key", chaves)
        .order("created_at", { ascending: true })
        .order("id")
        .range(inicio, fim),
  );
  if (erro !== null) return { leads, error: erro };

  return {
    leads: anexarAnexosAosNegocios(leads, linhas, campos) as Lead[],
    error: null,
  };
}

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id: pipelineId } = await ctx.params;

  const supabase = await createClient();
  // D-092: a leitura passa pelo gate único (papel efetivo e MFA da sessão), não
  // só pela RLS: ela não olha o nível da sessão.
  const authz = await requireRole("viewer", { requestId, resource: "pipelines" });
  if (!authz.ok) return authz.response;
  const authUser = authz.user;
  const t = (texto: string) => traduzir(texto, authUser?.idioma ?? "pt-BR");

  // ─── PERDIDOS FORA, POR PADRÃO (21 e 22/12/2026) ─────────────────────
  // As colunas de perda só vêm com `?incluir_fechados=1` — o botão
  // "Exibir perdidos" da barra de filtros. A de Ganho vem sempre. Sem elas, a leitura (e tudo
  // o que cada negócio puxa depois: contato, conversas, tarefas, score) cai na
  // proporção do histórico do funil. Ver `lib/kanban/ganhos-e-perdidos.ts`.
  //
  // Por isso as etapas vêm ANTES dos negócios, e não em paralelo: o filtro é
  // pelos ids das etapas de perda, que só a leitura das etapas conhece.
  // Trazem-se TODAS as etapas mesmo escondendo a coluna: "Mover para…", o
  // dossiê e a ação em lote seguem oferecendo Ganho e Perdido.
  const incluirFechados = pedeFechados(req.nextUrl.searchParams.get(PARAMETRO_INCLUIR_FECHADOS));
  const [{ data: pipeline, error: pipelineErr }, { data: stages, error: stagesErr }] =
    await Promise.all([
      supabase.from("crm_pipelines").select("*").eq("id", pipelineId).maybeSingle(),
      supabase
        .from("crm_stages")
        .select("*")
        .eq("pipeline_id", pipelineId)
        .eq("is_archived", false)
        .order("position"),
    ]);
  const etapasEscondidas = incluirFechados
    ? []
    : idsDasEtapasEscondidas((stages ?? []) as Stage[]);

  // Lidos por PÁGINAS: o PostgREST corta toda resposta em 1.000 linhas sem erro,
  // e o negócio que passasse disso sumia do quadro calado. A consulta é montada
  // inteira a cada página, com os mesmos filtros; falha em qualquer uma é 500.
  // A ordem (`position_in_stage`, com `id` de DESEMPATE — #3461) e o cursor moram
  // em `lerNegociosDoFunil`. O filtro de organização vai em toda página: é a
  // primeira coluna dos índices do funil, e o quadro é sempre o da ativa.
  const { linhas: leadsLidos, erro: leadsErr } = await lerNegociosDoFunil<Lead>(() => {
    let consulta = supabase
      .from("crm_leads")
      .select(`*, ${COLUNA_DO_CURSOR}`)
      .eq("organization_id", authz.org.orgId)
      .eq("pipeline_id", pipelineId)
      .neq("status", "archived");
    if (etapasEscondidas.length > 0) {
      // `stage_id` é NOT NULL: o `not in` não perde negócio sem etapa.
      consulta = consulta.not("stage_id", "in", `(${etapasEscondidas.join(",")})`);
    }
    return consulta;
  });

  // O `?lead=` (o dossiê que o link pediu) abre mesmo quando o negócio está numa
  // coluna escondida — a mesma exceção do recorte de encerrados abaixo. Só é
  // lido quando é uuid (vai num filtro) e quando a leitura de cima não o trouxe.
  let leads = leadsLidos;
  const leadPedido = req.nextUrl.searchParams.get("lead");
  if (
    !leadsErr &&
    etapasEscondidas.length > 0 &&
    ehUuid(leadPedido) &&
    !leadsLidos.some((l) => l.id === leadPedido)
  ) {
    const { data: doLink } = await supabase
      .from("crm_leads")
      .select("*")
      .eq("id", leadPedido)
      .eq("organization_id", authz.org.orgId)
      .eq("pipeline_id", pipelineId)
      .neq("status", "archived")
      .maybeSingle();
    if (doLink) leads = [...leadsLidos, doLink as Lead];
  }

  if (pipelineErr) return falhaInterna("internal_error", pipelineErr, { requestId });
  if (stagesErr) return falhaInterna("internal_error", stagesErr, { requestId });
  if (leadsErr) return falhaInterna("internal_error", leadsErr, { requestId });
  // O funil é lido só pelo id (a RLS deixa ver o de TODA organização de que o usuário é membro),
  // e o papel aplicado adiante é o da organização ATIVA. Funil de outra organização responde 404,
  // igual ao inexistente: senão quem é admin em A e atendente em B leria o quadro de B recortado
  // como admin.
  if (!pipeline || (pipeline as Pipeline).organization_id !== authz.org.orgId) {
    return fail("resource_not_found", t("Pipeline não encontrado."), 404, { requestId });
  }

  // Contato pessoal some do board mas a linha continua no banco (spec 21, etapa
  // 8, decisão 2 — critério 4): o card não é listado e volta ao desmarcar, com
  // o histórico intacto. Filtro em memória sobre a lista já lida: o board traz o
  // funil inteiro, então nada se perde por filtrar depois de ler. NUNCA `delete`.
  const pessoais = await idsDeContatosPessoaisCompletos(
    supabase,
    (pipeline as Pipeline).organization_id,
  );
  if (pessoais.erro !== null) return falhaInterna("internal_error", pessoais.erro, { requestId });
  const leadsVisiveis = leads.filter(
    (l) => l.contact_id === null || !pessoais.ids.has(l.contact_id),
  );

  // ─── O RECORTE DE ENCERRADOS ANTIGOS (#2995) ────────────────────────────
  // A opção é POR FUNIL (`crm_pipelines.settings.ocultar_encerrados_dias`,
  // lida do pipeline que a consulta acima já trouxe) e vem desligada: chave
  // ausente devolve `null` e o quadro segue trazendo tudo, como sempre trouxe.
  //
  // Mesmo lugar e mesma técnica do filtro de contato pessoal acima — em MEMÓRIA,
  // sobre a lista já lida —, e pelo mesmo motivo: o quadro lê o funil inteiro
  // (`lerNegociosDoFunil`), então filtrar depois de ler
  // não perde nada e evita uma segunda ida ao banco só para saber a opção antes
  // de buscar. É pergunta de EXIBIÇÃO: a linha continua no banco com o
  // histórico intacto, e desligar a opção a traz de volta inteira. Nada aqui
  // apaga, arquiva ou mexe em `status`.
  //
  // O `?lead=` é o negócio que o link pediu (o dossiê abre por ele): fica mesmo
  // antigo. Ele só é comparado com a lista JÁ filtrada acima, então não traz de
  // volta nada que o filtro de contato pessoal tirou.
  // A origem que o antigo "levar para outro funil" encerrou como perdida
  // (`moved_to_another_pipeline`) não aparece nem conta na coluna de Perdido: o
  // negócio segue vivo no outro funil (decisão de 07/12/2026). Mesma técnica e
  // mesma exceção do `?lead=` do recorte abaixo; a linha continua no banco.
  const leadDoLink = req.nextUrl.searchParams.get("lead");
  const leadsDoQuadro = recortaEncerradosAntigos(
    ocultaLevadosParaOutroFunil(leadsVisiveis, leadDoLink),
    diasDeRecorte((pipeline as Pipeline).settings),
    new Date(),
    leadDoLink,
  );

  const leadsWithOwner = await withOwnerAgents(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsDoQuadro,
  );
  if (leadsWithOwner.error) {
    return falhaInterna("internal_error", leadsWithOwner.error, { requestId });
  }

  const { data: pipelinePadrao } = await supabase
    .from("crm_pipelines")
    .select("id")
    .eq("organization_id", (pipeline as Pipeline).organization_id)
    .eq("is_default", true)
    .maybeSingle();

  const leadsComAcao = await withNextActions(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsWithOwner.leads,
    (pipelinePadrao as { id: string } | null)?.id ?? null,
    supportWriteError(authUser.support) === null,
  );
  if (leadsComAcao.error) {
    return falhaInterna("internal_error", leadsComAcao.error, { requestId });
  }

  const leadsComScore = await withScores(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComAcao.leads,
  );
  if (leadsComScore.error) {
    return falhaInterna("internal_error", leadsComScore.error, { requestId });
  }

  // As tarefas entram NO MEIO da cadeia, e não no fim: a resposta continua
  // saindo de `withMarcadoresDoContato`, a última etapa que as cercas do quadro
  // vigiam (`kanban-atalho-conversa`, `funil-mostra-dados-do-cliente`,
  // `funil-filtro-de-tag-le-as-duas-caixas`). A ordem não muda o resultado: cada
  // etapa só acrescenta o próprio campo ao lead.
  const leadsComTarefas = await withTarefas(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComScore.leads,
  );
  if (leadsComTarefas.error) {
    return fail("internal_error", leadsComTarefas.error, 500, { requestId });
  }

  // Os anexos dos campos `file` (#2829) entram ANTES da conversa e dos
  // marcadores, que seguem sendo a última etapa vigiada pelas cercas do quadro
  // (`kanban-atalho-conversa`, `funil-mostra-dados-do-cliente`). Cada etapa só
  // acrescenta o próprio campo ao lead, então a ordem não muda o resultado.
  const leadsComAnexos = await withAnexos(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComTarefas.leads,
    camposDeArquivoDoNegocio((pipeline as Pipeline).settings),
  );
  if (leadsComAnexos.error) {
    return fail("internal_error", leadsComAnexos.error, 500, { requestId });
  }

  const leadsComConversa = await withConversas(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComAnexos.leads,
  );
  if (leadsComConversa.error) {
    return falhaInterna("internal_error", leadsComConversa.error, { requestId });
  }

  // 1015: campo não público (definição e valor) só sai para administrador. A projeção em
  // `settings.fields` traz o `publico: false` de todos os campos da organização.
  const papel = authz.org.role;
  const restritas = chavesRestritasDosCampos(((pipeline as Pipeline).settings as { fields?: unknown } | null)?.fields);

  // Cargo e empresa do CARTÃO saem do `custom_fields` do CONTATO, e a chave restrita pode estar
  // declarada em outro funil: para quem não é administrador, valem as chaves restritas da
  // ORGANIZAÇÃO inteira. Ilegíveis → 500 (fail-closed), nunca o valor sem recorte.
  const linhasDoCartaoDoFunil = linhasDoCartao((pipeline as Pipeline).settings);
  let restritasDoCartao: ReadonlySet<string> = restritas;
  if (
    (linhasDoCartaoDoFunil.includes("cargo") || linhasDoCartaoDoFunil.includes("empresa")) &&
    !leitorVeCamposRestritos(papel)
  ) {
    const lidas = await chavesRestritasDaOrganizacao(supabase, authz.org.orgId, requestId);
    if (!lidas.ok) return falhaInterna("internal_error", "chaves restritas ilegíveis", { requestId });
    restritasDoCartao = unirChavesRestritas(restritas, lidas.chaves);
  }

  const leadsComMarcadores = await withMarcadoresDoContato(
    supabase,
    (pipeline as Pipeline).organization_id,
    leadsComConversa.leads,
    { linhas: linhasDoCartaoDoFunil, restritas: restritasDoCartao, leitor: papel },
  );
  if (leadsComMarcadores.error) {
    return falhaInterna("internal_error", leadsComMarcadores.error, { requestId });
  }

  // 1021: os motivos de perda são da ORGANIZAÇÃO. O quadro entrega o settings EFETIVO
  // (`lost_reasons` = lista da organização), e a janela de perder, o filtro e a categoria do quadro
  // leem daqui sem mudar (`useMotivosDePerdaDoFunil`, `categoriaDoMotivo`).
  const motivosDaOrganizacao = await lerMotivosDaOrganizacao(supabase, (pipeline as Pipeline).organization_id);
  const board: BoardData = {
    pipeline: {
      ...(pipeline as Pipeline),
      settings: settingsComMotivosDaOrganizacao(
        recortarSettingsDoFunil((pipeline as Pipeline).settings, papel),
        motivosDaOrganizacao,
      ),
    } as Pipeline,
    stages: (stages ?? []) as Stage[],
    ganhos_e_perdidos_ocultos: !incluirFechados,
    leads: leadsComMarcadores.leads.map(
      (lead) =>
        recortarLinha(
          ocultarProvaMetaNaResposta(lead as unknown as Record<string, unknown>),
          restritas,
          papel,
        ) as unknown as Lead,
    ),
  };

  return ok(board, { requestId });
}
