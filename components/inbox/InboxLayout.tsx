"use client";
import { useCallback, useEffect, useMemo, useRef, useState, startTransition } from "react";
import { useT } from "@/hooks/i18n/useT";
import { useTrocaDeOrganizacaoDaConversa } from "@/hooks/inbox/useTrocaDeOrganizacaoDaConversa";
import { useAtalhoDeBuscaNaConversa } from "@/hooks/inbox/useAtalhoDeBuscaNaConversa";
import { useAgoraDaTela } from "@/hooks/system/useAgoraDaTela";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useAuth, usePermission } from "@/hooks/auth/AuthProvider";
import { roleAtLeast } from "@/lib/auth/types";
import { useBulkConversations, type AcaoEmLote } from "@/hooks/inbox/useBulkConversations";
import { useSelecaoEmLote } from "@/hooks/inbox/useSelecaoEmLote";
import { travasDoComposer } from "@/lib/inbox/travas-do-composer";
import { JanelaFechadaAviso } from "@/components/inbox/JanelaFechadaAviso";
import { NumeroForaDoAr } from "@/components/inbox/NumeroForaDoAr";
import { AvisoDeConexao, useBloqueioPelaConexao } from "@/components/inbox/AvisoDeConexao";
import { useClaimConversation } from "@/hooks/inbox/useClaimConversation";
import { useCloseConversation } from "@/hooks/inbox/useCloseConversation";
import { useMarkAsRead } from "@/hooks/inbox/useMarkAsRead";
import { useMarkAsUnread } from "@/hooks/inbox/useMarkAsUnread";
import { gravarFiltrosLembrados, lerFiltrosLembrados } from "@/lib/inbox/filtros-lembrados";
import {
  useContatosDaBusca,
  useConversationsRealtime,
  type ConversationsFilters,
  type ConversationWithContact,
} from "@/hooks/inbox/useConversationsRealtime";
import { useConversation, isNotFound } from "@/hooks/inbox/useConversation";
import { useParticipantesDaConversa } from "@/hooks/inbox/useParticipantesDaConversa";
import { useParticipacoesRealtime } from "@/hooks/inbox/useParticipacoesRealtime";
import { ConversationList } from "./ConversationList";
import { BarraDeAcoesEmLote } from "./BarraDeAcoesEmLote";
import { EtiquetarConversasEmLote, type ContatoDoLote } from "./EtiquetarConversasEmLote";
import { InboxFilters, type InboxFiltersValue, type InboxTab } from "./InboxFilters";
import { ChatThread } from "./ChatThread";
import { Composer, type ComposerHandle, type RascunhoDoComposer } from "./Composer";
import { temRascunho } from "@/components/inbox/rascunho-do-composer";
import { useLayoutDaConversa } from "@/hooks/inbox/useLayoutDaConversa";
import { ConversationHeader } from "./ConversationHeader";
import { BotaoIniciarConversa } from "./PainelIniciarConversa";
import { RetentionNotice } from "./RetentionNotice";
import { AvisoDeRitmo } from "./AvisoDeRitmo";
import { CRMSidePanel } from "./CRMSidePanel";
import { ColunaDaInbox } from "./ColunaDaInbox";
import { gradeDoDesktop, LARGURA_DO_TRILHO_DO_PAINEL } from "@/lib/inbox/hierarquia-da-inbox";
import type { ModuloDaLateral } from "@/lib/inbox/modulos-da-lateral";
import type { Message as ConversationMensagem } from "@/lib/types/messaging";
import { InboxKeyboardShortcuts } from "./InboxKeyboardShortcuts";

import { ShortcutsHelpDialog } from "./ShortcutsHelpDialog";
import { EncaminharDialog } from "./EncaminharDialog";
import { useEncaminharMensagem } from "@/hooks/inbox/useEncaminharMensagem";
import { OpenConversationProvider } from "@/hooks/notifications/OpenConversationContext";
// ADR-05: ícone de feature sai do mapa canônico, nunca do pacote direto.
import { CaretLeft, ChatCircle, MagnifyingGlass, X } from "@/lib/ui/icons";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import type { BloqueioDoBotao } from "@/lib/billing/planos/estado-do-bloqueio";
import { cn } from "@/lib/utils";
import { comandosDaFila } from "@/lib/inbox/comando-da-conversa";
import { togglePainelDoContato } from "@/app/actions/inbox/togglePainelDoContato";
import type { AvisoDeRascunho } from "@/lib/inbox/rascunho-sugerido";
import { buscaValeConsulta } from "@/lib/inbox/termo-de-busca";
import { useAutomaticoAtivo } from "@/hooks/ai/useAutomaticoAtivo";
import { useAlturaVisivel } from "@/lib/ui/altura-visivel";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { CabecalhoDaLista } from "@/components/inbox/redesign/CabecalhoDaLista";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import {
  LIMITES_FICHA,
  LIMITES_LISTA,
  faixaDaLargura,
  gravarLarguras,
  largurasPadrao,
  lerLarguras,
  moverPorSeta,
  resolverLarguras,
  type Faixa,
  type LargurasDoInbox,
} from "@/lib/inbox/larguras-do-inbox";

/**
 * QUAL COLUNA APARECE NO CELULAR — as duas saem da MESMA pergunta.
 *
 * Abaixo do `md` só cabe uma coluna por vez, então a lista e a conversa se
 * alternam. O defeito que esta função existe para tornar impossível é as duas
 * decidirem por dados DIFERENTES: a lista somia com `selectedId` (o id) e a
 * conversa aparecia com `selectedConversation` (o objeto já carregado). Entre
 * uma coisa e a outra existe uma janela em que nenhuma das duas aparece — e
 * essa janela tem dois casos reais no telefone:
 *
 *   1. o deep-link `/inbox/<id>`, enquanto a busca única ainda responde;
 *   2. a conversa fora do acesso, que é estado PERMANENTE — e cuja mensagem
 *      ("Conversa não encontrada") ficava escondida junto, deixando o dono
 *      numa tela branca sem nem o botão de voltar.
 *
 * Com uma pergunta só, "as duas escondidas" deixa de ser representável.
 * `md:flex` em ambas: no desktop as duas colunas convivem e a regra não vale.
 *
 * CONVERSA EM TELA CHEIA (F2 da ADR-0006). Escolhida, a conversa vira uma
 * camada `fixed` abaixo do `md`, em vez de um layout novo:
 *
 *   - `z-[45]` cobre o TopBar (z-20) e a barra de abas (z-40) sem que ninguém
 *     os edite, e fica abaixo das faixas de cima e dos portais Radix (z-50);
 *   - o topo desconta `--faixas-de-cima`: o aviso de canal caído é o único
 *     sinal de "nada entra nem sai" quando só há um número;
 *   - `--vv-topo`/`--vv-altura` (`useAlturaVisivel`) colam a camada na área
 *     visível com o teclado aberto; sem eles vale o `100dvh`;
 *   - a área segura de baixo sai quando o teclado abre, porque aí o indicador
 *     de home não está na tela.
 *
 * A lista fica `invisible`, e não `hidden`: sai da frente, do foco e da
 * árvore de acessibilidade, mas guarda a rolagem para quando a pessoa voltar.
 * Nenhum ancestral pode ter `transform`/`filter`/`contain` — isso quebraria o
 * `fixed`; o e2e `atender-pelo-celular` mede o topo.
 */
const CAMADA_DA_CONVERSA = [
  "max-md:fixed max-md:inset-x-0 max-md:z-[45] max-md:bg-background",
  "max-md:top-[max(var(--vv-topo,0px),var(--faixas-de-cima,0px))]",
  "max-md:h-[calc(var(--vv-topo,0px)+var(--vv-altura,100dvh)-max(var(--vv-topo,0px),var(--faixas-de-cima,0px)))]",
  "max-md:pt-[env(safe-area-inset-top)] max-md:pb-[env(safe-area-inset-bottom)] max-md:data-[teclado-aberto]:pb-0",
].join(" ");

export function colunasDoCelular(temSelecao: boolean): { lista: string; conversa: string } {
  return {
    lista: temSelecao ? "max-md:invisible flex" : "flex",
    conversa: temSelecao ? `flex ${CAMADA_DA_CONVERSA}` : "hidden md:flex",
  };
}

/** A marca que o Inbox põe na entrada do histórico: conversas abertas desde a lista. */
const MARCA_DO_INBOX = "inboxProfundidade";

/**
 * VOLTAR DESFAZ O PASSO, EM VEZ DE EMPILHAR (F2 da ADR-0006).
 *
 * Abrir a partir da lista empilha uma entrada com profundidade 1; abrir outra
 * conversa a partir dessa soma 1 (o "Transferir para outro número", o aviso de
 * número fora do ar, o j/k). Voltar anda a profundidade inteira para trás, e o
 * `popstate` devolve a lista pelo efeito de `idNaUrl` — o gesto do sistema e o
 * botão "‹ Conversas" passam a concordar.
 *
 * Sem marca (deep-link, clique no aviso) voltar troca a entrada no lugar, e
 * trocar de conversa também: a pilha não cresce, e o gesto do sistema não
 * reabre a conversa que a pessoa acabou de fechar. Se a troca empilhasse, um
 * link direto X seguido de "Transferir" para Y deixaria [X, lista], e o voltar
 * do sistema reabriria X. Custo aceito: no computador, j/k depois de um link
 * direto não deixa rastro no voltar do navegador.
 *
 * Uma navegação do próprio Next (`router.push`, ex.: `PainelIniciarConversa`,
 * `ContactCard`) DESCARTA a marca — o roteador grava o próprio estado por
 * cima. A entrada nasce sem marca, o "‹" troca no lugar e a pilha fica
 * [lista, lista]: o voltar do sistema parece "não fazer nada" uma vez. É o
 * preço de não reabrir conversa, não um laço.
 *
 * O Next 16 copia o estado interno dele para dentro do objeto passado ao
 * `pushState` (`copyNextJsInternalHistoryState`), então a marca sobrevive.
 * Devolve `"pelo-historico"` quando quem troca a seleção é o `popstate`.
 */
