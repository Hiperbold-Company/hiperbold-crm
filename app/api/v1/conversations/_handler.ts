import { createAdminClient } from "@/lib/supabase/admin";
/**
 * Core handlers para /api/v1/conversations.
 *
 * Reusados pelo Route Handler REST e por MCP tools (S-13.03/04).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import { modoDaContagem, type ModoDaContagem } from "@/lib/api/contagem-com-limiar";
import { ehInstante, ehUuid } from "@/lib/query/cursor-seguro";
import { lerTudo } from "@/lib/supabase/pagina";
import type { Actor, HandlerCtx } from "@/lib/api/handlers/types";
import { audit } from "@/lib/audit";
import { colunasDeAtorNoAudit } from "@/lib/audit/ator";
import { idsDosCanaisDesativados } from "@/lib/channels/desativado";
import { traduzir } from "@/lib/i18n/dicionario";
import { CONVERSATION_TERMINAL_STATUSES } from "@/lib/schemas";
import type {
  ListConversationsQuery,
  PatchConversationInput,
} from "@/lib/schemas";
import type { Conversation, TrechoDeBusca } from "@/lib/types/messaging";
import { normalizarTermoDeBusca, termoSemAcento } from "@/lib/inbox/termo-de-busca";
import {
  TETO_DE_CONVERSAS_NA_BUSCA_DE_MENSAGENS,
  buscarConversasPorTextoDeMensagem,
} from "@/lib/inbox/busca-em-mensagens";
import { aplicarMarcadores } from "@/lib/inbox/marcador-da-conversa";
import { aplicarAguardandoResposta } from "@/lib/inbox/aguardando-resposta";
import { exigirControleDaConversa } from "@/lib/inbox/controle-da-conversa";
import { EU_NAO_RECEBO, recusouPorNaoReceber } from "@/lib/team/recebe-atendimento";

/**
 * Prepara o termo digitado para viajar dentro de um `or=` do PostgREST.
 *
 * Exportada para ser testável: o defeito que ela impede é de SINTAXE, e sintaxe
 * se verifica sem subir banco. O comportamento contra o PostgREST de verdade
 * está em `tests/e2e/`.
 */
export function termoSeguroParaOr(bruto: string): string {
  return bruto
    .trim()
    // curingas do `ilike` (Postgres)
    .replace(/[%_]/g, (m) => `\\${m}`)
    // gramática do `or=` (PostgREST) — viram o próprio curinga
    .replace(/[,()]/g, "*");
}

type SB = SupabaseClient;

/**
 * Quantos contatos a busca do Inbox casa antes de cortar.
 *
 * Não é um número estético: os ids viajam DENTRO da querystring do PostgREST
 * (`contact_id.in.(<uuid>,<uuid>,…)`), e requisição GET tem teto no gateway.
 */
const TETO_DE_CONTATOS_NA_BUSCA = 120;

/**
 * O orçamento de bytes que a lista de ids pode ocupar na URL.
 *
 * O muro real é 8.192 B na linha de requisição (Kong e nginx, ambos no default),
 * e a URL leva mais coisa além dos ids: caminho, `select` com todas as
 * `SELECT_COLS`, o filtro de organização, o `order`, o `limit` e o próprio
 * `ilike` do termo. Medido neste arquivo, com 1 id a URL já tem 892 B — então o
 * que sobra para os ids é o resto, e 5.000 B deixa folga confortável para o
 * termo de busca crescer sem que ninguém precise voltar aqui.
 *
 * Cortar por BYTES e não por quantidade é o que faz esta guarda sobreviver a
 * uma coluna nova em `SELECT_COLS` ou a um formato de id diferente.
 */
const ORCAMENTO_DE_IDS_NA_URL = 5_000;

/**
 * Corta a lista de ids no que cabe no orçamento da URL.
 *
 * Devolver menos contatos torna a busca INCOMPLETA — o que é ruim — mas devolver
 * todos torna a tela QUEBRADA, com `414` virando `500` na cara do operador. Entre
 * uma lista pobre e uma tela que não abre, a lista pobre ganha; e a diferença
 * aparece porque a busca por conteúdo (`last_message_preview`) continua rodando
 * ao lado, sem depender desta lista.
 */
function idsQueCabemNaURL(ids: string[], orcamento: number = ORCAMENTO_DE_IDS_NA_URL): string[] {
  const cabem: string[] = [];
  let bytes = 0;
  for (const id of ids) {
    // +1 pela vírgula que separa; o último sobra do lado seguro.
    const custo = id.length + 1;
    if (bytes + custo > orcamento) break;
    cabem.push(id);
    bytes += custo;
  }
  return cabem;
}

/**
 * O que um id de 36 caracteres ocupa na lista separada por vírgula (+1 da
 * vírgula). Usado para reservar o orçamento do ramo de MENSAGEM antes de
 * preencher o dos contatos.
 */
const BYTES_DE_UM_ID_NA_URL = 37;

/**
 * O que uma lista de ids JÁ ocupa do orçamento da URL.
 *
 * A busca do Inbox passou a ter TRÊS fontes de id — contato, telefone extra e,
 * desde a #1355, conversa com mensagem casada — todas dentro do mesmo `or=`.
 * Duas delas com o orçamento cheio estouram a linha de requisição em silêncio
 * (o `414` do gateway vira `500`), então quem entra depois paga o que sobrou.
 */
function bytesDaListaDeIds(ids: string[]): number {
  return ids.reduce((total, id) => total + id.length + 1, 0);
}

const SELECT_COLS = `
  id, organization_id, contact_id, channel_session_id, channel, status,
  status_changed_at, service_revision, service_closed_at, service_started_at, current_demanda_id, assigned_to_user_id, assigned_to_user_name, assignee_kind, assigned_at, last_inbound_at, awaiting_since,
  last_outbound_at, last_message_at, last_message_preview,
  unread_count_for_assignee, is_group, group_chat_id, tags, metadata,
  snooze_until, created_at, updated_at,
  bot_silenced_until, last_handoff_at, last_handoff_reason,
  comando_da_conversa,
  usable_for_rag,
  contacts:contact_id (id, display_name, name, address_book_name, phone_number, is_anonymized, tags, is_blocked, is_personal, contact_type, avatar_storage_path, avatar_updated_at, force_human),
  channel_sessions:channel_session_id (phone_number, display_name, provider, label_color, social_platform:metadata->>social_platform)
`;

