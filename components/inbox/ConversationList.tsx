"use client";
import { conversaPodeEnsinar } from "@/lib/ai/rag/conversa-que-ensina";
import { ehAFila, esperaDaConversa } from "@/lib/inbox/comando-da-conversa";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useT } from "@/hooks/i18n/useT";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { mesmoDiaDaLista, rotuloDoDiaDaLista } from "@/lib/inbox/dias-da-lista";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Check } from "@/lib/ui/icons";
import { useChannelSessions } from "@/hooks/channels/useChannelSessions";

import { useAutomaticoAtivo } from "@/hooks/ai/useAutomaticoAtivo";
import { useMarcarComoExemplo } from "@/hooks/inbox/useMarcarComoExemplo";

import { ConversationListItem } from "./ConversationListItem";
import { EmptyInbox } from "@/components/empty";
import { EmptyPorFiltro } from "./EmptyPorFiltro";
import { cn } from "@/lib/utils";
import { filtrosAuxiliaresAtivos } from "@/lib/inbox/filtros-ativos";
import type {
  ConversationsFilters,
  ConversationWithContact,
} from "@/hooks/inbox/useConversationsRealtime";

interface ListResponse {
  data: ConversationWithContact[];
  meta?: { cursor?: string | null; has_more?: boolean; total?: number };
}

/** Quantas conversas o bloco "Contatos" da busca mostra antes do "Ver todos". */
const CONTATOS_VISIVEIS = 5;

interface Props {
  /** Query já montada no pai — evita duplicar subscription Realtime + refetch. */
  listQuery: UseInfiniteQueryResult<InfiniteData<ListResponse>, Error>;
  /**
   * O bloco CONTATOS da busca: conversas cujo contato casou pelo nome ou telefone,
   * desenhadas ANTES de `listQuery`, que com busca traz só o que casou pelo texto
   * das mensagens. Ausente = a lista de sempre, num bloco só.
   */
  contatosDaBusca?: Pick<
    UseInfiniteQueryResult<InfiniteData<ListResponse>, Error>,
    "data" | "fetchNextPage" | "hasNextPage" | "isError" | "isFetchingNextPage" | "isPending" | "refetch"
  >;
  filters: ConversationsFilters;
  /** O instante da tela, do layout; ausente = relógio local. */
  agora?: Date;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Desliga os filtros auxiliares. Sem ele, o vazio por filtro nao oferece o botao. */
  onLimparFiltros?: () => void;
  /** Notifies parent when the visible list changes (used by keyboard nav). */
  onVisibleChange?: (ids: string[]) => void;
  /**
   * Seleção múltipla (#2484, F1). Quando `onAlternarSelecao` vem, cada linha
   * ganha a caixa de marcação e a lista oferece o "selecionar todas" — sem
   * ela, a lista é exatamente a que era.
   */
  selecionados?: Set<string>;
  onAlternarSelecao?: (id: string) => void;
  onSelecionarTodosVisiveis?: () => void;
  /** Toque longo no cartão (#5589): entra no modo seleção já marcando a conversa tocada. */
  onToqueLongoSelecao?: (id: string) => void;
  /**
   * Quem a rota `usable-for-rag` aceita (atendente para cima, ou admin de
   * plataforma fora do suporte). Sem isto a linha mostra o selo e não o
   * controle: o leitor veria um botão que só devolve 403.
   */
  podeMarcarExemplo?: boolean;
  /** Botão direito na linha. Ver `ConversationListItem`. */
  onMarcarLeitura?: (id: string, naoLida: boolean) => void;
}