export function navegarNoInbox(
  url: string,
  de: string | null,
  para: string | null,
): "trocou" | "pelo-historico" {
  const historia = window.history;
  const marca: unknown = (historia.state as Record<string, unknown> | null)?.[MARCA_DO_INBOX];
  const profundidade = typeof marca === "number" && marca > 0 ? marca : 0;
  if (para !== null) {
    const proxima = de === null ? 1 : profundidade > 0 ? profundidade + 1 : 0;
    if (proxima > 0) historia.pushState({ [MARCA_DO_INBOX]: proxima }, "", url);
    else historia.replaceState(null, "", url);
    return "trocou";
  }
  if (profundidade > 0) {
    historia.go(-profundidade);
    return "pelo-historico";
  }
  historia.replaceState(null, "", url);
  return "trocou";
}

/**
 * A LISTA ESCONDIDA NÃO GUARDA O FOCO. No celular a lista fica `invisible`
 * atrás da conversa, e no Safari do iPhone tocar num botão não tira o foco do
 * campo: a busca seguiria focada, com o teclado aberto, filtrando uma lista
 * que ninguém vê. Só age com a lista de fato escondida — no computador ela
 * segue visível e o foco (do teclado, inclusive) fica onde a pessoa o deixou.
 */
export function soltarFocoEscondido(lista: HTMLElement | null): void {
  const ativo = document.activeElement;
  if (!lista || !(ativo instanceof HTMLElement) || !lista.contains(ativo)) return;
  if (getComputedStyle(lista).visibility === "hidden") ativo.blur();
}

/**
 * O QUE CADA ABA SIGNIFICA. Exportada porque é a definição em si — o defeito
 * que este mapa já teve (Minhas mostrando tudo que o atendente fechou) não
 * aparece em nenhuma tela até alguém reclamar, então vale prender por teste.
 */
export function tabToFilter(
  tab: InboxFiltersValue["tab"],
  automaticoDaOrg?: boolean,
): Partial<ConversationsFilters> {
  switch (tab) {
    case "unassigned":
      // A FILA PERGUNTA POR QUEM MANDA, NÃO POR STATUS.
      //
      // Antes ela pedia `assigned_to=unassigned` + os dois estados de espera. Só
      // que "sem dono e aberta" é também a conversa que o robô está atendendo
      // agora — medido na VPS em 2026-08-30, a aba dizia 83 e 47 daquelas tinham
      // o automático no comando. O atendente abria a Fila e via como trabalho
      // dele quase tudo que já estava sendo respondido.
      //
      // `comandosDaFila` é quem cruza isso com o fato org-wide: numa instalação
      // sem nenhum agente no ar, `automatico` também é "esperando gente".
      return { comando: comandosDaFila(automaticoDaOrg) };
    case "mine":
      // Sem `exclude_finished` a aba mostra tudo que o atendente JÁ atendeu —
      // `Fechar` muda o status mas não solta o dono (de propósito: quem atendeu
      // é histórico). O lugar de "minhas fechadas" é a aba Fechadas.
      return { assigned_to: "me", exclude_finished: true };
    case "closed":
      return { status: "closed" };
    case "archived":
      // O ARQUIVO É UM ESTADO SÓ ELE, não `in(terminais)`.
      //
      // `CONVERSATION_TERMINAL_STATUSES` responde outra pergunta ("o que sai do
      // fluxo vivo", usada pelo `exclude_finished` de Minhas). Reaproveitá-la
      // aqui faria a aba Arquivadas listar também as fechadas — duas abas com a
      // mesma lista e badges diferentes, que é a mentira de tela que o mapa
      // abaixo existe para impedir.
      return { status: "archived" };
    case "ai":
      // `ai_handling` é escrito por UM caminho só em produção (a volta pelo botão
      // "Devolver ao automático"), então a aba vivia mostrando 2 enquanto o robô
      // atendia 47. Agora ela pergunta a régua do MOTOR.
      return { comando: ["automatico"] };
    case "all":
    default:
      return {};
  }
}

const FILTER_TABS: InboxTab[] = ["unassigned", "mine", "all", "closed", "archived", "ai"];

/**
 * Lê ?filter= (G4-02, deep-link). ?filter=all é HONRADO mesmo para agent — a
 * lista volta RLS-scoped (a tab só some cosmeticamente); default: fila.
 */
function parseFilterParam(v: string | null): InboxTab {
  return v && FILTER_TABS.includes(v as InboxTab) ? (v as InboxTab) : "unassigned";
}

/**
 * O getter de `window.localStorage` LANÇA (`SecurityError`) quando o navegador
 * bloqueia o armazenamento do site. O `try` de `lerLarguras`/`gravarLarguras`
 * só protege `getItem`/`setItem`; o getter tem de ser lido aqui dentro.
 */