/**
 * A lista INTEIRA de contatos pessoais, para quem filtra em memória (o quadro do
 * funil). As consultas que filtram no banco usam o campo calculado
 * `contato_pessoal` (migration 1290), sem lista de ids.
 */
export async function idsDeContatosPessoaisCompletos(
  supabase: SB,
  organizationId: string,
): Promise<{ ids: Set<string>; erro: string | null }> {
  const { linhas, erro } = await lerTudo<{ id: string }>((inicio, fim, contar) =>
    supabase
      .from("contacts")
      .select("id", contar ? { count: "exact" } : undefined)
      .eq("organization_id", organizationId)
      .eq("is_personal", true)
      .order("id")
      .range(inicio, fim),
  );
  return { ids: new Set(linhas.map((l) => l.id)), erro };
}

interface CursorPayload {
  sort: string | null;
  id: string;
}

function encodeCursor(p: CursorPayload): string {
  return Buffer.from(JSON.stringify(p), "utf8").toString("base64url");
}
function decodeCursor(raw: string): CursorPayload | null {
  try {
    const json = Buffer.from(raw, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as CursorPayload & { last_message_at?: string | null };
    if (!ehUuid(parsed.id)) return null;
    // `last_message_at` é o nome legado do campo de ordenação (cursores em voo
    // durante deploy); `sort` é o genérico atual (default OU fila).
    const sort = parsed.sort ?? parsed.last_message_at ?? null;
    // D-165: o `sort` entra no `.or()` como texto; só data de verdade passa.
    if (sort !== null && !ehInstante(sort)) return null;
    return { sort, id: parsed.id };
  } catch {
    return null;
  }
}

function actorAuditPayload(actor: Actor): {
  actorUserId: string | null;
  metadataActor: Record<string, unknown>;
} {
  if (actor.type === "user") {
    return { actorUserId: actor.id, metadataActor: { actor_type: "user" } };
  }
  return {
    actorUserId: null,
    metadataActor: {
      actor_type: actor.type,
      actor_id: actor.id,
      ...(actor.type === "ai_agent" && actor.api_token_id
        ? { actor_api_token_id: actor.api_token_id }
        : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

export interface ListConversationsResult {
  conversations: Conversation[];
  cursor: string | null;
  has_more: boolean;
  /**
   * Quantas conversas o bloco da busca tem ao todo. Só com `busca_em`, e só na
   * primeira página; `null` quando algum teto da busca cortou ids e a contagem
   * diria menos do que existe.
   */
  total?: number | null;
}

export async function listConversationsHandler(
  supabase: SB,
  ctx: HandlerCtx,
  q: ListConversationsQuery,
): Promise<ListConversationsResult> {
  // UMA ORDEM SÓ, EM TODAS AS ABAS: atividade mais recente primeiro.
  //
  // A Fila ordenava por tempo de espera (`ORDEM_DA_ESPERA`, quem espera há mais
  // tempo no topo). O dono do produto pediu a lista do mais recente para o mais
  // antigo em todas as abas (lote 2026-10-22): quem acabou de escrever sobe, como
  // em qualquer aplicativo de mensagens. A ordem de ATENDIMENTO não se perdeu: ela
  // virou o número "1º, 2º…" da linha, calculado por `getQueuePositions`
  // (`lib/routing/queue.ts`) com a MESMA `ORDEM_DA_ESPERA` que o cliente ouve no
  // WhatsApp — e anexado na borda HTTP (`route.ts`), não aqui, porque o handler é
  // compartilhado com as tools MCP, que já calculam a posição por conta própria.
  const sortCol = "last_message_at";
  const ordem = { ascending: false, nullsFirst: false } as const;

  // Os dois blocos da busca mostram o total no cabeçalho. Com cursor a contagem
  // seria só do que falta, então ela sai uma vez, na primeira página.
  const contarBloco = Boolean(q.search && q.busca_em && !q.cursor);
  /** Algum teto cortou a busca: o total do bloco sairia menor que o real. */
  let buscaCortada = false;

  let query = supabase
    .from("conversations")
    .select(SELECT_COLS, contarBloco ? { count: "exact" } : undefined)
    .eq("organization_id", ctx.organization_id)
    .order(sortCol, ordem)
    .order("id", { ascending: false })
    .limit(q.limit + 1);

  /**
   * Os casamentos no TEXTO das mensagens, por conversa (#1355).
   *
   * Vive fora do `if (q.search)` porque a PÁGINA precisa dele depois: a consulta
   * que casa mensagens é limitada ao teto de conversas, e o trecho só é anexado
   * às linhas que a lista realmente devolveu — as demais casaram, mas não estão
   * nesta página.
   */
  let trechos = new Map<string, TrechoDeBusca>();

  // Contato pessoal some da lista (spec 21, etapa 7 — critério 1): conversa cujo
  // contato é pessoal não aparece em nenhuma visão. ANTES de todo filtro
  // opcional, para que cursor e `has_more` descrevam o conjunto já escondido.
  // Quem decide é o banco (`contato_pessoal`, migration 1290): a lista de ids na
  // URL era cortada, e o pessoal além do corte aparecia para a equipe.
  query = query.eq("contato_pessoal", false);

  // `.in` e não `.eq`: o filtro agora chega como LISTA (um valor vira lista de um,
  // e o SQL resultante é equivalente). É o que deixa a aba Fila pedir os dois
  // estados de espera numa consulta só, em vez de filtrar em memória o que a
  // página já truncou.
  if (q.status && q.status.length > 0) query = query.in("status", q.status);
  // O filtro de QUEM MANDA (migration 0203). Vai no banco, e não em memória, para
  // o cursor de paginação continuar valendo: filtrar depois de paginar devolveria
  // páginas curtas e um "carregar mais" que às vezes não traz nada.
  if (q.comando && q.comando.length > 0) {
    query = query.in("comando_da_conversa", q.comando);
  }
  // Depois do `status` de propósito: pedir um status terminal E `exclude_finished`
  // é contradição, e a resposta certa para uma contradição é lista vazia — não
  // um dos dois lados escolhido em silêncio.
  if (q.exclude_finished) {
    query = query.not("status", "in", `(${CONVERSATION_TERMINAL_STATUSES.join(",")})`);
  }
  if (q.channel_session_id) query = query.eq("channel_session_id", q.channel_session_id);
  // Canal desativado nunca entra na inbox (quarentena): exclui as conversas
  // dele aqui e nos badges, mantendo o acesso direto por id para auditoria e
  // suporte. Reativou, reaparecem sem reimportar nada.
  const idsDesativados = await idsDosCanaisDesativados(supabase, ctx.organization_id);
  if (idsDesativados.length > 0) {
    query = query.not("channel_session_id", "in", `(${idsDesativados.join(",")})`);
  }
  // ── O CONTATO, NO PRÓPRIO `WHERE` (#2184) ──────────────────────────────
  //
  // `crm_list_conversations` filtrava o contato DEPOIS do handler devolver a
  // página: a conversa mais antiga do mesmo cliente, fora daquela página, era
  // inalcançável — e o `has_more: false` que saía junto dizia ao agente que
  // não havia mais nada. Filtrar antes do `.limit` é o que faz cursor e
  // `has_more` descreverem o conjunto DO CONTATO: a próxima página continua
  // sendo do mesmo cliente.
  //
  // Compondo sobre a MESMA query, que já carrega `.eq("organization_id", …)` —
  // este handler usa o admin client, que passa por cima da RLS: o filtro
  // manual de organização é a única barreira, e uma consulta nova nasceria
  // sem nenhuma.
  if (q.contact_id) query = query.eq("contact_id", q.contact_id);
  // A aba "Grupos" (Task 10). `undefined` (ausente) = sem filtro, a lista
  // mostra tudo, como hoje — checagem explícita contra `undefined`, e não
  // `if (q.is_group)`, porque `"false"` é um valor válido e verdadeiro-truthy
  // como string.
  if (q.is_group !== undefined) query = query.eq("is_group", q.is_group === "true");
  // ⚠️ O MARCADOR FILTRADO É O DA CONVERSA **OU** O DO CONTATO.
  //
  // Era só `conversations.tags`, e o relato mede o buraco: *"adicionei a tag nele
  // para testar e ele n aparece no filtro"* — o marcador fora posto no CONTATO
  // (`ContactTagsEditor`, a mesma caixa da ficha e da campanha). Trocar a fonte
  // pelo contato consertaria o relato e tiraria o filtro de quem marca a
  // CONVERSA (`ConversationTagsEditor`, e a IA por `crm_manage_tags`): o marcador
  // continuaria editável e deixaria de ser filtrável. As duas caixas, então.
  //
  // O lado do contato é o campo calculado `tags_do_contato` (migration 0323), e
  // não um `contact_id.in.(…)`: a lista de ids viaja na URL e tem teto (ver
  // `idsQueCabemNaURL`) — numa org com mais contatos marcados que isso, conversas
  // sumiriam do filtro sem aviso. Este `or=` compõe por AND com o da busca e o do
  // cursor: o PostgREST junta os parâmetros repetidos com E.
  // A régua do marcador mora num lugar só (`lib/inbox/marcador-da-conversa.ts`),
  // porque a segunda régua sempre diverge: foi assim que a contagem das abas
  // passou a pedir uma coluna que não existe (#1223). Aqui ela é só aplicada.
  //
  // ⚠️ `aplicarMarcadores`, e o `modo` vai junto (#1274). O filtro passou a
  // aceitar VÁRIAS etiquetas com E/OU, e `aplicarMarcadores` é quem sabe as
  // duas coisas: que uma etiqueta só tem de sair byte a byte como antes, e que
  // E (`cs`) e OU (`ov`) são operadores diferentes. Chamar `aplicarMarcador`
  // aqui com a lista inteira faria o TypeScript aceitar e o filtro casar o
  // ARRAY como se fosse um marcador só — lista vazia, sem erro.
  if (q.tag) query = aplicarMarcadores(query, q.tag, q.modo);

  // No BANCO, e não em memória: filtrar depois de paginar devolveria páginas curtas —
  // e, quando a página inteira estivesse lida, uma lista vazia que a tela apresentava
  // como caixa vazia, sem sequer oferecer "Carregar mais".
  //
  // ⛔ Compõe sobre `query`, que JÁ tem `.eq("organization_id", ctx.organization_id)`.
  // Este handler usa o admin client, que passa por cima da RLS: esse filtro é a Única
  // barreira. Consulta nova só para os não lidos nasceria sem barreira nenhuma.
  if (q.unread) query = query.gt("unread_count_for_assignee", 0);
  // "Aguardando resposta" (migration 1027): a última mensagem é do cliente, sem
  // grupos. No BANCO pelo mesmo motivo do "Não lidos", e sobre a MESMA `query`
  // que já carrega `organization_id` (admin client: essa é a única barreira).
  // A régua mora em `lib/inbox/aguardando-resposta.ts`, que a contagem também lê.
  if (q.awaiting_reply === "true") query = aplicarAguardandoResposta(query);

  if (q.assigned_to === "me") {
    if (ctx.actor.type !== "user") {
      throw new ApiError(
        400,
        "invalid_request",
        undefined,
        ctx.requestId,
        '"assigned_to=me" requer ator humano.',
      );
    }
    // "Minhas" é também o que eu PARTICIPO: o convite é da conversa e a aba Minhas
    // é onde a convidada tem de achar — medido com navegador na mão no CR de 24/10
    // (#2848). Sem isto, com `own_and_unassigned` ela nem alcança a aba "Todas" e a
    // conversa não aparece em lugar nenhum: Fila 0, Minhas 0.
    //
    // Sem participações o predicado é o MESMO de antes (`.eq`), byte a byte: o `or`
    // só nasce quando existe convite de pé, então quem não participa de nada mede o
    // mesmo de sempre. Quando existe, o `or=` compõe por AND com os demais
    // (organização, busca, cursor): o PostgREST junta parâmetros repetidos com E.
    // ⚠️ Se esta pergunta falhar (banco fora, mock de teste sem `.is`), o caminho
    // é o de SEMPRE (`.eq`): o filtro nunca muda de regra sozinho, só ganha as
    // conversas de quem participa quando a pergunta responde.
    let idsParticipadas: string[] = [];
    try {
      const participadas = await supabase
        .from("conversation_participants")
        .select("conversation_id")
        .eq("organization_id", ctx.organization_id)
        .eq("user_id", ctx.actor.id)
        .is("left_at", null);
      idsParticipadas = (participadas.data ?? []).map((r) => r.conversation_id);
    } catch {
      idsParticipadas = [];
    }
    if (idsParticipadas.length > 0) {
      // ⚠️ participações ativas são convites manuais (poucas por pessoa) — daí
      // entrarem juntas no `in()`. Se um dia alguém participar de centenas, este
      // `or=` fica longo; aí o conserto é subquery via RPC — e nunca corte
      // silencioso: um corte escondido manda a convidada voltar a não achar.
      query = query.or(
        `assigned_to_user_id.eq.${ctx.actor.id},id.in.(${idsParticipadas.join(",")})`,
      );
    } else {
      query = query.eq("assigned_to_user_id", ctx.actor.id);
    }
  } else if (q.assigned_to === "unassigned") {
    query = query.is("assigned_to_user_id", null);
  } else if (q.assigned_to) {
    query = query.eq("assigned_to_user_id", q.assigned_to);
  }

  if (q.search) {
    // ─── O TERMO NÃO PODE QUEBRAR A SINTAXE DO `.or()` ────────────────────
    //
    // Dois escapes diferentes, para dois parsers diferentes, e eles NÃO se
    // substituem:
    //
    //   `%` e `_` são curingas do `ilike` (Postgres) — escapados com `\`.
    //   `,` `(` `)` são a GRAMÁTICA do `or=` (PostgREST) — e para eles o
    //   PostgREST não oferece escape nenhum dentro de um valor sem aspas.
    //
    // Medido contra o PostgREST v14.10 do stack local deste repo, buscando um
    // contato que existe:
    //
    //   or=(display_name.ilike.*DIAG, 178*,…)   → HTTP 400 PGRST100
    //                                             "failed to parse logic tree"
    //   or=(display_name.ilike.*DIAG* 178*,…)   → 200, 3 resultados
    //
    // Ou seja: um cliente cadastrado como "Sobrenome, Nome" — que é como meia
    // agenda de CRM é digitada — DERRUBA a busca do Inbox, não devolve lista
    // vazia. E a vírgula não precisa estar no banco: basta o atendente digitá-la.
    //
    // AS DUAS SAÍDAS ÓBVIAS FORAM MEDIDAS E AS DUAS FALHAM:
    //
    //   aspas duplas no valor .... `ilike."*IAG*"` → 0 resultados contra
    //                              `ilike.*IAG*` → 3. Dentro das aspas o `*`
    //                              deixa de ser curinga; consertaria a sintaxe
    //                              e mataria a busca.
    //   barra invertida .......... `ilike.*I\,AG*` → HTTP 400. O PostgREST não
    //                              tem escape para a vírgula fora de aspas.
    //
    // O que sobra, e é o que está aqui: trocar o metacaractere pelo PRÓPRIO
    // curinga. "Silva, João" vira `*Silva* João*`, que casa "Silva, João" no
    // banco — o `%` cobre a vírgula. A busca fica ligeiramente mais larga, e
    // essa direção é a certa: o custo é achar um vizinho a mais; o custo do
    // outro lado é a tela em branco com 400.
    //
    // O controle que impede o degenerado está no teste: termo inexistente
    // continua devolvendo ZERO. Sem ele, "troque tudo por `*`" passaria.
    // Duas normalizações, em ordem, com responsabilidades diferentes:
    //   normalizarTermoDeBusca → como a PESSOA digitou (espaço duplo, vírgula e
    //                            ponto e vírgula viram o mesmo curinga)
    //   termoSeguroParaOr      → a GRAMÁTICA do `or=` do PostgREST (não mexer)
    //
    // A ordem importa e a composição é segura: `termoSeguroParaOr` escapa `%` e
    // `_` e troca `,()` por `*`, mas NÃO escapa `*` — então o curinga posto pela
    // primeira chega inteiro ao banco. O telefone também sobrevive: `somenteDigitos`
    // descarta tudo que não é dígito, inclusive o curinga.
    const s = termoSeguroParaOr(normalizarTermoDeBusca(q.search));

    // ─── A BUSCA ALCANÇA O CONTATO, NÃO SÓ A ÚLTIMA MENSAGEM ──────────────
    //
    // Aqui havia só o `ilike` em `last_message_preview`. Para um atendente,
    // achar a conversa pelo NOME do cliente é o caso mais comum — bem mais que
    // lembrar um trecho literal de mensagem —, e com milhares de contatos
    // importados a única saída era rolar a lista. (issue #341)
    //
    // Dois passos, e não um `!inner` no embed do contato: transformar o embed
    // em inner mudaria a semântica da LISTA inteira (conversa sem contato
    // sumiria da caixa). A consulta curta abaixo devolve ids e o predicado os
    // soma ao casamento por conteúdo, que continua valendo.
    const somenteDigitos = s.replace(/\D/g, "");
    // 4 dígitos é o piso: "12" casaria metade da base e devolveria a lista
    // inteira embaralhada — pior que não achar, porque PARECE que funcionou.
    const pareceTelefone = somenteDigitos.length >= 4;

    const camposDoContato = [
      // ─── O NOME DO CONTATO CASA SEM ACENTO (#3918) ────────────────────────
      //
      // Aqui havia `display_name.ilike.*s*`, `name.ilike.*s*` e
      // `address_book_name.ilike.*s*`, e os três tinham o mesmo buraco: `ILIKE`
      // dobra a CAIXA, não o ACENTO. `lower('Á') = 'á'`, que não é `'a'` — quem
      // digita "Andreia" não acha "Andréia", e quem digita "Andréia" não acha
      // quem foi cadastrado sem acento. No Brasil as duas grafias convivem, e o
      // atendente digita rápido, sem acento: o cliente parece não existir.
      //
      // A correção precisa dos DOIS lados normalizados, e é por isso que ela não
      // caberia só aqui: limpar o termo e comparar com a coluna crua continua
      // devolvendo zero. O lado do banco é a coluna GERADA
      // `contacts.busca_sem_acento` — `lower(public.f_unaccent(display_name,
      // name, address_book_name))`, com índice `pg_trgm` (migration 9098) —, e o
      // lado do termo é `termoSemAcento`, que é a mesma régua em TypeScript.
      // As duas são comparadas por `tests/invariants/busca-do-inbox-ignora-acento.test.ts`.
      //
      // Por que `like` e não `ilike`: a coluna já é minúscula. `like` sobre ela
      // com o termo minúsculo dá o mesmo resultado sem depender de o plano
      // dobrar caixa em cima de uma coluna gerada — e o índice GIN de trigrama
      // serve os dois operadores.
      //
      // O nome da agenda do celular (#2439) continua entrando: ele é a terceira
      // parte da coluna gerada, e a lista o mostra — a busca tem de achá-lo.
      `busca_sem_acento.like.*${termoSemAcento(s)}*`,
      // O telefone tem OUTRO caminho: dígitos não têm acento, e o número é
      // comparado só por dígitos (o `somenteDigitos` descarta o resto).
      ...(pareceTelefone ? [`phone_number.ilike.*${somenteDigitos}*`] : []),
    ].join(",");

    const { data: contatos } = await supabase
      .from("contacts")
      .select("id")
      // Service role bypassa RLS: o filtro de organização é manual e obrigatório.
      .eq("organization_id", ctx.organization_id)
      // Anonimizar é direito do titular. Voltar a encontrá-lo pelo nome antigo
      // criaria um vazamento onde não havia.
      .eq("is_anonymized", false)
      // Pessoal não é achado pela busca (spec 21, etapa 7 — critério 2): nem por
      // nome, nem por telefone. A prévia segue pelo `.not` da query principal.
      .eq("is_personal", false)
      .or(camposDoContato)
      // Teto obrigatório: a lista de ids viaja na URL do PostgREST, e uma busca
      // por "a" sem limite estoura a requisição.
      //
      // ⚠️ 200 ERA ACIMA DO MURO, e o comentário acima descrevia o perigo certo
      // com o número errado. Medido com o `postgrest-js` real e as `SELECT_COLS`
      // deste arquivo:
      //
      //     ids=  1 →   892 B      ids=186 →  8.098 B
      //     ids=100 → 4.753 B      ids=200 →  8.653 B   ← acima de 8.192
      //
      // Kong 2.8.1 — o gateway que a Supabase põe na frente do PostgREST, e o
      // mesmo que o stack local deste repo sobe — devolve `414 URI too long` a
      // partir de ~187 ids. E o `error` desta consulta vira `500 internal_error`
      // no handler, então o Inbox PARA: buscar "ana" ou "silva" numa base de
      // milhares de contatos devolvia a tela quebrada, não uma lista pobre.
      //
      // O teto agora é de BYTES, não de linhas, porque é byte que estoura. O
      // número de ids que cabe é consequência, e continua certo se as colunas
      // ou o formato do id mudarem.
      .limit(TETO_DE_CONTATOS_NA_BUSCA);

    // Ficha cujo TELEFONE EXTRA casa o número também entra na lista: a busca acima
    // só olha o principal. A consulta embute a ficha e aplica os mesmos filtros de
    // organização, anonimizado, pessoal e lápide — e não manda lista de ids na URL.
    let idsDoExtra: string[] = [];
    if (pareceTelefone) {
      const { data: extras } = await supabase
        .from("contact_phones")
        .select("contact_id, contacts!inner(id)")
        .eq("organization_id", ctx.organization_id)
        .eq("contacts.organization_id", ctx.organization_id)
        .eq("contacts.is_anonymized", false)
        .eq("contacts.is_personal", false)
        .is("contacts.is_merged_into", null)
        .ilike("phone_number", `*${somenteDigitos}*`)
        .limit(TETO_DE_CONTATOS_NA_BUSCA);
      idsDoExtra = ((extras ?? []) as { contact_id: string }[]).map((r) => r.contact_id);
    }

    // Teto de BYTES: a lista de ids viaja na URL do PostgREST e uma busca por
    // "a" sem limite estoura a requisição (ver `idsQueCabemNaURL`).
    const idsCasados = [
      ...new Set([...(contatos ?? []).map((c) => (c as { id: string }).id), ...idsDoExtra]),
    ];
    const ids = idsQueCabemNaURL(idsCasados);

    // ─── A BUSCA ALCANÇA O TEXTO DAS MENSAGENS (#1355) ────────────────────
    //
    // O `ilike` acima olha `last_message_preview` — a ÚLTIMA mensagem, já
    // truncada. Quem atende não conseguia responder "onde o cliente falou sobre
    // X": o termo da 3ª mensagem de um tique de 32 devolvia zero.
    //
    // A consulta devolve IDs DE CONVERSA (e o trecho, para a linha poder dizer
    // POR QUE apareceu). Os ids entram como MAIS UM RAMO do mesmo `or=`, e não
    // como uma lista paralela: o `WHERE` da lista — organização, contato
    // pessoal, canal desativado, status, fila, dono, etiqueta — segue valendo
    // inteiro para eles. É o que faz a busca herdar a MESMA régua de
    // visibilidade em vez de reimplementá-la (ver `lib/inbox/busca-em-mensagens`).
    //
    // `busca_em=contato` não lê o texto das mensagens: a resposta é só o ramo do
    // contato, e a busca no corpo é a parte cara da consulta.
    if (q.busca_em !== "contato") {
      trechos = await buscarConversasPorTextoDeMensagem(
        supabase,
        ctx.organization_id,
        s,
        TETO_DE_CONVERSAS_NA_BUSCA_DE_MENSAGENS,
      );
    }
    // O ramo de MENSAGEM reserva o próprio teto (40 × 37 B ≈ 1,5 kB) e o
    // contato paga o que sobrar. Sem casamento em mensagem (o caso de hoje, em
    // toda busca por nome), os contatos ficam com o orçamento inteiro — nenhum
    // regresso para o #507.
    const idsDeMensagem = idsQueCabemNaURL(
      [...trechos.keys()],
      Math.min(
        ORCAMENTO_DE_IDS_NA_URL,
        TETO_DE_CONVERSAS_NA_BUSCA_DE_MENSAGENS * BYTES_DE_UM_ID_NA_URL,
      ),
    );
    const idsDeContatoNaURL = idsQueCabemNaURL(
      ids,
      ORCAMENTO_DE_IDS_NA_URL - bytesDaListaDeIds(idsDeMensagem),
    );

    buscaCortada =
      idsDeContatoNaURL.length < idsCasados.length ||
      (contatos ?? []).length >= TETO_DE_CONTATOS_NA_BUSCA ||
      idsDoExtra.length >= TETO_DE_CONTATOS_NA_BUSCA ||
      trechos.size >= TETO_DE_CONVERSAS_NA_BUSCA_DE_MENSAGENS;

    // ─── CONTATO E MENSAGEM SEPARADOS (item 137) ──────────────────────────
    //
    // Numa lista só, a conversa em que alguém CITOU "Mariana" vinha acima da
    // conversa da própria Mariana, porque a ordem é a da última mensagem. A Inbox
    // pede as duas respostas à parte. Os dois ramos usam os MESMOS ids calculados
    // acima e o MESMO `WHERE` da lista: a régua de visibilidade não muda.
    if (q.busca_em === "contato") {
      // `contact_id.in.()` vazio é SQL inválido no PostgREST.
      if (idsDeContatoNaURL.length === 0) {
        return { conversations: [], cursor: null, has_more: false, total: 0 };
      }
      query = query.in("contact_id", idsDeContatoNaURL);
    } else if (q.busca_em === "mensagem") {
      const ramosDeTexto = [`last_message_preview.ilike.*${s}*`];
      if (idsDeMensagem.length > 0) ramosDeTexto.push(`id.in.(${idsDeMensagem.join(",")})`);
      // O contato que casou já está no outro bloco. `contact_id.is.null` mantém a
      // conversa sem contato, que o `not.in` sozinho descartaria.
      query = query.or(
        idsDeContatoNaURL.length > 0
          ? `and(or(${ramosDeTexto.join(",")}),or(contact_id.is.null,contact_id.not.in.(${idsDeContatoNaURL.join(",")})))`
          : ramosDeTexto.join(","),
      );
    } else {
      const ramos = [`last_message_preview.ilike.*${s}*`];
      if (idsDeContatoNaURL.length > 0) ramos.push(`contact_id.in.(${idsDeContatoNaURL.join(",")})`);
      // Ramo de CONTEÚDO: `id.in.(…)`, e não `contact_id` — o casamento é da
      // conversa, que pode ter qualquer contato (ou nenhum).
      if (idsDeMensagem.length > 0) ramos.push(`id.in.(${idsDeMensagem.join(",")})`);

      if (ramos.length > 1) {
        query = query.or(ramos.join(","));
      } else {
        // Sem ids casados, um `contact_id.in.()` vazio é SQL inválido no
        // PostgREST — a busca por conteúdo segue sozinha, como antes.
        query = query.ilike("last_message_preview", `%${s}%`);
      }
    }
  }

  if (q.cursor) {
    const c = decodeCursor(q.cursor);
    if (!c) {
      throw new ApiError(
        400,
        "invalid_cursor",
        undefined,
        ctx.requestId,
        traduzir("Cursor inválido.", ctx.idioma ?? "pt-BR"),
      );
    }
    const op = "lt";
    if (c.sort) {
      query = query.or(
        `${sortCol}.${op}.${c.sort},and(${sortCol}.eq.${c.sort},id.${op}.${c.id})`,
      );
    } else {
      // Página já na região de sort NULL (nulls last): pagina só por id.
      query = query.is(sortCol, null);
      query = query.lt("id", c.id);
    }
  }

  const { data, error, count } = await query;
  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }

  const rows = (data ?? []) as unknown as Conversation[];
  // O TRECHO vai só nas linhas DESTA página: a consulta que o produz é limitada
  // ao teto de conversas, e inventar trecho para quem não está aqui seria pior
  // que não mostrar nenhum.
  if (trechos.size > 0) {
    for (const linha of rows) {
      const trecho = trechos.get(linha.id);
      if (trecho) linha.busca_em_mensagem = trecho;
    }
  }
  const hasMore = rows.length > q.limit;
  const page = hasMore ? rows.slice(0, q.limit) : rows;
  const last = page[page.length - 1];
  const cursor =
    hasMore && last
      ? encodeCursor({ sort: (last[sortCol] as string | null) ?? null, id: last.id })
      : null;

  return {
    conversations: page,
    cursor,
    has_more: hasMore,
    ...(contarBloco ? { total: buscaCortada ? null : (count ?? null) } : {}),
  };
}

// ---------------------------------------------------------------------------
// get
// ---------------------------------------------------------------------------

export async function getConversationHandler(
  supabase: SB,
  ctx: HandlerCtx,
  conversationId: string,
): Promise<Conversation> {
  const { data, error } = await supabase
    .from("conversations")
    .select(SELECT_COLS)
    .eq("id", conversationId)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();

  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  if (!data) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Conversa não encontrada.", ctx.idioma ?? "pt-BR"),
    );
  }
  // Pessoal some até por link direto (spec 21, D10 — critério 1): a conversa de
  // contato pessoal responde 404, com a mesma mensagem de "não existe", para
  // não revelar que ela está lá. O desmarcar acontece pela ficha de Contatos.
  const pessoal = (data as unknown as { contacts?: { is_personal?: boolean } | null }).contacts
    ?.is_personal;
  if (pessoal === true) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Conversa não encontrada.", ctx.idioma ?? "pt-BR"),
    );
  }
  return data as unknown as Conversation;
}

