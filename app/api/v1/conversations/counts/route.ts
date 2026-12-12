/**
 * GET /api/v1/conversations/counts — contagens por visão do inbox (G4-02).
 *
 * Usa o client user-scoped (cookie session) → toda contagem HERDA a RLS de
 * SELECT de `conversations` (fn_can_view_conversation, migration 0035). Um agent
 * em modo own* recebe a contagem do SEU escopo, NUNCA o total da org — a mesma
 * garantia do listing. Head count (count:'exact', head:true) não devolve linhas.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { ok, falhaInterna } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { idsDosCanaisDesativados } from "@/lib/channels/desativado";
import { CONVERSATION_TERMINAL_STATUSES } from "@/lib/schemas";
import { orgTemAutomatico } from "@/lib/ai/agents/org-tem-automatico";
import { comandosDaFila } from "@/lib/inbox/comando-da-conversa";
import { lerContagensEmUmaPassada, type PlacarDaPassada } from "@/lib/inbox/contagens-em-uma-passada";
import { aplicarMarcadores, modoDeEtiqueta } from "@/lib/inbox/marcador-da-conversa";
import { PREDICADOS_AGUARDANDO_RESPOSTA } from "@/lib/inbox/aguardando-resposta";
import { createClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import { idsDeContatosPessoais } from "../_handler";

export const dynamic = "force-dynamic";

/** Um par pronto para virar predicado: coluna e valor. */
export type FiltroDeContagem = readonly [coluna: string, valor: string | boolean];

/**
 * Os filtros AUXILIARES que a lista aplicou e que a contagem tem de aplicar junto.
 *
 * ─── O defeito ─────────────────────────────────────────────────────────────
 * Medido na tela: com "Não lidos" ligado, a lista mostrava ZERO linhas e a aba
 * continuava estampando "Todas 2". Este próprio arquivo já declarava a regra —
 * "um badge que conta o que a aba não mostra manda o atendente procurar trabalho
 * que não existe" — e a regra estava certa: a COBERTURA parou no predicado da
 * aba e nunca alcançou os filtros ao lado dela.
 *
 * ─── Por que uma lista só, e não um `if` por contagem ──────────────────────
 * Uma lista aplicada a TODAS as contagens torna a divergência impossível por
 * construção: não existe o caminho "esqueci de pôr o filtro na contagem X".
 * `tests/unit/badge-espelha-o-filtro.test.ts` vigia que nenhuma contagem seja
 * montada por fora.
 *
 * A busca (`search`) NÃO entra: ela casa contato por uma consulta auxiliar em
 * `contacts`, e repetir aquela lógica aqui criaria uma SEGUNDA régua de busca —
 * e a segunda régua sempre diverge. Enquanto isso, o badge sob busca fica maior
 * que a lista, e isso está declarado, não esquecido.
 */
export function filtrosAuxiliaresDaContagem(
  sp: URLSearchParams,
): FiltroDeContagem[] {
  const filtros: FiltroDeContagem[] = [];
  const canal = sp.get("channel_session_id");
  if (canal) filtros.push(["channel_session_id", canal]);
  // O atendente escolhido pelo gerente. Só id de usuário (uuid) entra: qualquer
  // outra coisa seria ignorada em silêncio e a contagem divergiria da lista.
  const atendente = sp.get("assigned_to");
  if (atendente && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(atendente)) {
    filtros.push(["assigned_to_user_id", atendente]);
  }
  // "Aguardando resposta" (migration 1027): os MESMOS predicados que a lista
  // aplica (`lib/inbox/aguardando-resposta.ts`) — última mensagem do cliente,
  // sem grupos. Só `"true"` liga, como na rota da lista.
  if (sp.get("awaiting_reply") === "true") filtros.push(...PREDICADOS_AGUARDANDO_RESPOSTA);
  // O MARCADOR não entra nesta lista, e não é esquecimento: ele não é
  // IGUALDADE numa coluna, é um `or=` sobre DUAS caixas — `conversations.tags`
  // e o campo calculado do contato. `conversations` não tem coluna `tag` (`tag`
  // é o nome do parâmetro da URL): com ele aqui, o laço lá embaixo pedia
  // `.eq("tag", …)`, o PostgREST devolvia 42703 (`undefined_column`) e a rota
  // INTEIRA respondia 500 — com um marcador filtrado, toda aba do Inbox ficava
  // sem número, a "Fechadas" inclusive (#1223). Quem aplica o marcador é
  // `aplicarMarcador`, a mesma régua que a lista usa.
  return filtros;
}