function armazenamentoDoNavegador(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * A LARGURA DO TRILHO DO PAINEL RECOLHIDO (issue #3004).
 *
 * Recolher o painel do contato não é só escondê-lo: a conversa recebe a largura
 * que ele ocupava. O que fica é um trilho estreito com o botão de expandir — sem
 * ele o painel sumiria sem porta de volta. É o mesmo desenho do recolher do menu
 * da esquerda (`Sidebar`, o trilho de `w-16`), só que em 44px: aqui não há
 * rótulo nem contador, só o controle.
 */

interface InboxLayoutProps {
  initialSelectedId?: string | null;
  /** Fase F3, tarefa 9: item "leads" da matriz do plano, para o "Novo Lead" do painel lateral. */
  bloqueio?: BloqueioDoBotao;
  /** Rascunho sugerido por integração (issue #1611) — `null` é o caso comum. */
  rascunho?: AvisoDeRascunho | null;
  /**
   * O painel do contato começa recolhido? Vem do cookie lido no SERVIDOR
   * (`app/app/inbox/page.tsx`), como `sidebar_collapsed` no layout da casca: é o
   * que evita o painel nascer aberto e pular para trilho depois da hidratação.
   */
  painelRecolhidoInicial?: boolean;
  /**
   * Quais módulos da lateral do contato aparecem, e em que ordem (#3008).
   *
   * Vem do SERVIDOR (`app/app/inbox/page.tsx` -> `carregarModulosDaLateral`),
   * pela mesma razão do recolhido acima: a preferência é da pessoa, mora no
   * metadata dela, e o primeiro paint já tem de sair com ela — ler no cliente
   * faria a lateral nascer completa e "pular" para a escolhida.
   */
  modulosDaLateral?: ModuloDaLateral[];
  /** A organização assina as mensagens dos atendentes (oferece "Enviar sem assinatura"). */
  assinaHumanos?: boolean;
  /**
   * O instante em que o SERVIDOR pintou a Inbox, em ISO. O primeiro render usa
   * este relógio para o HTML e a hidratação dizerem a mesma coisa; ausente =
   * relógio local.
   */
  agoraInicial?: string | null;
}

export function InboxLayout({
  initialSelectedId = null,
  bloqueio,
  rascunho = null,
  painelRecolhidoInicial = false,
  modulosDaLateral,
  assinaHumanos = false,
  agoraInicial = null,
}: InboxLayoutProps = {}) {
  const t = useT();
  const rd = useMarcaDoChat();
  const { activeOrg, user } = useAuth();
  useParticipacoesRealtime(user.id, activeOrg?.orgId ?? null);
  const supportReadonly = user.support?.access_mode === "support_readonly";
  const orgId = activeOrg?.orgId ?? null;

  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tab = parseFilterParam(searchParams.get("filter"));
  const idNaUrl = searchParams.get("id");
  /**
   * `?tag=` é o destino do link de cada linha do relatório Por etiqueta
   * (#1891): a lista nasce filtrada pelo marcador escolhido lá. Sem esta
   * leitura o link abriria o Inbox SEM filtrar nada — um link que promete
   * conversa e entrega caixa de entrada inteira.
   *
   * Uma etiqueta só: o filtro de VÁRIAS (#1886) é o da própria tela, e uma
   * query repetida aqui não teria como distinguir E de OU no seletor.
   */
  const tagNaUrl = searchParams.get("tag");

  // tab vive na URL (?filter=); os demais filtros são estado local de sessão —
  // exceto a etiqueta, que entra UMA vez, na abertura, pela URL, e o número, o
  // "Não lidos" e o "Aguardando resposta", lembrados por organização
  // (lib/inbox/filtros-lembrados).
  const [aux, setAux] = useState<Omit<InboxFiltersValue, "tab">>({
    search: "",
    onlyUnread: false,
    onlyAwaitingReply: false,
    onlyGroups: false,
    ...(tagNaUrl ? { tag: tagNaUrl } : {}),
  });
  // Lidos depois da hidratação: o servidor não enxerga o localStorage.
  const [orgDosFiltros, setOrgDosFiltros] = useState<string | null>(null);
  useEffect(() => {
    if (!orgId) return;
    const lembrados = lerFiltrosLembrados(armazenamentoDoNavegador(), orgId);
    setAux((atual) => ({
      ...atual,
      channel_session_id: lembrados.channel_session_id,
      onlyUnread: lembrados.onlyUnread ?? false,
      onlyAwaitingReply: lembrados.onlyAwaitingReply ?? false,
    }));
    // O contexto acompanha o estado restaurado no PRÓXIMO render. Uma ref
    // marcada aqui liberaria o efeito de gravação com os filtros anteriores.
    setOrgDosFiltros(orgId);
  }, [orgId]);
  useEffect(() => {
    if (!orgId || orgDosFiltros !== orgId) return;
    gravarFiltrosLembrados(armazenamentoDoNavegador(), orgId, {
      channel_session_id: aux.channel_session_id,
      onlyUnread: aux.onlyUnread,
      onlyAwaitingReply: aux.onlyAwaitingReply,
    });
  }, [orgId, orgDosFiltros, aux.channel_session_id, aux.onlyUnread, aux.onlyAwaitingReply]);
  const filterValue: InboxFiltersValue = {
    tab,
    ...aux,
    // Uma troca de organização não leva o número anterior nem à consulta.
    ...(orgDosFiltros !== orgId
      ? { channel_session_id: undefined, onlyUnread: false, onlyAwaitingReply: false }
      : {}),
  };
  const setFilterValue = useCallback(
    (next: InboxFiltersValue) => {
      if (next.tab !== tab) {
        const params = new URLSearchParams(searchParams);
        params.set("filter", next.tab);
        router.replace(`${pathname}?${params.toString()}`, { scroll: false });
      }
      const { tab: _t, ...rest } = next;
      setAux(rest);
    },
    [tab, searchParams, router, pathname],
  );

  // Desliga só os AUXILIARES e mantém a aba: a aba é onde a pessoa está, e
  // limpá-la junto a tiraria do lugar sem ela ter pedido.
  const limparFiltrosAuxiliares = useCallback(() => {
    setFilterValue({
      tab,
      search: "",
      onlyUnread: false,
      onlyAwaitingReply: false,
      onlyGroups: false,
    });
  }, [tab, setFilterValue]);

  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? idNaUrl);
  const ultimoIdNaUrl = useRef(idNaUrl);
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  /** A ficha do contato como painel deslizante — só existe abaixo do `xl`. */
  const [fichaAberta, setFichaAberta] = useState(false);
  /**
   * O PAINEL DO CONTATO RECOLHIDO (issue #3004).
   *
   * Antes só o menu da esquerda tinha como recolher; o painel do contato ficava
   * aberto sempre, e quem queria a conversa larga não tinha por onde. Aqui o
   * estado é da TELA e não do painel porque quem precisa dele é a GRADE — é ela
   * que redistribui a largura, e o painel é só quem desenha o controle.
   *
   * Nasce do cookie lido no servidor (`painelRecolhidoInicial`); o clique grava
   * pelo server action `togglePainelDoContato`, o mesmo caminho do recolher da
   * esquerda (`toggleSidebar`). O estado local dá o retorno IMEDIATO do clique —
   * sem ele o painel só reagiria depois da volta ao servidor.
   */
  const [painelRecolhido, setPainelRecolhido] = useState(painelRecolhidoInicial);
  const alternarPainelDoContato = useCallback(() => {
    const proximo = !painelRecolhido;
    setPainelRecolhido(proximo);
    // O action recebe o estado ATUAL, como o `toggleSidebar` do menu da esquerda.
    startTransition(() => {
      void togglePainelDoContato(painelRecolhido);
    });
  }, [painelRecolhido]);
  /**
   * A busca dentro da conversa (#1793) pertence à CONVERSA em que foi aberta.
   * Guardar o id junto fecha a busca em qualquer troca — clique, atalho j/k,
   * voltar do navegador — sem que cada caminho precise lembrar de limpá-la.
   */
  const [busca, setBusca] = useState<{ conversaId: string; termo: string } | null>(null);
  const buscaAberta = busca !== null && busca.conversaId === selectedId;
  const botaoBuscaRef = useRef<HTMLButtonElement | null>(null);
  const noCelular = useLayoutDaConversa();
  const nomeDaConversaRef = useRef<HTMLButtonElement | null>(null);
  const campoDaBuscaRef = useRef<HTMLInputElement | null>(null);
  const fecharBusca = useCallback(() => {
    setBusca(null);
    botaoBuscaRef.current?.focus();
  }, []);
  /**
   * A mensagem escolhida para responder "em cima".
   *
   * Mora aqui, e não no composer, porque quem ESCOLHE é a lista de mensagens e
   * quem MOSTRA é o composer — são irmãos, e o estado comum é do pai.
   */
  const [respondendo, setRespondendo] = useState<ConversationMensagem | null>(null);
  /**
   * A mensagem escolhida para ENCAMINHAR (#2835). Irmã do `respondendo`: mora
   * aqui porque quem escolhe é o fio e quem mostra o destino é o diálogo — o
   * estado comum é do pai. `null` = diálogo fechado.
   */
  const [encaminhando, setEncaminhando] = useState<ConversationMensagem | null>(null);
  /**
   * O rascunho sugerido (#1611) vale para a conversa da URL e só enquanto ela
   * está aberta: sair dela — clique, atalho ou voltar do navegador — o descarta
   * de vez. Sem isto o texto escrito para um cliente ficava no campo do próximo,
   * já sem a faixa de origem. Ajuste de estado durante o render, o padrão do
   * React para "estado que depende de outro estado".
   */
  const [rascunhoVivo, setRascunhoVivo] = useState(rascunho);
  if (rascunhoVivo && selectedId !== rascunhoVivo.conversationId) setRascunhoVivo(null);

  /**
   * O RASCUNHO É DA CONVERSA, EM TODA TROCA (#5588), como no WhatsApp: o que foi
   * digitado fica guardado onde foi digitado, e o campo da próxima abre com o
   * rascunho dela (ou vazio). Sem isto o MESMO editor seguia montado e o texto
   * escrito para um contato ficava pronto para sair para o seguinte.
   * `dono` evita guardar duas vezes a mesma troca (clique e histórico do navegador).
   */
  const rascunhosPorConversa = useRef(new Map<string, RascunhoDoComposer>());
  const donoDoRascunho = useRef<string | null>(selectedId);
  const [restaurado, setRestaurado] = useState<{ id: string; rascunho: RascunhoDoComposer } | null>(null);
  const trocarRascunho = useCallback((proxima: string | null) => {
    const atual = donoDoRascunho.current;
    if (proxima === atual) return;
    const rascunho = composerRef.current?.guardarRascunho?.();
    if (atual && temRascunho(rascunho)) rascunhosPorConversa.current.set(atual, rascunho);
    donoDoRascunho.current = proxima;
    const guardado = proxima ? rascunhosPorConversa.current.get(proxima) : undefined;
    // O editor passa a ser dono do rascunho restaurado.
    if (proxima) rascunhosPorConversa.current.delete(proxima);
    setRestaurado(proxima && guardado ? { id: proxima, rascunho: guardado } : null);
  }, []);
  useEffect(() => {
    if (ultimoIdNaUrl.current === idNaUrl) return;
    // Um RESTORE atrasado do Next (o do `pushState`) não reabre a conversa que
    // o voltar já fechou: a URL de agora é quem decide (ouvinte de `popstate` abaixo).
    if (idNaUrl !== new URLSearchParams(window.location.search).get("id")) return;
    ultimoIdNaUrl.current = idNaUrl;
    trocarRascunho(idNaUrl);
    // O histórico do navegador também troca a conversa, sem carregar a página inteira.
    setSelectedId(idNaUrl);
    setRespondendo(null);
    setEncaminhando(null);
  }, [idNaUrl, trocarRascunho]);
  /**
   * O VOLTAR DO SISTEMA LÊ A URL, NÃO SÓ O `useSearchParams`. O `pushState` de
   * `navegarNoInbox` chega ao Next por um RESTORE assíncrono; quando outra
   * navegação do roteador o atropela, o `idNaUrl` nunca vira o id e o efeito
   * acima não tem troca nenhuma para ver no `popstate` — a URL volta para a
   * lista e a conversa fica aberta (A-5 do e2e `atender-pelo-celular`, CI de
   * 14/12/2026). Aqui a fonte é `window.location`, comparada com a conversa
   * aberta. Quando o Next acompanhou, este ouvinte chega primeiro e o efeito
   * acima encontra `ultimoIdNaUrl` já igual e não troca duas vezes.
   * Só age no próprio inbox: o voltar que SAI dele não fecha a conversa antes
   * de a página trocar, nem lê o `?id=` de outra tela. A conversa aberta de
   * agora é `donoDoRascunho`, que `trocarRascunho` atualiza na hora.
   */
  useEffect(() => {
    const aoVoltar = () => {
      if (window.location.pathname !== pathname) return;
      const id = new URLSearchParams(window.location.search).get("id");
      if (donoDoRascunho.current === id) return;
      ultimoIdNaUrl.current = id;
      trocarRascunho(id);
      setSelectedId(id);
      setRespondendo(null);
      setEncaminhando(null);
    };
    window.addEventListener("popstate", aoVoltar);
    return () => window.removeEventListener("popstate", aoVoltar);
  }, [trocarRascunho, pathname]);

  /**
   * A ORG tem automático de pé? Sobe para cá porque agora é a ABA que precisa —
   * `ConversationList` e `ConversationHeader` continuam lendo o mesmo hook, e o
   * react-query dedupa: segue sendo uma requisição só.
   *
   * `undefined` enquanto carrega, e `comandosDaFila` trata isso como "assume que
   * há" — a mesma convenção da regra. Numa org SEM automático a Fila nasce menor
   * e completa quando a resposta chega; a janela é de ~200ms e o rótulo nunca
   * discorda do filtro, porque os dois usam a mesma convenção.
   */
  const { data: automaticoDaOrg, isLoading: automaticoCarregando } = useAutomaticoAtivo();
  const composerRef = useRef<ComposerHandle | null>(null);

  const filters: ConversationsFilters = useMemo(
    () => ({
      ...tabToFilter(filterValue.tab, automaticoDaOrg),
      // O atendente escolhido pelo gerente. A aba Minhas já traz `assigned_to=me`,
      // e esse valor da aba vence (o seletor nem aparece ali).
      assigned_to: tabToFilter(filterValue.tab, automaticoDaOrg).assigned_to ?? filterValue.assigned_to,
      // A tela NÃO pede o que a rota recusa: o hook trata falha com
      // `showApiError`, então digitar a primeira letra de qualquer busca faria
      // piscar um erro na cara de quem digita. A regra é a MESMA que o schema
      // usa (`lib/inbox/termo-de-busca.ts`) — nunca repetida aqui.
      search: buscaValeConsulta(filterValue.search)
        ? filterValue.search
        : undefined,
      // Com busca, a lista é o bloco "Nas mensagens": quem casou pelo nome ou
      // telefone vem à parte, em cima (`useContatosDaBusca`).
      busca_em: buscaValeConsulta(filterValue.search) ? "mensagem" : undefined,
      channel_session_id: filterValue.channel_session_id,
      tag: filterValue.tag,
      tagMode: filterValue.tagMode,
      unread: filterValue.onlyUnread || undefined,
      awaiting_reply: filterValue.onlyAwaitingReply || undefined,
      is_group: filterValue.onlyGroups || undefined,
    }),
    [
      filterValue.tab,
      automaticoDaOrg,
      filterValue.assigned_to,
      filterValue.search,
      filterValue.channel_session_id,
      filterValue.tag,
      filterValue.tagMode,
      filterValue.onlyUnread,
      filterValue.onlyAwaitingReply,
      filterValue.onlyGroups,
    ],
  );


  /**
   * A FILA ESPERA O FATO DA ORG — E CONSULTA UMA VEZ SÓ (#2365).
   *
   * Só a aba Fila depende do fato org-wide: `comandosDaFila` devolve
   * `aguardando,automatico` numa org SEM automático (sem robô, essas conversas
   * também esperam gente) e `aguardando` numa org com. Enquanto o fato não
   * chegou, `undefined` vale "assume que há" — e era essa suposição que saía
   * como PRIMEIRA busca da lista: com o automático desligado, a resposta trocava
   * a chave e o react-query abria uma segunda query, DESCARTANDO a primeira
   * (trace do #2360: `comando=aguardando` 1091ms + `comando=aguardando,automatico`
   * 896ms, duas voltas de rede pela mesma lista).
   *
   * Segurar a Fila até o fato chegar é o preço de UMA requisição: a pergunta já
   * é feita pela tela de qualquer jeito (o `ConversationList` e o cabeçalho leem
   * o mesmo hook, deduplicado), e o esqueleto cobre a espera — nunca a caixa
   * vazia, porque `isPending` também é verdadeiro com a consulta segurada (ver
   * `ConversationList`). Nas outras abas o filtro não depende do fato e a lista
   * continua consultando na hora.
   *
   * Falha ou permissão ausente não travam a tela: aí `isLoading` é falso, a
   * consulta sai com a convenção de sempre e nada fica esperando para sempre.
   */
  const filaEsperaOFatoDaOrg = filterValue.tab === "unassigned" && automaticoCarregando;

  // We need the selected conversation object for header / composer / side panel.
  // Source it from the same query the list uses to avoid an extra request.
  const listQ = useConversationsRealtime(filters, orgId, !filaEsperaOFatoDaOrg);
  const contatosQ = useContatosDaBusca(filters, !!orgId && !filaEsperaOFatoDaOrg);
  const contatosDaBusca = filters.search ? contatosQ : undefined;
  /** Tudo o que está carregado: na busca, os contatos primeiro, sem repetir conversa. */
  const conversasDaLista = useMemo(() => {
    const daLista = listQ.data?.pages.flatMap((p) => p.data) ?? [];
    const dosContatos = contatosDaBusca?.data?.pages.flatMap((p) => p.data) ?? [];
    if (dosContatos.length === 0) return daLista;
    const vistas = new Set(dosContatos.map((c) => c.id));
    return [...dosContatos, ...daLista.filter((c) => !vistas.has(c.id))];
  }, [listQ.data, contatosDaBusca?.data]);
  const inList = useMemo(
    () => conversasDaLista.find((c) => c.id === selectedId) ?? null,
    [conversasDaLista, selectedId],
  );

  // Deep-link para conversa fora do filtro atual (ou fora do escopo do agent):
  // busca única RLS-scoped. 404/vazio ⇒ inacessível ⇒ estado vazio claro (GAP D),
  // nunca stack trace. A RLS (G4-01) é quem garante o não-vazamento.
  //
  // ⚠️ ELA NÃO ESPERA A LISTA — e a espera custava DUAS voltas de rede inteiras.
  //
  // A condição tinha um terceiro termo, `&& !listQ.isLoading`, para poupar uma
  // requisição quando a conversa fosse aparecer na lista de qualquer jeito. O
  // preço real, medido no trace do CI (run 34226618108, deep-link para uma
  // conversa FECHADA — que nenhuma aba da Fila devolve, então a busca única é a
  // única fonte do objeto):
  //
  //   46.725  GET conversations?comando=aguardando               1091ms
  //   48.275  GET conversations?comando=aguardando,automatico     896ms
  //   49.183  GET conversations/<id>                              565ms
  //   49.775  GET contacts/<id>/crm-summary                    (>1034ms)
  //
  // São QUATRO idas em série depois do documento. A lista é pedida duas vezes
  // porque a `queryKey` muda quando `useAutomaticoAtivo` responde (ver
  // `comandosDaFila`), e `isLoading` volta a ser verdadeiro na chave nova — ou
  // seja, o gate segurava a busca única até a SEGUNDA lista assentar, e só
  // então o painel do contato podia começar a carregar. O painel do contato
  // aparecia ~4,7s depois da navegação, e é assim que `encerramento-atendimento`
  // ficou intermitente: a Memória do contato chegava ~0,1–0,6s DEPOIS dos 5s da
  // asserção (o screenshot de falha, tirado logo em seguida, já a mostra).
  //
  // Sem o gate, a busca única sai na primeira leva, em paralelo com a lista, e o
  // objeto existe uma volta depois do documento em vez de três. O custo é UMA
  // requisição extra por deep-link cuja conversa acabe aparecendo na lista —
  // clicar numa conversa da lista já carregada continua sem pedir nada, porque
  // aí `inList` já a tem no primeiro render.
  const needsFetch = !!selectedId && !inList;
  const single = useConversation(selectedId, needsFetch);
  const conversaLida: ConversationWithContact | null = inList ?? single.data ?? null;
  // A conversa aberta que SAI da lista (assumir na Fila, por exemplo) some do
  // `inList` antes de a busca única responder. Sem segurar a última leitura, a
  // tela inteira desmontava nesse intervalo e o painel do contato voltava da aba
  // Negócio para Resumo. Só vale enquanto a busca está em andamento e para a
  // MESMA conversa: resposta de "não encontrada" continua esvaziando a tela.
  const [ultimaLida, setUltimaLida] = useState<ConversationWithContact | null>(null);
  if (conversaLida && conversaLida !== ultimaLida) setUltimaLida(conversaLida);
  const selectedConversation: ConversationWithContact | null =
    conversaLida ?? (needsFetch && single.isPending && ultimaLida?.id === selectedId ? ultimaLida : null);
  useAtalhoDeBuscaNaConversa(Boolean(selectedConversation) && !supportReadonly, () => {
    if (!selectedConversation) return;
    if (buscaAberta) {
      campoDaBuscaRef.current?.focus();
      campoDaBuscaRef.current?.select();
      return;
    }
    setBusca({ conversaId: selectedConversation.id, termo: "" });
  });
  const participantes = useParticipantesDaConversa(selectedConversation?.id ?? "");
  const participaDoAtendimento = participantes.data?.some((p) => p.user_id === user.id) === true;
  const selectionNotFound =
    needsFetch && !single.isPending && !single.data && isNotFound(single.error);

  // Push de OUTRA empresa: antes de acusar "fora do seu acesso", a tela
  // pergunta ao servidor se a conversa é de uma organização da qual a pessoa é
  // membro — sendo, a empresa ativa troca e a página recarrega no mesmo link.
  const trocandoDeOrganizacao = useTrocaDeOrganizacaoDaConversa(selectionNotFound ? selectedId : null);

  const colunas = colunasDoCelular(Boolean(selectedId));
  // O teclado do celular, medido só com conversa aberta (ver `colunasDoCelular`).
  const conversaRef = useRef<HTMLDivElement | null>(null);
  const tecladoAberto = useAlturaVisivel(conversaRef, Boolean(selectedId));
  const listaRef = useRef<HTMLDivElement | null>(null);
  // Depois de pintar: só então a lista já está `invisible` (ver `soltarFocoEscondido`).
  useEffect(() => {
    if (selectedId) soltarFocoEscondido(listaRef.current);
  }, [selectedId]);

  const claim = useClaimConversation();
  const close = useCloseConversation();
  // Encaminhar (#2835): o gesto que abre a escolha do destino. A execução vira
  // um POST que reusa o caminho de envio do Inbox (ver o hook).
  const encaminhar = useEncaminharMensagem();

  // LOTE (#2484, F1): a seleção múltipla e a barra de ações da Inbox. A
  // permissão de ESCRITA continua sendo a do `usePermission` — quem tem
  // `inbox.reply` pode marcar e agir em lote; para o `viewer` a seleção nem
  // aparece. (A rota ainda valida por conta própria: este portão é de tela,
  // a fonte da regra é a API.)
  const podeAgirEmLote = usePermission("inbox.reply");
  // O mesmo critério da rota `usable-for-rag` (#3006), como no CRMSidePanel.
  const podeMarcarExemplo =
    (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent");
  const selecao = useSelecaoEmLote();
  const lote = useBulkConversations();

  // A etiqueta do lote é do CONTATO. A seleção atravessa abas e filtros, e a
  // conversa marcada pode já não estar na lista: cada contato visto fica guardado.
  const contatosVistos = useRef(new Map<string, ContatoDoLote>());
  useEffect(() => {
    for (const c of conversasDaLista) {
      if (!c.contact_id) continue;
      contatosVistos.current.set(c.id, {
        id: c.contact_id,
        tags: c.contacts?.tags ?? [],
        fora: Boolean(c.contacts?.is_anonymized || c.contacts?.is_blocked),
      });
    }
  }, [conversasDaLista]);
  const contatosDaSelecao = (): ContatoDoLote[] => {
    const porContato = new Map<string, ContatoDoLote>();
    for (const id of selecao.selecionados) {
      const contato = contatosVistos.current.get(id);
      if (contato) porContato.set(contato.id, contato);
    }
    return [...porContato.values()];
  };

  const rodarLote = useCallback(
    (action: AcaoEmLote, toUserId?: string, reason?: string) => {
      const ids = Array.from(selecao.selecionados);
      if (ids.length === 0) return;
      lote.mutate(
        { ids, action, to_user_id: toUserId, reason },
        {
          // A seleção é limpa depois do lote, aconteça o que acontecer:
          // manter marcadas as conversas recusadas (de outra organização,
          // inexistentes) deixaria a barra no lugar mensageando um lote que
          // não existe mais.
          onSuccess: () => selecao.limpar(),
        },
      );
    },
    [lote, selecao],
  );

  // A leitura da conversa aberta é do upstream e fica: sem ela o contador de
  // não-lidas nunca zera para quem abre a conversa.
  useMarkAsRead(
    selectedConversation?.id ?? null,
    selectedConversation?.unread_count_for_assignee ?? 0,
  );

  // Aceita `null`: é o VOLTAR do celular, que limpa a seleção e devolve a lista.
  // É um SUPERCONJUNTO do `handleSelect` do upstream — o tipo dele não aceita
  // `null`, e sem isso o botão de voltar não teria o que chamar.
  //
  const handleSelect = useCallback((id: string | null) => {
    if (id === selectedId) return;
    // Sem isto, escolher "responder" numa conversa e trocar para outra levaria
    // a citação junto — e a resposta sairia citando mensagem de outro cliente.
    setRespondendo(null);
    // O mesmo vale para o encaminhamento: o destino não pode sobreviver à
    // troca de conversa.
    setEncaminhando(null);
    // ─── ABRIR JÁ NO TRECHO ENCONTRADO (#1355) ────────────────────────────
    //
    // Quando a linha veio de um casamento no TEXTO de uma mensagem, o fio abre
    // com a busca do #1793 no mesmo termo: ela destaca as ocorrências e rola até
    // a primeira. É o mais perto de "abrir na mensagem" que o fio suporta sem
    // paginar em torno de uma mensagem — ele só conhece as páginas carregadas —,
    // e o termo continua valendo quando as antigas forem carregadas.
    if (id && filters.search) {
      const daBusca = conversasDaLista.find((c) => c.id === id)?.busca_em_mensagem;
      if (daBusca) setBusca({ conversaId: id, termo: filters.search });
    }
    // ?id= é o formato já usado pelos atalhos do CRM. A History API mantém a
    // seleção instantânea sem pedir um novo Server Component a cada clique.
    const params = new URLSearchParams(searchParams.toString());
    if (id) params.set("id", id);
    else params.delete("id");
    // O ?rascunho= é da conversa que ficou para trás (ver `rascunhoVivo`).
    params.delete("rascunho");
    const query = params.toString();
    // Voltar pela história deixa a troca para o `popstate` (efeito de `idNaUrl`).
    if (navegarNoInbox(query ? `${pathname}?${query}` : pathname, selectedId, id) === "trocou") {
      trocarRascunho(id);
      setSelectedId(id);
    }
  }, [selectedId, searchParams, pathname, conversasDaLista, filters.search, trocarRascunho]);
  // "Marcar como não lida" na conversa aberta: marca E volta para a lista. Com a
  // conversa em foco, a leitura automática (1,5s) a zeraria de novo; trocar a
  // seleção desarma esse timer (ver `useMarkAsRead`).
  const { mutate: marcarNaoLida } = useMarkAsUnread();
  const marcarAbertaComoNaoLida = useCallback(() => {
    if (!selectedId) return;
    marcarNaoLida(selectedId);
    handleSelect(null);
  }, [selectedId, marcarNaoLida, handleSelect]);
  const handleVisibleChange = useCallback((ids: string[]) => setVisibleIds(ids), []);
  const marcarLeitura = useCallback(
    (id: string, naoLida: boolean) => {
      // A conversa aberta é marcada como lida sozinha (`useMarkAsRead`): sem
      // fechá-la, o "não lida" duraria um segundo e meio.
      if (naoLida && id === selectedId) handleSelect(null);
      lote.mutate({ ids: [id], action: naoLida ? "mark-unread" : "mark-read" });
    },
    [lote, selectedId, handleSelect],
  );
  const handleFocusReply = useCallback(() => composerRef.current?.focus(), []);
  const handleClaim = useCallback(() => {
    if (!selectedConversation) return;
    claim.mutate({
      conversation_id: selectedConversation.id,
      expected_assignee: selectedConversation.assigned_to_user_id,
    });
  }, [claim, selectedConversation]);
  const handleClose = useCallback(() => {
    if (!selectedConversation) return;
    close.mutate({ conversation_id: selectedConversation.id });
  }, [close, selectedConversation]);

  // A janela vence SOZINHA com a aba aberta. Sem este relógio, quem deixa o
  // inbox aberto a tarde inteira seguiria com o composer liberado numa conversa
  // que já venceu — e o bloqueio só apareceria no próximo recarregamento.
  // O primeiro render usa o instante do servidor (`agoraInicial`); depois de
  // hidratar passa ao relógio do navegador. Antes, a hora do cliente entrava no
  // HTML hidratado e o React recuperava a árvore (#418).
  const agoraJanela = useAgoraDaTela(agoraInicial);

  // "Só a conexão própria": a mesma regra do envio, para a caixa não fingir
  // que vai mandar o que o servidor recusa. Barra só a resposta (nota livre).
  const bloqueioPelaConexao = useBloqueioPelaConexao(
    selectedConversation && !selectedConversation.is_group ? selectedConversation : null,
    user?.id ?? null,
  );
  // As travas do campo (janela de 24h, permissão, contato, conexão, assumir) são
  // a MESMA conta da conversa aberta por cima do funil: `travas-do-composer.ts`.
  const podeResponder = usePermission("chat.responder");
  const travas = travasDoComposer(selectedConversation, {
    agora: agoraJanela,
    t,
    usuarioId: user.id,
    suporteSomenteLeitura: supportReadonly,
    podeResponder,
    bloqueioPelaConexao,
    bloquearAteAssumir: activeOrg?.interface_settings?.bloquearAteAssumir === true,
    participaDoAtendimento,
    recebeAtendimento: activeOrg?.recebe_atendimento,
  });

  /* ─── DIVISÓRIAS ARRASTÁVEIS (#2579) ────────────────────────────────────
   *
   * A largura das colunas nasceu fixa no CSS (linha do `grid-cols` abaixo) e
   * era a única reclamação de quem usava o Inbox num monitor grande: conversa
   * gigante, lista e ficha cortadas, sem como ajustar. Aqui o CSS continua
   * sendo o PADRÃO — quem nunca arrastou vê exatamente a mesma grade de antes,
   * pintada pelo servidor, sem esperar JavaScript — e a largura ajustada entra
   * por cima como `gridTemplateColumns` inline, só depois da montagem.
   *
   * A regra (limites 240–520 / 260–560, piso de conversa de 420, memória por
   * faixa, teclado) mora em `lib/inbox/larguras-do-inbox.ts`, não aqui: este
   * arquivo posiciona a alça e chama a função; aquilo é o que o teste prende.
   *
   * `faixa` é `null` até o efeito rodar (e sempre, no servidor e abaixo do
   * `md`) — é o que garante primeiro render idêntico ao do servidor: sem
   * divisória nenhuma e sem estilo nenhum na grade. No celular nada muda.
   */
  const gradeRef = useRef<HTMLDivElement | null>(null);
  const [faixa, setFaixa] = useState<Faixa | null>(null);
  const [larguras, setLarguras] = useState<LargurasDoInbox | null>(null);
  // Espelho do estado para o fim do arraste (pointerup) persistir o valor mais
  // recente sem depender de um render que ainda não aconteceu.
  const largurasRef = useRef<LargurasDoInbox | null>(null);

  const aplicarLarguras = useCallback((proximas: LargurasDoInbox | null) => {
    largurasRef.current = proximas;
    setLarguras(proximas);
  }, []);

  /**
   * A FICHA OCUPA ESPAÇO AGORA? (issue #3046)
   *
   * A GRADE já distingue os dois estados — recolhida, a terceira trilha vira o
   * TRILHO de 44px (`LARGURA_DO_TRILHO_DO_PAINEL`), não a largura da ficha. A
   * regra de larguras, porém, não sabia disso: `resolverLarguras` recebia
   * `temFicha: faixa.temFicha` e continuava apertando o teto da lista como se a
   * ficha estivesse ABERTA. Com o painel recolhido a conversa ganhava largura,
   * mas o arrasto da lista não aproveitava NADA do espaço liberado.
   *
   * Aqui a ficha só "ocupa" quando existe coluna de ficha E ela não está
   * recolhida. É a escolha (a) do caminho medido: o divisor passa a consultar o
   * estado REAL do painel. Com o painel ABERTO o valor é exatamente o de hoje
   * (`faixa.temFicha`), então nada muda; recolhido, o teto da lista sobe — e
   * quem continua limitando é o piso da conversa (`CONVERSA_MINIMA`), nunca a
   * invasão da conversa.
   *
   * Medição que sustenta não contabilizar o trilho: na faixa `xl`/`2xl` (onde a
   * ficha existe) o container tem no mínimo ~992px (1280 da viewport menos a
   * navegação e o padding). Sem ficha o teto da lista vira
   * `min(520, container - 420)` = 520, e a conversa real fica
   * `992 - 520 - 44 (trilho) = 428px`, acima do piso de 420. Ou seja, nos dois
   * extremos possíveis da faixa o trilho NÃO chega a apertar a conversa abaixo
   * do piso — o teto próprio da lista (520) morde antes.
   */
  const fichaOcupaEspaco = faixa?.temFicha === true && !painelRecolhido;

  useEffect(() => {
    const medir = () => setFaixa(faixaDaLargura(window.innerWidth));
    medir();
    window.addEventListener("resize", medir);
    return () => window.removeEventListener("resize", medir);
  }, []);

  // Trocar de faixa (ou montar) retoma a largura SALVA DAQUELA faixa e já a
  // resolve contra a largura real da grade: a mesma chave `xl` cobre 1280–1535
  // e o piso da conversa tem de caber nos dois extremos. Sem nada salvo,
  // `null` = padrão do CSS, e a grade nem fica sabendo disto.
  //
  // `fichaOcupaEspaco` entra nas deps porque recolher/abrir o painel (#3046)
  // muda o teto da lista: a largura salva pode ter sido esticada com o painel
  // RECOLHIDO e, ao reabrir, o teto volta a valer — quem limita é o
  // `resolverLarguras`, nunca a chave de storage. Sem re-resolver aqui, o valor
  // grande salvo seria aplicado cru ao reabrir e roubaria a conversa.
  useEffect(() => {
    if (!faixa) {
      aplicarLarguras(null);
      return;
    }
    const grade = gradeRef.current;
    const largura = grade ? grade.getBoundingClientRect().width : 0;
    const salvas = lerLarguras(armazenamentoDoNavegador(), faixa.id);
    aplicarLarguras(
      salvas
        ? resolverLarguras({ ...salvas, larguraContainer: largura, temFicha: fichaOcupaEspaco })
        : null,
    );
  }, [faixa, fichaOcupaEspaco, aplicarLarguras]);

  /** O que vale AGORA na tela: o ajuste salvo, ou o padrão da faixa. */
  const efetivas: LargurasDoInbox | null = larguras ??
    (faixa
      ? rd("grade") && faixa.id === "xl"
        ? { ...largurasPadrao(faixa), lista: 300 } // o padrão do v49, igual ao CSS acima
        : rd("grade") && faixa.id === "2xl"
          ? { ...largurasPadrao(faixa), lista: 340, ficha: 320 } // v49 na tela larga, igual ao CSS
          : largurasPadrao(faixa)
      : null);

  const estiloDaGrade: CSSProperties | undefined =
    faixa && larguras
      ? {
          // A regra das trilhas mora em `hierarquia-da-inbox.ts` (#5472) e devolve
          // o MESMO que o fork já montava (as divisórias medem por ela): recolhido,
          // a ficha sai da conta e o trilho do painel entra no lugar; a largura
          // AJUSTADA da ficha volta inteira quando o painel reabre.
          gridTemplateColumns: gradeDoDesktop(larguras, {
            temFicha: faixa.temFicha,
            painelRecolhido,
          }),
        }
      : undefined;

  const larguraDaGrade = (): number => {
    const grade = gradeRef.current;
    return grade ? grade.getBoundingClientRect().width : 0;
  };

  const arrastar = (coluna: "lista" | "ficha", evento: ReactPointerEvent<HTMLSpanElement>) => {
    if (evento.button !== 0 || !faixa || !efetivas) return;
    const grade = gradeRef.current;
    if (!grade) return;
    // A medida é uma SÓ, lida no início do arraste: a grade não muda de
    // tamanho enquanto o ponteiro anda, e remediá-la a cada move faria o
    // alvo tremer contra o próprio valor que o usuário está arrastando.
    const retangulo = grade.getBoundingClientRect();
    evento.preventDefault();
    evento.stopPropagation();
    evento.currentTarget.setPointerCapture?.(evento.pointerId);
    const base = largurasRef.current ?? efetivas;
    // O recolhido do painel entra AQUI também (#3046): é o mesmo teto da lista
    // que a resolução inicial usa, e o arrasto não pode discordar da tela.
    const temFicha = fichaOcupaEspaco;
    const faixaAtual = faixa;

    const aoMover = (movimento: PointerEvent) => {
      const pedido =
        coluna === "lista"
          ? { ...base, lista: movimento.clientX - retangulo.left }
          : { ...base, ficha: retangulo.right - movimento.clientX };
      aplicarLarguras(
        resolverLarguras({ ...pedido, larguraContainer: retangulo.width, temFicha }),
      );
    };
    const aoSoltar = () => {
      window.removeEventListener("pointermove", aoMover);
      window.removeEventListener("pointerup", aoSoltar);
      gravarLarguras(armazenamentoDoNavegador(), faixaAtual.id, largurasRef.current);
    };
    window.addEventListener("pointermove", aoMover);
    window.addEventListener("pointerup", aoSoltar);
  };

  const teclarNaDivisoria = (
    coluna: "lista" | "ficha",
    evento: ReactKeyboardEvent<HTMLSpanElement>,
  ) => {
    if (!faixa || !efetivas) return;
    const proximo = moverPorSeta(coluna, (largurasRef.current ?? efetivas)[coluna], evento.key);
    if (proximo === null) return;
    evento.preventDefault();
    const base = { ...(largurasRef.current ?? efetivas), [coluna]: proximo };
    aplicarLarguras(
      resolverLarguras({ ...base, larguraContainer: larguraDaGrade(), temFicha: fichaOcupaEspaco }),
    );
    gravarLarguras(armazenamentoDoNavegador(), faixa.id, largurasRef.current);
  };

  /** Duplo clique na divisória: apaga a memória da faixa e volta ao CSS. */
  const restaurarPadrao = useCallback(() => {
    if (!faixa) return;
    gravarLarguras(armazenamentoDoNavegador(), faixa.id, null);
    aplicarLarguras(null);
  }, [faixa, aplicarLarguras]);

  // Altura da grade: a conta desconta TUDO que fica acima e abaixo dela.
  //   --faixas-de-cima  as faixas do topo (canal caído etc., `FaixasDeCima`)
  //   3.5rem            TopBar (`h-14`, em components/shell/TopBar.tsx)
  //   2 * --space-6     padding do <main> do AppShell (`p-6`, em cima e embaixo)
  //
  // Com `100vh-3.5rem` o padding ficava de fora e a grade media 48px a MAIS que a
  // tela. Quem pagava a diferença era o composer, que fica no rodapé: nascia
  // parcialmente abaixo da borda, atrapalhando justo na hora de escrever.
  //
  // As duas parcelas NÃO estão na mesma unidade, e por isso o padding entra pelo
  // token e não como `3rem`: o `@theme inline` de `app/globals.css` remapeia a
  // escala de spacing para `var(--space-N)` — `--space-6` é `24px` LITERAL —, mas
  // não remapeia o `14`, que o Tailwind 4 calcula pelo multiplicador `--spacing`
  // e segue sendo `3.5rem` de verdade. (Até o Tailwind 4 quem remapeava era o
  // `tailwind.config.ts`; o arquivo não existe mais, o efeito é o mesmo.)
  // Escrever a soma como
  // `6.5rem` só acerta enquanto a raiz for 16px; com acessibilidade de fonte maior
  // ou menor o composer sai da tela de novo. Pelo token, a conta se auto-corrige
  // se a escala de espaçamento mudar.
  //
  // `dvh` em vez de `vh` porque no celular a `vh` ignora a barra do navegador — o
  // mesmo corte, só que pior e mudando conforme se rola a página.

  // TRÊS COLUNAS QUE CABEM — medido, não estimado.
  //
  // O `xl` do Tailwind dispara em 1280px, e era ali que a terceira coluna
  // nascia: no ponto exato em que não havia espaço para ela. Com a barra de
  // navegação (240px) sobram 1040px, e o grid pedia 300 + 707 + 320 = 1327 —
  // o painel de CRM ficava 311px FORA da viewport, alcançável só rolando o
  // `main` de lado, que ninguém faz. Em 1280 o atendente simplesmente não via
  // contexto nenhum do cliente.
  //
  // Os 707px eram o `min-content` do `ConversationHeader` (a barra de ações
  // era `shrink-0`), e `1fr` é `minmax(auto, 1fr)`: não encolhe abaixo disso.
  // Consertado o header, o `1fr` volta a encolher sozinho — `minmax(0,1fr)`
  // foi medido aqui e não mudou um pixel, então não entrou.
  //
  // Duas faixas em vez de uma: compacta onde aperta, generosa onde há espaço.
  // Em 1280 isso dá 424px de conversa em vez de 372 — 54px de folga sobre o
  // piso do composer (370px), em vez dos 2px que a versão de uma faixa só
  // deixava. Margem de 2px não é margem, é sorte.
  return (
    <OpenConversationProvider conversationId={selectedId}>
    <div
      ref={gradeRef}
      data-rd-chat={rd("grade")}
      className={cn(
        "grid relative h-[calc(100dvh-var(--faixas-de-cima,0px)-3.5rem-var(--space-6)-max(var(--space-6),var(--rodape-ocupado,0px)))] w-full grid-cols-1 md:grid-cols-[300px_1fr]",
        // Recolhido (issue #3004), a terceira trilha vira o trilho estreito do
        // botão de expandir e a conversa fica com o que era da ficha. Duas
        // listas em vez de uma classe com valor em variável: o Tailwind precisa
        // do literal para gerar o CSS.
        painelRecolhido
          ? "xl:grid-cols-[272px_1fr_2.75rem] 2xl:grid-cols-[300px_1fr_2.75rem]"
          : "xl:grid-cols-[272px_1fr_296px] 2xl:grid-cols-[300px_1fr_320px]",
        // Protótipo v49: lista de 340px e ficha de 320px (desenhado na tela
        // larga, `2xl`); no `xl` a lista fica em 300px para a conversa não
        // espremer. Só com a chave ligada; o arraste salvo continua mandando
        // (vai no `style`).
        rd("grade") &&
          (painelRecolhido
            ? "xl:grid-cols-[300px_1fr_2.75rem] 2xl:grid-cols-[340px_1fr_2.75rem]"
            : "xl:grid-cols-[300px_1fr_296px] 2xl:grid-cols-[340px_1fr_320px]"),
      )}
      style={estiloDaGrade}
      /*
       * O ESTADO DO TEMPO REAL, LEGÍVEL DE FORA — mesmo par que o dossiê do lead
       * já publica (`LeadDossier`), e pela mesma razão: quando a entrega morre,
       * nenhuma tela avisa. Foi o único achado que atravessou o dia intacto
       * quando o realtime quebrou pela primeira vez, e voltou a morder agora.
       *
       * `divergencias` é o que a rede de segurança contou: refetch trouxe estado
       * novo que o canal NÃO tinha entregue. Zero com o canal vivo; subindo é a
       * assinatura de canal que assina e não entrega — o defeito que não grita.
       *
       * ⚠️ `data-realtime-status` vem do STATUS do canal, não de um objeto que
       * existe sempre. A primeira versão desta linha derivava o valor de
       * `listQ.seguranca`, que nunca é nulo — ela diria `ativo` inclusive com o
       * canal morto. Controle decorativo é pior que controle nenhum: mente com
       * cara de instrumento.
       *
       * Atributo de dado e não texto na tela de propósito: quem lê isto é o
       * teste e quem depura, não o atendente. Pôr um aviso permanente na cara de
       * quem atende seria ruído; esconder o sinal do todo é o que custou o dia.
       */
      data-realtime-status={listQ.realtimeStatus}
      data-refetch-divergencias={listQ.seguranca?.divergencias ?? 0}
    >
      {/*
        NO CELULAR, UMA COISA POR VEZ.

        Antes as duas colunas caíam empilhadas em `grid-cols-1`: a lista inteira
        primeiro e a conversa DEPOIS dela. Para responder era preciso rolar a
        lista toda até o fim, e o composer ficava fora da tela — que é o
        "incômodo" relatado por quem atende do telefone.

        Sem media query em JavaScript de propósito: `useMediaQuery` decide DEPOIS
        da hidratação, então a primeira pintura mostra o layout errado e pisca. A
        classe condicional é resolvida pelo CSS, na primeira pintura, e some no
        `md` — onde as duas colunas cabem juntas e a regra não se aplica.
      */}
      <ColunaDaInbox
        ref={listaRef}
        coluna="lista"
        semTom={Boolean(rd("lista"))}
        data-rd-chat={rd("lista")}
        className={cn(
          /* A reserva do botão flutuante "Nova conversa" (#5465) mora DENTRO
             da rolagem (ConversationList), no fim do conteúdo. Aqui ela virava
             uma faixa fixa em branco acima da barra de baixo (#5583). */
          "h-full min-h-0 flex-col border-r border-border md:flex",
          colunas.lista,
        )}
      >
        {rd("lista") ? <CabecalhoDaLista /> : <BotaoIniciarConversa />}
        <InboxFilters value={filterValue} onChange={setFilterValue} />
        {podeAgirEmLote && (
          <BarraDeAcoesEmLote
            quantidade={selecao.quantidade}
            pendente={lote.isPending}
            progresso={lote.progresso}
            onFechar={() => rodarLote("close")}
            onArquivar={() => rodarLote("archive")}
            onMarcarComoLida={() => rodarLote("mark-read")}
            onMarcarComoNaoLida={() => {
              // A conversa aberta dentro da seleção sai da tela primeiro: com ela
              // em foco, a leitura automática (1,5s) desfaria a marcação.
              if (selectedId && selecao.selecionados.has(selectedId)) handleSelect(null);
              rodarLote("mark-unread");
            }}
            onPausarIa={() => rodarLote("pause-ai")}
            onDevolverAoAutomatico={() => rodarLote("reactivate-bot")}
            onTransferir={(toUserId, reason) => rodarLote("transfer", toUserId, reason)}
            onLimpar={selecao.limpar}
            etiquetar={
              <EtiquetarConversasEmLote
                contatosDaSelecao={contatosDaSelecao}
                conversas={selecao.quantidade}
                orgId={orgId}
                pendente={lote.isPending}
                onFeito={selecao.limpar}
              />
            }
          />
        )}
        <div className="min-h-0 flex-1 overflow-hidden">
          <ConversationList
            listQuery={listQ}
            contatosDaBusca={contatosDaBusca}
            filters={filters}
            agora={agoraJanela}
            selectedId={selectedId}
            onSelect={handleSelect}
            onVisibleChange={handleVisibleChange}
            onLimparFiltros={limparFiltrosAuxiliares}
            selecionados={selecao.selecionados}
            onAlternarSelecao={podeAgirEmLote ? selecao.alternar : undefined}
            // Toque longo no cartão (#5589): entra no modo seleção já marcando a
            // conversa tocada. Não desmarca ao repetir o gesto — é porta de ENTRADA.
            onToqueLongoSelecao={
              podeAgirEmLote
                ? (id) => {
                    if (!selecao.selecionados.has(id)) selecao.alternar(id);
                  }
                : undefined
            }
            onSelecionarTodosVisiveis={
              podeAgirEmLote
                ? // O que está na TELA: contato escondido atrás do "Ver todos" não
                  // entra num lote que a pessoa não viu.
                  () => selecao.selecionarTodos(visibleIds)
                : undefined
            }
            podeMarcarExemplo={podeMarcarExemplo}
            onMarcarLeitura={podeAgirEmLote ? marcarLeitura : undefined}
          />
        </div>
      </ColunaDaInbox>

      {/*
        AS DUAS COLUNAS DECIDEM PELO MESMO DADO — `selectedId`, não o objeto.

        A da lista some quando há `selectedId`; se esta aparecesse só quando a
        conversa já está CARREGADA, a janela entre as duas coisas não mostra
        nenhuma das colunas. No celular isso é a tela em branco, e ela tem dois
        casos reais: o instante do deep-link `/inbox/<id>`, enquanto a busca
        única ainda responde; e o estado permanente de conversa fora do acesso,
        cuja mensagem ("Conversa não encontrada") é justamente o que ficava
        escondido — deixando o dono numa tela vazia, sem sequer o botão de
        voltar, porque ele morava dentro do ramo da conversa carregada.
      */}
      <ColunaDaInbox
        ref={conversaRef}
        coluna="conversa"
        semTom={Boolean(rd("conversa"))}
        data-teclado-aberto={tecladoAberto ? "" : undefined}
        data-rd-chat={rd("conversa")}
        className={cn(
          "h-full min-h-0 min-w-0 flex-col md:flex group/conversa",
          colunas.conversa,
        )}
      >
        {/*
          CELULAR, SEM A CONVERSA CARREGADA: o caminho de volta tem de existir
          inclusive quando não há o que mostrar — é aí que ele é a única saída.
          Com a conversa na tela, o voltar e a ficha moram no cabeçalho dela.
        */}
        {selectedId && !selectedConversation && (
          <div data-rd-chat={rd("barra-celular")} className="flex items-center border-b border-border p-1 md:hidden">
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("Conversas")}
              onClick={() => handleSelect(null)}
            >
              <CaretLeft size={20} aria-hidden />
            </Button>
          </div>
        )}
        {selectedConversation && (
          <Sheet open={fichaAberta} onOpenChange={setFichaAberta}>
            <SheetContent
              side="right"
              className="w-[min(22rem,90vw)] overflow-y-auto p-0"
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                nomeDaConversaRef.current?.focus();
              }}
            >
              <SheetTitle className="sr-only">{t("Ficha do contato")}</SheetTitle>
              <CRMSidePanel
                conversation={selectedConversation}
                bloqueio={bloqueio}
                modulosIniciais={modulosDaLateral}
              />
            </SheetContent>
          </Sheet>
        )}
        {selectedConversation ? (
          <>
            {/* `key`: trocar de conversa desmonta a confirmação de Fechar/Arquivar
                aberta — senão o clique de dentro agiria sobre a conversa nova. */}
            <ConversationHeader
              key={selectedConversation.id}
              conversation={selectedConversation}
              agora={agoraJanela}
              onAbrirConversa={handleSelect}
              onMarcarComoNaoLida={podeAgirEmLote ? marcarAbertaComoNaoLida : undefined}
              onBuscar={() =>
                buscaAberta
                  ? fecharBusca()
                  : setBusca({ conversaId: selectedConversation.id, termo: "" })
              }
              buscaAberta={buscaAberta}
              botaoBuscaRef={botaoBuscaRef}
              onVoltar={() => handleSelect(null)}
              onAbrirFicha={() => setFichaAberta(true)}
              nomeRef={nomeDaConversaRef}
            />
            {buscaAberta && (
              <div className="flex items-center gap-2 border-b border-border px-4 py-1.5">
                <MagnifyingGlass size={16} className="shrink-0 text-muted-foreground" aria-hidden />
                <input
                  ref={campoDaBuscaRef}
                  type="search"
                  autoFocus
                  className="min-w-0 flex-1 bg-transparent py-1 text-base outline-hidden placeholder:text-muted-foreground md:text-sm"
                  aria-label={t("Buscar nas mensagens carregadas")}
                  placeholder={noCelular ? t("Buscar na conversa") : t("Buscar nas mensagens carregadas")}
                  value={busca.termo}
                  onChange={(e) => setBusca({ conversaId: busca.conversaId, termo: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key !== "Escape") return;
                    // De volta ao campo de mensagem; com ele travado, o foco
                    // fica na lupa, onde `fecharBusca` o deixou.
                    fecharBusca();
                    composerRef.current?.focus();
                  }}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-11 shrink-0 px-0 lg:w-8"
                  aria-label={t("Fechar busca")}
                  onClick={fecharBusca}
                >
                  <X size={16} aria-hidden />
                </Button>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-hidden">
              <ChatThread
                conversationId={selectedConversation.id}
                agora={agoraJanela}
                searchTerm={buscaAberta ? busca.termo : ""}
                provider={selectedConversation.channel_sessions?.provider ?? null}
                onResponder={setRespondendo}
                onEncaminhar={setEncaminhando}
                // O cartão da passagem escolhe o gesto a partir de quem é o dono
                // da conversa: sem dono convida a assumir, com outro dono diz
                // quem atende. Sem estes dois campos ele cairia no estado mais
                // conservador e ficaria mudo justamente para quem mais precisa.
                dono={{
                  userId: selectedConversation.assigned_to_user_id ?? null,
                  nome: selectedConversation.assigned_to_user_name ?? null,
                }}
                contatoId={selectedConversation.contacts?.id ?? null}
              />
            </div>
            <RetentionNotice conversationId={selectedConversation.id} />
            {!supportReadonly && <AvisoDeRitmo conversa={selectedConversation} />}
            {selectedConversation.contacts?.id && (
              <NumeroForaDoAr
                key={`numero:${selectedConversation.id}`}
                conversationId={selectedConversation.id}
                channelSessionId={selectedConversation.channel_session_id}
                contactId={selectedConversation.contacts.id}
                contactPhone={selectedConversation.contacts.phone_number ?? null}
                onAbrirConversa={handleSelect}
              />
            )}
            {!selectedConversation.is_group && (
              <AvisoDeConexao
                conversa={selectedConversation}
                userId={user?.id ?? null}
                contactId={selectedConversation.contacts?.id ?? null}
                onAbrirConversa={handleSelect}
              />
            )}
            {travas.semPermissao && (
              <p
                data-testid="aviso-sem-permissao-de-responder"
                className="border-t border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground"
              >
                {travas.semPermissao}
              </p>
            )}
            {travas.motivoDaJanela && (
              <JanelaFechadaAviso
                conversationId={selectedConversation.id}
                provider={selectedConversation.channel_sessions?.provider ?? null}
                motivo={travas.motivoDaJanela}
              />
            )}
            <Composer
              // Trocar a chave quando o rascunho sai REMONTA o composer: o texto
              // nasce de `useState(initialDraft)`, e só a prop mudar não o limparia.
              // Sem rascunho a chave é fixa e a troca de conversa segue como antes.
              key={rascunhoVivo ? `rascunho:${rascunhoVivo.conversationId}` : `composer:${selectedConversation.id}`}
              ref={composerRef}
              conversationId={selectedConversation.id}
              blockedReason={travas.blockedReason}
              janelaFechada={travas.janelaFechada}
              disabled={travas.disabled}
              // A CAIXA TRAVADA ATÉ ASSUMIR (#3012) — a opção é da ORGANIZAÇÃO e
              // chega pela mesma preferência que o menu (`interface_settings` em
              // `useAuth`). Desligada (o padrão) ninguém vê diferença: com ela
              // fora, a expressão é `false` em todo estado. Assumir a conversa
              // muda `assigned_to_user_id` e o compositor libera sozinho, porque
              // a decisão é recalculada a cada render sobre a conversa atual.
              aguardandoAssumir={travas.aguardandoAssumir}
              contactName={selectedConversation.contacts?.name ?? null}
              contactDisplayName={selectedConversation.contacts?.display_name}
              respondendo={respondendo}
              onCancelarResposta={() => setRespondendo(null)}
              currentContactId={selectedConversation.contact_id}
              assinaHumanos={assinaHumanos}
              // A barra de recursos lembra o recolhimento POR usuário (#3282);
              // o id vem do `AuthProvider` daqui, não de dentro do compositor.
              usuarioId={user.id}
              // #3732: a recusa do envio pode dizer que a conversa continua em
              // outra conversa do MESMO contato, no número de quem responde —
              // e o botão da faixa abre essa conversa. É a mesma seleção que a
              // faixa do número fora do ar e o cabeçalho já usam.
              onAbrirConversa={handleSelect}
              // O aviso é DA conversa da URL: trocar de conversa dentro da inbox
              // não pode deixar um texto sugerido no campo de outra pessoa.
              rascunho={rascunhoVivo}
              rascunhoGuardado={restaurado?.id === selectedConversation.id ? restaurado.rascunho : null}
              provider={selectedConversation.channel_sessions?.provider ?? null}
              // Mensagem agendada (migration 1017): a janela de 24h medida no
              // horário escolhido, e se o bloqueio de agora é SÓ dela.
              lastInboundAt={selectedConversation.last_inbound_at ?? null}
              janelaSoDe24h={travas.janelaSoDe24h}
              // Painel de mensagens: os modelos são da conta DESTA conversa, e
              // gerente para cima compartilha resposta e cria modelo (a rota barra).
              channelSessionId={selectedConversation.channel_session_id ?? null}
              podeGerenciarMensagens={(user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "manager")}
              initialDraft={
                rascunhoVivo?.leitura.estado === "sugerido" ? rascunhoVivo.leitura.texto : ""
              }
            />
          </>
        ) : selectionNotFound ? (
          <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
            {trocandoDeOrganizacao
              ? t("Verificando o acesso à conversa…")
              : t("Conversa não encontrada ou fora do seu acesso.")}
          </div>
        ) : (
          <div data-rd-chat={rd("vazio")} className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <ChatCircle size={36} weight="thin" className="text-text-subtle" aria-hidden />
            <p className="text-sm font-medium text-text-muted">{t("Selecione uma conversa")}</p>
            <p className="text-xs text-text-muted">{t("Ou navegue com J e K")}</p>
          </div>
        )}
      </ColunaDaInbox>

      <ColunaDaInbox
        coluna="ficha"
        semTom={Boolean(rd("lista"))}
        className="hidden min-w-0 xl:block"
      >
        <CRMSidePanel
          conversation={selectedConversation}
          bloqueio={bloqueio}
          recolhido={painelRecolhido}
          onAlternarRecolhido={alternarPainelDoContato}
          modulosIniciais={modulosDaLateral}
        />
      </ColunaDaInbox>

      {/*
        AS DUAS DIVISÓRIAS (#2579) — só a partir do `md`, quando as colunas
        convivem; abaixo disso `efetivas` é `null` e nenhuma nasce.

        `absolute` de propósito: a alça não é um item da grade (não ocupa
        trilha), ela se apoia em cima da borda entre as duas — por isso a
        grade precisa do `relative`. A da lista anda pela ESQUERDA (o valor é
        a largura da lista); a da ficha pela DIREITA (o valor é a largura da
        ficha), o que evita medir a conversa para saber onde a terceira trilha
        começa.
      */}
      {efetivas && (
        <>
          <span
            role="separator"
            aria-orientation="vertical"
            aria-label={t("Ajustar largura da lista de conversas")}
            title={t("Arraste para ajustar a largura")}
            aria-valuenow={efetivas.lista}
            aria-valuemin={LIMITES_LISTA.min}
            aria-valuemax={LIMITES_LISTA.max}
            data-divisoria="lista"
            tabIndex={0}
            onPointerDown={(evento) => arrastar("lista", evento)}
            onDoubleClick={restaurarPadrao}
            onKeyDown={(evento) => teclarNaDivisoria("lista", evento)}
            className="group absolute inset-y-0 z-10 flex w-2 -translate-x-1/2 cursor-col-resize touch-none select-none items-stretch justify-center focus-visible:outline-hidden"
            style={{ left: `${efetivas.lista}px` }}
          >
            <span
              aria-hidden
              className="w-px bg-border transition-colors group-hover:bg-primary group-focus-visible:bg-primary"
            />
          </span>
          {faixa?.temFicha && !painelRecolhido && (
            <span
              role="separator"
              aria-orientation="vertical"
              aria-label={t("Ajustar largura da ficha do contato")}
              title={t("Arraste para ajustar a largura")}
              aria-valuenow={efetivas.ficha}
              aria-valuemin={LIMITES_FICHA.min}
              aria-valuemax={LIMITES_FICHA.max}
              data-divisoria="ficha"
              tabIndex={0}
              onPointerDown={(evento) => arrastar("ficha", evento)}
              onDoubleClick={restaurarPadrao}
              onKeyDown={(evento) => teclarNaDivisoria("ficha", evento)}
              className="group absolute inset-y-0 z-10 flex w-2 translate-x-1/2 cursor-col-resize touch-none select-none items-stretch justify-center focus-visible:outline-hidden"
              style={{ right: `${efetivas.ficha}px` }}
            >
              <span
                aria-hidden
                className="w-px bg-border transition-colors group-hover:bg-primary group-focus-visible:bg-primary"
              />
            </span>
          )}
        </>
      )}

      <InboxKeyboardShortcuts
        visibleIds={visibleIds}
        selectedId={selectedId}
        onSelect={handleSelect}
        onFocusReply={handleFocusReply}
        onClaim={supportReadonly ? () => {} : handleClaim}
        onClose={supportReadonly ? () => {} : handleClose}
        onToggleHelp={() => setHelpOpen((v) => !v)}
      />
      <ShortcutsHelpDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <EncaminharDialog
        open={encaminhando !== null}
        onOpenChange={(aberto) => {
          if (!aberto) {
            setEncaminhando(null);
            // Diálogo fechado, intenção zerada: reabrir depois — outra mensagem
            // ou até a mesma — tem de poder encaminhar de novo, com chave nova.
            encaminhar.limparIntencao();
          }
        }}
        conversas={conversasDaLista}
        conversationIdAtual={selectedConversation?.id ?? null}
        enviando={encaminhar.isPending}
        onEscolher={(destino) => {
          if (!encaminhando) return;
          encaminhar.mutate(
            { id: encaminhando.id, conversationIdDestino: destino },
            { onSuccess: () => setEncaminhando(null) },
          );
        }}
      />
    </div>
    </OpenConversationProvider>
  );
}