// ---------------------------------------------------------------------------
// update status (claim/close/release)
// ---------------------------------------------------------------------------

export async function patchConversationHandler(
  supabase: SB,
  ctx: HandlerCtx,
  conversationId: string,
  input: PatchConversationInput,
): Promise<Conversation> {
  const update: Record<string, unknown> = {};
  // Quem não é pessoa (chave de integração) age com o client de serviço, sem a RLS:
  // a leitura abaixo é o que responde 404 para conversa de contato pessoal e de outra
  // organização, também quando o corpo traz só etiquetas.
  const observed = input.status !== undefined || ctx.actor.type !== "user"
    ? await getConversationHandler(supabase, ctx, conversationId)
    : null;
  if (observed && input.status !== undefined) await exigirControleDaConversa(supabase, ctx, observed);

  /**
   * O ATALHO `status='claimed'` PASSA PELA RPC, e não escreve o dono aqui.
   *
   * Ele gravava `assigned_to_user_id` direto na tabela, e isso deixava TRÊS
   * coisas para trás em relação ao `POST /claim`: nenhum evento em
   * `conversation_assignment_events` (a auditoria de troca de dono simplesmente
   * não existia por este caminho), `assignee_kind` intocado — o que viola a
   * constraint `conversations_assignee_kind_coherence` quando a linha já tinha
   * `assignee_kind='ai'` — e, desde a 0173, o silêncio do automático não sendo
   * ligado, produzindo uma conversa com dono humano e o robô ainda respondendo.
   *
   * É a API pública versionada, alcançável por qualquer bearer agent+: dois
   * caminhos de assumir com efeitos diferentes é o defeito, não a conveniência.
   */
  const assumirPelaRpc =
    input.status === "claimed" && ctx.actor.type === "user" ? ctx.actor.id : null;

  if (assumirPelaRpc !== null) {
    // D-165: sem a trava otimista, qualquer agent mandava `{status:"claimed"}` e
    // tomava em silêncio a conversa em que outro estava trabalhando (o `POST
    // /claim` exige `expected_assignee`). Conversa de OUTRO humano é 409 e a
    // troca de dono vai pelo `/claim`; a que está livre (ou já é do próprio ator)
    // é assumida com o dono lido como esperado, o que fecha a corrida.
    const atual = await getConversationHandler(supabase, ctx, conversationId);
    const donoAtual = atual.assigned_to_user_id ?? null;
    if (donoAtual !== null && donoAtual !== assumirPelaRpc) {
      throw new ApiError(
        409,
        "conflict",
        undefined,
        ctx.requestId,
        traduzir(
          "A conversa já tem outro responsável. Para assumir, use POST /api/v1/conversations/{id}/claim com expected_assignee.",
          ctx.idioma ?? "pt-BR",
        ),
      );
    }
    const { data: assumida, error: erroRpc } = await supabase.rpc("fn_conversation_assign", {
      p_organization_id: ctx.organization_id,
      p_conversation_id: conversationId,
      p_to_user_id: assumirPelaRpc,
      p_reason: "claim",
      p_expected_assignee: donoAtual,
      p_enforce_expected: true,
    });
    if (recusouPorNaoReceber(erroRpc)) {
      throw new ApiError(422, "unprocessable_entity", undefined, ctx.requestId, traduzir(EU_NAO_RECEBO, ctx.idioma ?? "pt-BR"));
    }
    if (erroRpc) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroRpc.message);
    }
    // A função devolve vazio quando o dono mudou entre a leitura e a escrita.
    if (!assumida?.[0]) {
      throw new ApiError(
        409,
        "conflict",
        undefined,
        ctx.requestId,
        traduzir("A conversa mudou de responsável. Recarregue e tente de novo.", ctx.idioma ?? "pt-BR"),
      );
    }
  }

  if (input.status !== undefined) {
    const { error: statusError } = await createAdminClient().rpc("fn_service_status", {
      p_org: ctx.organization_id, p_conversation: conversationId, p_status: input.status,
      p_expected: input.expected_revision ?? observed?.service_revision,
    });
    // PT409: revisão obsoleta (migration 0514). 40001: contato trocou no meio, ou banco anterior à 0514.
    const conflito = statusError?.code === "PT409" || statusError?.code === "40001";
    if (statusError) throw new ApiError(conflito ? 409 : statusError.code === "P0002" ? 404 : 500,
      conflito ? "conflict" : statusError.code === "P0002" ? "not_found" : "internal_error", undefined, ctx.requestId,
      conflito ? traduzir("O atendimento mudou. Atualize e tente novamente.", ctx.idioma ?? "pt-BR") : statusError.message);
  }
  if (input.tags !== undefined) {
    update.tags = input.tags;
  }

  const query = Object.keys(update).length > 0
    ? supabase.from("conversations").update(update)
    : supabase.from("conversations");
  const { data, error } = await query.select(SELECT_COLS)
    .eq("id", conversationId)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();

  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  if (!data) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Conversa não encontrada.", ctx.idioma ?? "pt-BR"),
    );
  }

  const conv = data as unknown as Conversation;

  const a = actorAuditPayload(ctx.actor);

  if (input.status !== undefined) {
    const action =
      input.status === "claimed"
        ? "conversation.claimed"
        : input.status === "closed"
          ? "conversation.closed"
          : input.status === "archived"
            ? "conversation.archived"
            : "conversation.released";
    await audit({
      action,
      actorUserId: a.actorUserId,
      organizationId: conv.organization_id,
      resourceType: "conversation",
      resourceId: conv.id,
      requestId: ctx.requestId,
      metadata: { ...a.metadataActor, status: input.status },
    });
  }
  if (input.tags !== undefined) {
    await audit({
      action: "conversation.tags_changed",
      actorUserId: a.actorUserId,
      // Por chave de API (`PATCH /conversations/[id]` com `dsk_…`) o ator é o token.
      actorApiTokenId: colunasDeAtorNoAudit(ctx.actor).actorApiTokenId,
      organizationId: conv.organization_id,
      resourceType: "conversation",
      resourceId: conv.id,
      requestId: ctx.requestId,
      metadata: { ...a.metadataActor, tags: input.tags },
    });
  }

  return conv;
}