export function ConversationList({
  listQuery: q,
  contatosDaBusca,
  filters,
  agora,
  selectedId,
  onSelect,
  onVisibleChange,
  onLimparFiltros,
  selecionados,
  onAlternarSelecao,
  onSelecionarTodosVisiveis,
  onToqueLongoSelecao,
  podeMarcarExemplo = false,
  onMarcarLeitura,
}: Props) {
  const t = useT();
  const localeDaData = useLocaleDeData();
  const rd = useMarcaDoChat();
  // A lista pode responder DURANTE a hidratação, e o HTML do servidor saiu com o
  // esqueleto: até montar, o cliente desenha o mesmo (React #418).
  const montado = useDepoisDeMontar();
  // Só mostra POR ONDE a conversa entrou quando há mais de um número. Com um
  // só, o rótulo seria a mesma palavra em toda linha — ruído que ensina o olho
  // a ignorar a área onde vivem os avisos que importam.
  //
  // `?? []` e não `undefined`: enquanto a lista de canais carrega, o certo é
  // NÃO mostrar. Mostrar e sumir depois é pior que aparecer um instante tarde.
  const canais = useChannelSessions().data ?? [];
  const maisDeUmCanal = canais.length > 1;

  // Fila (G5-03): a lista vem por atividade recente, como as outras abas, e a
  // posição "1º, 2º…" é a ORDEM DE ATENDIMENTO, que o servidor anexa em
  // `queue_position` (o mais antigo na espera é o 1º, mesmo aparecendo embaixo).
  // Não é o índice da linha. Só mostramos posição/espera nessa visão.
  // A Fila deixou de mandar `assigned_to=unassigned` (agora pede `comando`), e
  // sem esta linha a numeração "1º, 2º…" e o tempo de espera sumiriam da única
  // visão em que servem para alguma coisa — sem erro nenhum, só sumiriam.
  const isQueue = ehAFila(filters);
  // Uma leitura por lista, compartilhada por todas as linhas (react-query dedupa
  // com o cabeçalho, que faz a mesma pergunta).
  const automaticoDaOrg = useAutomaticoAtivo();

  /**
   * O "exemplo para a IA" (#3006) mora AQUI, uma vez por lista — e não em cada
   * linha. A mutação é a mesma para todas as linhas, e a linha é renderizada
   * sem `QueryClientProvider` em vários testes do repo: um hook por linha
   * derrubaria todos com "No QueryClient set". Mesma razão do `automaticoDaOrg`
   * logo acima.
   */
  const { alternar: alternarExemplo } = useMarcarComoExemplo();

  // Sem filtro de cliente: TODO filtro é parâmetro do schema e roda no banco.
  // `clientFilter` era o mecanismo que permitia um filtro existir fora do contrato
  // — e foi por ele que "Não lidos" virou ilha, fora da cerca que vigia os demais.
  const daLista = useMemo(
    () => (q.data?.pages.flatMap((p) => p.data) ?? []) as ConversationWithContact[],
    [q.data],
  );
  /**
   * A BUSCA EM DOIS BLOCOS: primeiro quem casou pelo CONTATO, depois quem casou
   * pelo TEXTO. A rota já tira do segundo o contato do primeiro; o filtro aqui
   * cobre a corrida entre as duas leituras, para a mesma linha não sair duas vezes.
   */
  const emBlocos = Boolean(contatosDaBusca);
  const contatos = useMemo(
    () => (contatosDaBusca?.data?.pages.flatMap((p) => p.data) ?? []) as ConversationWithContact[],
    [contatosDaBusca?.data],
  );
  // O "Ver todos" vale para o termo em que foi clicado: outra busca volta aos 5.
  const [buscaAberta, setBuscaAberta] = useState<string | null>(null);
  const contatosAbertos = buscaAberta !== null && buscaAberta === filters.search;
  const contatosVisiveis = useMemo(
    () => (contatosAbertos ? contatos : contatos.slice(0, CONTATOS_VISIVEIS)),
    [contatos, contatosAbertos],
  );
  const mensagens = useMemo(() => {
    if (contatos.length === 0) return daLista;
    const jaNosContatos = new Set(contatos.map((c) => c.id));
    return daLista.filter((c) => !jaNosContatos.has(c.id));
  }, [contatos, daLista]);
  /** O que está na tela, na ordem da tela: navegação, seleção e vazio leem isto. */
  const items = useMemo(() => [...contatosVisiveis, ...mensagens], [contatosVisiveis, mensagens]);

  // Notify parent of currently-visible IDs (for j/k nav). Must use effect
  // (not render-time call) — invoking onVisibleChange during render triggers
  // setState in InboxLayout from inside ConversationList's render phase,
  // which React 19 forbids.

  /**
   * O badge de atendente só entra quando DISCRIMINA — mesma regra do badge de
   * canal, e pelo mesmo motivo escrito lá: rótulo que se repete em toda linha
   * ensina o olho a ignorar a área onde vivem os avisos que importam.
   *
   * Medido nas abas: "Fila" pede `comando=aguardando` (nenhuma linha tem dono —
   * a régua põe quem tem dono em `humano`), "Minhas" filtra `assigned_to=me`
   * (todas têm o MESMO) e "Automático" pede `comando=automatico` (também sem
   * dono, pela mesma razão). Sobram "Todas" e "Fechadas" — e mesmo nelas, só
   * vale se a página realmente tiver mais de um dono distinto.
   *
   * O `filters.comando` entrou junto com as abas novas: sem ele, a Fila voltaria
   * a repetir o mesmo selo de atendente em cada uma das linhas.
   */
  const mostrarAtendente = useMemo(() => {
    if (filters.assigned_to) return false;
    if (filters.comando && !filters.comando.includes("humano")) return false;
    const donos = new Set(
      items.map((i) => i.assigned_to_user_id).filter((id): id is string => Boolean(id)),
    );
    return donos.size > 1;
  }, [filters.assigned_to, filters.comando, items]);

  /**
   * O ícone de robô, mesma regra dos dois badges acima: só entra quando
   * DISCRIMINA. A aba "Automático" pede `comando=["automatico"]` — toda linha
   * já é robô, e repetir o ícone em cada uma vira ruído. Nas outras abas a
   * lista é mista (ou pode ser), então o ícone segue dizendo algo.
   */
  const mostrarAutomatico =
    !(filters.comando?.length === 1 && filters.comando[0] === "automatico");

  useEffect(() => {
    if (onVisibleChange) onVisibleChange(items.map((i) => i.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  // O SKELETON É DA PRIMEIRA CARGA (#2366) — nunca do refetch.
  //
  // `isLoading` só é verdadeiro sem dado nenhum na tela: o refetch em voo
  // mantém a resposta anterior, e a troca de chave (quando o automatico-ativo
  // responde) herda a lista anterior pelo `placeholderData` do hook — só essa
  // troca: aba ou busca nova é outra lista, e volta ao skeleton. `items.length === 0` declara a regra em palavras — o preço de
  // reconstruí-la aqui é o defeito inteiro desta issue.
  //
  // `isPending`, e não `isLoading` (#2365): a consulta SEGURADA da Fila — a que
  // espera o fato org-wide antes de sair, para não pedir a mesma lista duas
  // vezes — está pendente SEM estar buscando, e `isLoading` seria falso ali. A
  // diferença não é cosmética: com `isLoading`, a espera de ~200ms do fato
  // caía no vazio por AUSÊNCIA e a tela dizia "Sem conversas por aqui" — caixa
  // vazia em vez de "está vindo". `isPending` continua falso no refetch (há
  // dado), então a regra do #2366 segue de pé: sem dado é primeira carga.
  if (!montado || (!emBlocos && q.isPending && items.length === 0)) {
    return (
      <div className="space-y-3 p-3">
        {[1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }

  // O erro só fala quando NÃO HÁ O QUE PRESERVAR (#2366).
  //
  // Um refetch que falha com a lista na tela deixa a lista onde está: trocar
  // uma tela cheia por "Erro ao carregar conversas" é trocar um problema de
  // rede por uma caixa de entrada vazia — e o `queryFn` do hook já disparou o
  // toast com o motivo cru. Sem dado nenhum (primeira carga), o erro continua
  // sendo tudo o que existe para mostrar, com o botão de tentar de novo.
  if (!emBlocos && q.isError && q.data === undefined) {
    return (
      <div className="p-4 text-center text-sm text-muted-foreground">
        <p>{t("Erro ao carregar conversas.")}</p>
        <Button
          size="sm"
          variant="outline"
          className="mt-2"
          onClick={() => q.refetch()}
        >
          {t("Tentar novamente")}
        </Button>
      </div>
    );
  }

  // Vazio por AUSENCIA: a caixa esta mesmo vazia, e o texto pode prometer que
  // mensagens vao aparecer. Este e o unico caso que ainda sai por `return`
  // precoce, porque aqui nao ha pagina seguinte a alcancar.
  const filtrosAtivos = filtrosAuxiliaresAtivos(filters);
  if (items.length === 0 && filtrosAtivos.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyInbox />
      </div>
    );
  }

  const linha = (c: ConversationWithContact, destacarNome = false) => (
    <ConversationListItem
      conversation={c}
      agora={agora}
      isSelected={c.id === selectedId}
      onSelect={onSelect}
      naFila={isQueue}
      queuePosition={isQueue ? (c.queue_position ?? undefined) : undefined}
      termoDaBusca={filters.search ?? ""}
      destacarNome={destacarNome}
      mostrarCanal={maisDeUmCanal}
      mostrarAtendente={mostrarAtendente}
      mostrarAutomatico={mostrarAutomatico}
      automaticoDaOrg={automaticoDaOrg.data}
      selecionado={selecionados?.has(c.id)}
      onAlternarSelecao={onAlternarSelecao}
      onMarcarLeitura={onMarcarLeitura}
      onToqueLongo={onToqueLongoSelecao}
      emModoSelecao={!!selecionados && selecionados.size > 0}
      // Só conversa encerrada pode ser marcada (a rota recusa a aberta com 409); a já
      // marcada mantém a estrela para poder ser desmarcada.
      onAlternarExemplo={
        podeMarcarExemplo && (conversaPodeEnsinar(c.status) || Boolean(c.usable_for_rag))
          ? alternarExemplo
          : undefined
      }
    />
  );

  const contatosCarregando = Boolean(contatosDaBusca?.isPending) && contatos.length === 0;
  const contatosComErro = Boolean(contatosDaBusca?.isError) && contatosDaBusca?.data === undefined;
  const mensagensCarregando = emBlocos && q.isPending && daLista.length === 0;
  const mensagensComErro = emBlocos && q.isError && q.data === undefined;
  const totalDeContatos = contatosDaBusca?.data?.pages[0]?.meta?.total;
  const totalDeMensagens = emBlocos ? q.data?.pages[0]?.meta?.total : undefined;
  const nadaEncontrado =
    emBlocos &&
    items.length === 0 &&
    !contatosCarregando &&
    !mensagensCarregando &&
    !contatosComErro &&
    !mensagensComErro;

  const cabecalhoDoBloco = (nome: string, total: number | undefined, testId: string) => (
    <h3
      data-testid={testId}
      data-rd-chat={rd("busca-bloco")}
      className="sticky top-0 z-20 bg-surface px-4 pb-1 pt-3 text-xs font-medium text-text-muted"
    >
      {total === undefined ? nome : `${nome} · ${total}`}
    </h3>
  );
  const esqueletoDoBloco = (
    <div className="space-y-3 p-3">
      {[1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-16 w-full" />
      ))}
    </div>
  );
  const erroDoBloco = (tentar: () => void) => (
    <div className="p-4 text-center text-sm text-muted-foreground">
      <p>{t("Erro ao carregar conversas.")}</p>
      <Button size="sm" variant="outline" className="mt-2" onClick={tentar}>
        {t("Tentar novamente")}
      </Button>
    </div>
  );

  return (
    <div className="flex h-full flex-col">
      {/* A folga do botão flutuante "Nova conversa" (#5465) fica no FIM do
          conteúdo que rola, e não no contêiner da coluna — lá ela virava uma
          faixa fixa em branco acima da barra de baixo (#5583). Os 64px somam
          a área segura do rodapé. No redesign a reserva não se aplica (como
          antes, quando a coluna a omitia com `rd("lista")` ligado). */}
      <div
        // `data-selecionando`: com alguma conversa marcada, as caixas de todos
        // os cartões ficam à vista (#5472, "ou no modo seleção"). No v2 a
        // visibilidade da caixa é do CSS (`data-rd-selecao`); a classe de grupo
        // é só do visual antigo.
        data-selecionando={selecionados && selecionados.size > 0 ? "" : undefined}
        className={cn(
          "flex-1 overflow-y-auto",
          !rd("lista-itens") && "group/lista max-md:pb-[calc(4rem_+_env(safe-area-inset-bottom,0px))]",
        )}
        data-rd-chat={rd("lista-itens")}
        data-rd-selecao={rd("lista-itens") && (selecionados && selecionados.size > 0 ? "ligada" : "desligada")}
      >
        {/* Vazio por FILTRO: fica DENTRO do return, nunca como `return` precoce —
            e por isso o bloco do `hasNextPage` abaixo continua sendo alcancado. */}
        {nadaEncontrado && (
          <div data-testid="busca-sem-resultado" className="flex flex-col items-center gap-2 p-6 text-center">
            <p className="max-w-full text-sm font-medium break-words text-text">
              {t("Nada encontrado para “{texto}”.").replace("{texto}", () => filters.search ?? "")}
            </p>
            <p className="text-xs text-text-muted">{t("Confira a grafia ou busque pelo telefone.")}</p>
            {onLimparFiltros && (
              <Button size="sm" variant="outline" onClick={onLimparFiltros} className="max-md:min-h-11">
                {t("Limpar filtros")}
              </Button>
            )}
          </div>
        )}
        {!emBlocos && items.length === 0 && filtrosAtivos.length > 0 && (
          <EmptyPorFiltro filtros={filtrosAtivos} onLimpar={onLimparFiltros} />
        )}
        {/* Grupos tem uma regra que o vazio sozinho não conta: conversa de grupo
            só nasce na primeira mensagem recebida depois de o grupo ser ligado em
            Conexões › Grupos (spec: "Só entram os grupos escolhidos. O padrão é
            desligado"). A frase diz a regra, não o diagnóstico: o filtro Grupos
            soma com Fila e Busca, e a lista pode vir vazia com grupos ligados.
            Sem esta linha o operador só ouve "Nenhuma conversa com esses
            filtros" e acha o botão quebrado (issue #2103). */}
        {items.length === 0 && filters.is_group && (
          <p className="px-6 pb-6 text-center text-xs text-text-subtle">
            {t("Só entram na inbox os grupos ligados em Conexões › Grupos, e cada um aparece aqui a partir da primeira mensagem recebida depois de ligar (o histórico anterior não entra).")}
          </p>
        )}
        {/* Cabeça da seleção em lote (#2484, F1): marca de uma vez tudo o que
            está na tela. Some com a lista vazia — oferecer "selecionar todas"
            quando não há nenhuma é botão de mentira. */}
        {onAlternarSelecao && items.length > 0 && (
          <div
            data-rd-chat={rd("selecionar-todas")}
            // A linha fixa em cima de toda a lista era o segundo peso de
            // formulário da coluna (#5472). Continua no DOM; só aparece com o
            // ponteiro sobre a lista, foco dentro, toque ou seleção em curso.
            // Só no visual antigo: o v2 já resolve por `data-rd-selecao`.
            className={cn(
              "flex items-center gap-2 border-b border-border/70 px-3 py-1.5",
              !rd("selecionar-todas") &&
                "opacity-0 transition-opacity focus-within:opacity-100 group-hover/lista:opacity-100 md:pointer-coarse:opacity-100 group-data-[selecionando]/lista:opacity-100",
            )}
          >
            <button
              type="button"
              role="checkbox"
              aria-checked={
                selecionados
                  ? items.every((c) => selecionados.has(c.id))
                  : false
              }
              aria-label={t("Selecionar todas as conversas visíveis")}
              title={t("Selecionar todas")}
              data-testid="selecionar-todas-visiveis"
              onClick={onSelecionarTodosVisiveis}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border border-muted-foreground bg-background transition-colors hover:bg-surface-elevated focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent"
            >
              {selecionados && items.every((c) => selecionados.has(c.id)) && (
                <Check size={12} weight="bold" aria-hidden />
              )}
            </button>
            <span className="text-xs text-text-muted">{t("Selecionar todas")}</span>
          </div>
        )}
        {emBlocos && (contatosCarregando || contatosComErro || contatos.length > 0) && (
          // Cada bloco é uma `section`: o cabeçalho grudado do primeiro sai junto
          // com ele, em vez de ficar por baixo do segundo.
          <section aria-label={t("Contatos")}>
            {cabecalhoDoBloco(t("Contatos"), contatosCarregando ? undefined : totalDeContatos, "busca-bloco-contatos")}
            {contatosCarregando ? esqueletoDoBloco : null}
            {contatosComErro ? erroDoBloco(() => void contatosDaBusca?.refetch()) : null}
            {contatosVisiveis.map((c) => (
              <Fragment key={c.id}>{linha(c, true)}</Fragment>
            ))}
            {!contatosAbertos && contatos.length > CONTATOS_VISIVEIS && (
              <button
                type="button"
                data-testid="busca-ver-todos-os-contatos"
                data-rd-chat={rd("busca-mais")}
                onClick={() => setBuscaAberta(filters.search ?? null)}
                className="w-full px-4 py-2 text-left text-xs font-medium text-accent hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent max-md:min-h-11"
              >
                {totalDeContatos === undefined
                  ? t("Ver todos os contatos")
                  : t("Ver todos os {n} contatos").replace("{n}", String(totalDeContatos))}
              </button>
            )}
            {contatosAbertos && contatosDaBusca?.hasNextPage && (
              <div className="flex justify-center p-3">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void contatosDaBusca.fetchNextPage()}
                  disabled={contatosDaBusca.isFetchingNextPage}
                >
                  {contatosDaBusca.isFetchingNextPage ? t("Carregando…") : t("Carregar mais")}
                </Button>
              </div>
            )}
          </section>
        )}
        {emBlocos &&
          (mensagensCarregando || mensagensComErro || mensagens.length > 0) &&
          cabecalhoDoBloco(t("Nas mensagens"), mensagensCarregando ? undefined : totalDeMensagens, "busca-bloco-mensagens")}
        {mensagensCarregando ? esqueletoDoBloco : null}
        {mensagensComErro ? erroDoBloco(() => void q.refetch()) : null}
        {mensagens.map((c, i) => {
          // Separador de dia (#5589): só no celular. O dia é o da mesma
          // régua que ordena a aba: na Fila a ESPERA, nas demais `last_message_at`.
          const diaDaOrdem = (x: (typeof items)[number]) =>
            isQueue ? esperaDaConversa(x) : x.last_message_at;
          const diaDaLinha = diaDaOrdem(c);
          const anterior = mensagens[i - 1];
          const abreOutroDia = !emBlocos && !mesmoDiaDaLista(diaDaLinha, anterior ? diaDaOrdem(anterior) : undefined);
          return (
            <Fragment key={c.id}>
              {abreOutroDia && (
                <div
                  data-testid={`separador-de-dia-${c.id}`}
                  data-rd-chat={rd("separador-dia")}
                  className="sticky top-0 z-10 bg-surface/95 px-4 py-1 text-xs font-medium text-text-muted md:hidden"
                >
                  {rotuloDoDiaDaLista(diaDaLinha, localeDaData, undefined, t)}
                </div>
              )}
              {linha(c)}
            </Fragment>
          );
        })}
        {q.hasNextPage && (
          <div className="flex justify-center p-3">
            <Button
              size="sm"
              variant="outline"
              onClick={() => q.fetchNextPage()}
              disabled={q.isFetchingNextPage}
            >
              {q.isFetchingNextPage ? t("Carregando…") : t("Carregar mais")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