/** Verdadeiro quando a contagem deve pedir só as não lidas. */
export function contagemSoNaoLidas(sp: URLSearchParams): boolean {
  return sp.get("unread") === "true";
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const supabase = await createClient();

  // D-092: a leitura passa pelo gate único (papel efetivo, MFA da sessão e
  // organização ativa), não só pela RLS: ela não olha o nível da sessão.
  const authz = await requireRole("viewer", { requestId, resource: "conversations" });
  if (!authz.ok) return authz.response;
  const { user, org: activeOrg } = authz;

  const org = activeOrg.orgId;
  const sp = req.nextUrl.searchParams;
  const auxiliares = filtrosAuxiliaresDaContagem(sp);
  const soNaoLidas = contagemSoNaoLidas(sp);
  // ⚠️ O badge conta o MESMO que a lista mostra, então o marcador é lido com
  // `getAll` e o `modo` viaja junto (#1274). Ler com `get` aqui deixaria o badge
  // de um filtro de duas etiquetas contando uma só — e a aba diria "Fila 3"
  // listando duas: exatamente a divergência que este arquivo existe para
  // impedir, agora pelo caminho do marcador em vez do de canal.
  const marcadores = sp.getAll("tag");
  const modo = modoDeEtiqueta(sp.get("modo")) ?? "e";

  // ⚠️ TODA contagem nasce daqui, e daqui já sai com `organization_id` E com os
  // filtros auxiliares. Herdar tira a opção de esquecer: não existe o caminho
  // "montei uma contagem e não pus o filtro".
  //
  // Pessoal não soma em nenhuma aba (spec 21, etapa 7 — critério 3): ao marcar,
  // a contagem cai exatamente nas não-lidas daquele contato. A MESMA exclusão
  // da lista, pela mesma primitiva — sem ela o badge diria o que a aba esconde.
  const pessoais = await idsDeContatosPessoais(supabase, org);
  // Canal desativado nunca entra na inbox: o mesmo corte da lista, para badge
  // e aba nunca divergirem.
  const idsDesativados = await idsDosCanaisDesativados(supabase, org);
  const countExact = (filtrosDaAba: readonly FiltroDeContagem[] = auxiliares) => {
    let q = supabase
      .from("conversations")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org);
    if (idsDesativados.length > 0) q = q.not("channel_session_id", "in", `(${idsDesativados.join(",")})`);
    for (const [coluna, valor] of filtrosDaAba) q = q.eq(coluna, valor);
    // O marcador entra pela régua da LISTA — a mesma função, não uma segunda.
    q = aplicarMarcadores(q, marcadores, modo);
    if (pessoais.length > 0) q = q.not("contact_id", "in", `(${pessoais.join(",")})`);
    if (soNaoLidas) q = q.gt("unread_count_for_assignee", 0);
    return q;
  };

  // Espelha tabToFilter (InboxLayout): unassigned = fila aberta sem dono;
  // mine = atribuídas a mim e ainda ABERTAS; all = tudo que o usuário VÊ.
  //
  // O `not in (terminais)` do `mine` espelha o `exclude_finished` da aba, e o
  // espelhamento é o ponto: um badge que conta o que a aba não mostra é pior
  // que badge nenhum — manda o atendente procurar um trabalho que não existe.
  // O fato ORG-WIDE resolvido ANTES das contagens, porque ele escolhe QUAL
  // conjunto de comandos a Fila pede. `undefined` (não deu para saber) segue a
  // convenção da regra: assume que há automático.
  const automaticoDaOrg = await orgTemAutomatico(supabase, org);

  // O badge de "Minhas" precisa contar o MESMO que a aba lista (#2848): a aba
  // passou a trazer as conversas em que eu PARTICIPO (convite é da conversa), e
  // um badge que só conta `assigned_to=me` mandaria a convidada procurar
  // trabalho que a tela não mostra. Mesma fábrica da aba.
  // ⚠️ Sem data (mock de teste sem `.is`, banco fora) = sem participações = `.eq`
  // de sempre: o badge nunca muda de regra sozinho, só GANHA conversas quando
  // existe convite de pé.
  let idsParticipadas: string[] = [];
  try {
    const participadasDoUsuario = await supabase
      .from("conversation_participants")
      .select("conversation_id")
      .eq("organization_id", org)
      .eq("user_id", user.id)
      .is("left_at", null);
    idsParticipadas = (participadasDoUsuario.data ?? []).map((r) => r.conversation_id);
  } catch {
    idsParticipadas = [];
  }

  // ─── UMA VARREDURA SÓ (oficial #5856, issue #4325 causa 1) ─────────────────
  //
  // Sem etiqueta escolhida, as seis contagens saem de UMA chamada a
  // `fn_inbox_contagens` (migration 1234), `security invoker`: a varredura
  // passa pela MESMA RLS de SELECT de `conversations` que as seis consultas de
  // baixo (visibilidade por atendente, modo "só os meus"). Os filtros viajam
  // como PARÂMETRO — os mesmos ids e listas que o caminho antigo aplica —, então
  // o número sai igual por construção. A equivalência é medida em Postgres por
  // `tests/invariants/contagens-em-uma-passada.test.ts`.
  //
  // Com etiqueta escolhida este caminho NÃO é usado: `aplicarMarcadores` monta
  // um `or=` sobre duas caixas, e reescrevê-lo em SQL criaria a segunda régua
  // do marcador.
  if (marcadores.length === 0) {
    const valorDe = (coluna: string): string | null => {
      const achado = auxiliares.find(([c]) => c === coluna)?.[1];
      return typeof achado === "string" ? achado : null;
    };
    const leitura = await lerContagensEmUmaPassada(supabase, {
      organizacao: org,
      canal: valorDe("channel_session_id"),
      atendente: valorDe("assigned_to_user_id"),
      aguardando: auxiliares.some(([coluna]) => coluna === "awaiting_reply"),
      soNaoLidas,
      usuario: user.id,
      participadas: idsParticipadas,
      comandos: comandosDaFila(automaticoDaOrg),
      desativados: idsDesativados,
      pessoais,
    });
    if (!("erro" in leitura)) return responderPlacar(leitura.placar, requestId);
    // A função pode faltar (banco que ainda não recebeu a 1234) ou o cache do
    // PostgREST pode não a conhecer logo depois do update. O badge não pode cair
    // por isso: segue pelas seis consultas de baixo, que contam o mesmo.
    logger.warn("[conversations/counts] fn_inbox_contagens falhou; caminho das seis consultas", {
      organization_id: org,
      error: leitura.erro.slice(0, 200),
    });
  }

  // ─── O CAMINHO ANTIGO: ETIQUETA escolhida, ou a varredura única falhou ────
  const [fila, automatico, mine, all, closed, archived] = await Promise.all([
    // A FILA DEIXOU DE SER "sem dono + status de espera".
    //
    // Aquele par contava como trabalho humano pendente tudo que o robô estava
    // atendendo: medido na VPS em 2026-08-30, o badge dizia 83 enquanto 47
    // daquelas conversas tinham o automático no comando. Agora ele conta o mesmo
    // predicado que a aba pede — e o espelhamento entre badge e aba é vigiado
    // por `tests/e2e/inbox-abas-espelham-o-comando.spec.ts`,
    // `tests/unit/fila-tem-uma-definicao-so.test.ts` e
    // `tests/invariants/gov-5b-inbox-scope-counts.test.ts`, porque um badge que conta o
    // que a aba não mostra manda o atendente procurar trabalho que não existe.
    countExact().in("comando_da_conversa", comandosDaFila(automaticoDaOrg)),
    // A aba "Automático". Antes ela pedia `status='ai_handling'`, escrito por UM
    // caminho só em produção — por isso vivia quase vazia.
    countExact().eq("comando_da_conversa", "automatico"),
    // Minhas IGNORA o atendente escolhido pelo gerente: a lista da aba pede
    // `assigned_to=me`, que vence a escolha. Com o atendente aqui, o badge
    // contava `eu E ele` (zero) enquanto a aba listava as do gerente.
    // Mesma regra da lista (#2848): sem participações, `.eq` de sempre; com
    // convite de pé, `or=` com as conversas em que eu participo — porque um badge
    // que conta o que a aba não mostra manda a convidada procurar trabalho que a
    // tela não exibe.
    (idsParticipadas.length > 0
      ? countExact(auxiliares.filter(([coluna]) => coluna !== "assigned_to_user_id")).or(
          `assigned_to_user_id.eq.${user.id},id.in.(${idsParticipadas.join(",")})`,
        )
      : countExact(auxiliares.filter(([coluna]) => coluna !== "assigned_to_user_id")).eq(
          "assigned_to_user_id",
          user.id,
        ))
      .not("status", "in", `(${CONVERSATION_TERMINAL_STATUSES.join(",")})`),
    countExact(),
    // A aba "Fechadas" existia SEM número nenhum. Num inbox antigo, é o número
    // que diz o tamanho do arquivo — e a sua ausência fazia a aba parecer um
    // lugar vazio. Mesma fábrica: herda organização e filtros.
    //
    // ⚠️ `eq("closed")`, e NÃO `in(TERMINAIS)` como antes. O par
    // fechada/arquivada agora tem DUAS abas, e cada badge tem de contar
    // exatamente a lista da sua aba: `in(TERMINAIS)` somava arquivadas (e, antes
    // da 0222, resolvidas) no número de "Fechadas", que lista só
    // `status='closed'` — o badge dizia 120 e a lista mostrava 40. Era a mesma
    // classe de defeito que este arquivo já conserta desde a Fila, encontrada
    // aqui no caminho (#923).
    countExact().eq("status", "closed"),
    // A aba "Arquivadas" (#923): a pasta do histórico, separada de "Fechadas"
    // para que arquivar seja reversível e auditável sem se confundir com o
    // encerramento do atendimento.
    countExact().eq("status", "archived"),
  ]);

  const firstErr =
    fila.error ?? automatico.error ?? mine.error ?? all.error ?? closed.error ?? archived.error;
  if (firstErr) {
    return falhaInterna("internal_error", firstErr, { requestId });
  }

  return responderPlacar(
    {
      fila: fila.count ?? 0,
      automatico: automatico.count ?? 0,
      mine: mine.count ?? 0,
      all: all.count ?? 0,
      closed: closed.count ?? 0,
      archived: archived.count ?? 0,
    },
    requestId,
  );
}

/** A resposta das contagens — a mesma forma nos dois caminhos. */
function responderPlacar(placar: PlacarDaPassada, requestId: string): Response {
  return ok(
    {
      fila: placar.fila,
      automatico: placar.automatico,
      // `unassigned` continua respondendo, com o MESMO valor de `fila`. É rota
      // `/api/v1/` versionada: campo não some de uma versão para outra, e um
      // cliente com a página aberta desde antes do deploy segue lendo o nome
      // velho até recarregar.
      unassigned: placar.fila,
      mine: placar.mine,
      all: placar.all,
      closed: placar.closed,
      archived: placar.archived,
    },
    { requestId },
  );
}