// ---------------------------------------------------------------------------
// mark read
// ---------------------------------------------------------------------------

export async function markConversationReadHandler(
  supabase: SB,
  ctx: HandlerCtx,
  conversationId: string,
): Promise<Conversation> {
  const { data, error } = await supabase
    .from("conversations")
    .update({ unread_count_for_assignee: 0 })
    .eq("id", conversationId)
    .eq("organization_id", ctx.organization_id)
    .select(SELECT_COLS)
    .maybeSingle();

  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  if (!data) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Conversa não encontrada.", ctx.idioma ?? "pt-BR"),
    );
  }
  return data as unknown as Conversation;
}

// ---------------------------------------------------------------------------
// mark unread
// ---------------------------------------------------------------------------

/**
 * O espelho do `markConversationReadHandler`: `unread_count_for_assignee`
 * passa a `greatest(atual, 1)`. Com não lidas já contadas o número fica como
 * está (3 continua 3); só o zero vira 1. É estado de TELA: nada vai ao
 * WhatsApp ou à Meta, e, como a irmã, não audita.
 */
export async function markConversationUnreadHandler(
  supabase: SB,
  ctx: HandlerCtx,
  conversationId: string,
): Promise<Conversation> {
  const { data: atual, error: erroDeLeitura } = await supabase
    .from("conversations")
    .select(SELECT_COLS)
    .eq("id", conversationId)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();

  if (erroDeLeitura) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroDeLeitura.message);
  }
  if (!atual) {
    throw new ApiError(
      404,
      "not_found",
      undefined,
      ctx.requestId,
      traduzir("Conversa não encontrada.", ctx.idioma ?? "pt-BR"),
    );
  }
  const linha = atual as unknown as Conversation;
  if ((linha.unread_count_for_assignee ?? 0) >= 1) return linha;

  const { data, error } = await supabase
    .from("conversations")
    .update({ unread_count_for_assignee: 1 })
    .eq("id", conversationId)
    .eq("organization_id", ctx.organization_id)
    .eq("unread_count_for_assignee", 0)
    .select(SELECT_COLS)
    .maybeSingle();

  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  if (data) return data as unknown as Conversation;
  // `null` = a escrita não pegou linha. Ou chegou mensagem no meio (o contador já
  // não é zero e o objetivo está cumprido), ou a RLS recusou a escrita (ex.:
  // participante convidada). Relê para não responder "feito" sem ter feito.
  const { data: relida } = await supabase
    .from("conversations")
    .select(SELECT_COLS)
    .eq("id", conversationId)
    .eq("organization_id", ctx.organization_id)
    .maybeSingle();
  const conv = relida as unknown as Conversation | null;
  if (conv && (conv.unread_count_for_assignee ?? 0) >= 1) return conv;
  throw new ApiError(
    404,
    "not_found",
    undefined,
    ctx.requestId,
    traduzir("Conversa não encontrada.", ctx.idioma ?? "pt-BR"),
  );
}

// ---------------------------------------------------------------------------
// count
// ---------------------------------------------------------------------------

export const STATUS_DE_CONVERSA = [
  "open",
  "pending",
  "claimed",
  "ai_handling",
  "closed",
  "archived",
] as const;
export type StatusDeConversa = (typeof STATUS_DE_CONVERSA)[number];

export interface CountConversationsQuery {
  status?: StatusDeConversa;
  /** Escopo do turno (contexto de confiança, nunca do modelo): só as conversas deste contato. */
  contact_id?: string;
}

export interface CountConversationsResult {
  total: number;
  /** Só quando a consulta não filtra por status: o mesmo total, aberto por status. */
  by_status?: Record<StatusDeConversa, number>;
  /** Só acima de `LIMIAR_DA_CONTAGEM_EXATA`: os números são estimativa do banco, não contagem exata. */
  aproximado?: true;
}

/**
 * Conta conversas SEM listá-las: devolve só números, sem prévia nem conteúdo.
 *
 * Existe pelo mesmo motivo de `countLeadsHandler`: `listConversationsHandler`
 * pagina de 50 em 50 e traz a prévia da última mensagem, e quem só precisa
 * responder "quantas conversas abertas?" acabava levando as mensagens ao modelo.
 * Contar no banco (`head: true`) não traz nenhuma linha.
 *
 * Custo limitado (`lib/api/contagem-com-limiar.ts`): uma sonda decide se as
 * contagens são exatas (até o limiar) ou estimadas. O total segue contado à
 * parte: o CHECK da coluna aceita também o legado `resolved`, fora de `by_status`.
 *
 * Mesma régua de visibilidade da listagem, para os números fecharem com a lista:
 *  - `organization_id` é a PRIMEIRA cláusula (client service-role no MCP, RLS não vale);
 *  - conversa de contato pessoal não conta, e o ator do MCP nunca vê o pessoal;
 *  - conversa de canal desativado (quarentena) não conta;
 *  - o contato do turno limita a contagem às conversas do próprio cliente.
 */
export async function countConversationsHandler(
  supabase: SupabaseClient,
  ctx: HandlerCtx,
  q: CountConversationsQuery,
): Promise<CountConversationsResult> {
  const desativados = await idsDosCanaisDesativados(supabase, ctx.organization_id);

  const montar = (contagem: { count: ModoDaContagem; head: true } | null, status?: StatusDeConversa) => {
    let query = (
      contagem ? supabase.from("conversations").select("id", contagem) : supabase.from("conversations").select("id")
    ).eq("organization_id", ctx.organization_id);
    if (status) query = query.eq("status", status);
    if (q.contact_id) query = query.eq("contact_id", q.contact_id);
    // Fora da estimativa: o planejador não conhece a função e descontaria um
    // terço das conversas por conta própria.
    if (contagem?.count !== "planned") query = query.eq("contato_pessoal", false);
    if (desativados.length > 0) {
      query = query.not("channel_session_id", "in", `(${desativados.join(",")})`);
    }
    return query;
  };

  // A sonda usa os filtros do TOTAL pedido: cada contagem por status cabe dentro dele.
  const sonda = await modoDaContagem(montar(null, q.status));
  if (sonda.erro) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, sonda.erro.message);
  }
  const modo = sonda.modo;
  const aproximado = modo === "planned" ? { aproximado: true as const } : {};

  const contar = async (status?: StatusDeConversa): Promise<number> => {
    const { count, error } = await montar({ count: modo, head: true }, status);
    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    return count ?? 0;
  };

  if (q.status) return { total: await contar(q.status), ...aproximado };

  const [total, ...porStatus] = await Promise.all([
    contar(),
    ...STATUS_DE_CONVERSA.map((s) => contar(s)),
  ]);
  const by_status = Object.fromEntries(
    STATUS_DE_CONVERSA.map((s, i) => [s, porStatus[i]]),
  ) as Record<StatusDeConversa, number>;
  return { total, by_status, ...aproximado };
}
