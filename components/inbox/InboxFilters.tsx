"use client";
import { useT } from "@/hooks/i18n/useT";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { CaretDown, CaretLeft, CaretRight, DotsThree, MagnifyingGlass, X } from "@/lib/ui/icons";
import { Input } from "@/components/ui/input";
import { FiltrosNoCelular } from "@/components/shell/FiltrosNoCelular";
import { useAbaixoDeMd } from "@/hooks/useAbaixoDeMd";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChipDeEtiqueta } from "@/components/tags/ChipDeEtiqueta";
import { PontoDaEtiqueta } from "@/components/tags/PontoDaEtiqueta";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { type ModoDeEtiqueta, marcadoresEscolhidos } from "@/lib/inbox/marcador-da-conversa";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { useConversationTagVocabulary } from "@/hooks/inbox/useConversationTags";
import { useConversationCounts } from "@/hooks/inbox/useConversationCounts";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { roleAtLeast, type Role, type VisibilityMode } from "@/lib/auth/types";
import { SeletorDeAtendente } from "@/components/inbox/SeletorDeAtendente";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";

export type InboxTab = "unassigned" | "mine" | "all" | "closed" | "archived" | "ai";

/**
 * A faixa na ORDEM DO TRABALHO (#2498): primeiro o que o robô conduz, depois o
 * que espera gente, depois o histórico. Antes "Automático" fechava a faixa,
 * depois de dois passados — o valor que o operador mais olha era o último.
 *
 * Só a ordem mudou: mesmos `value`, mesmos rótulos, mesmas permissões
 * (`visibleInboxTabs` filtra sem reordenar) e mesmas contagens (`countFor` lê
 * por chave, e a chave não acompanha a posição). `moveTab` anda pelo MESMO
 * array, então as setas continuam vizinha a vizinha.
 */
const INBOX_TABS: { value: InboxTab; label: string }[] = [
  // "Automático", não "IA": a palavra deste ator já é contrato em quatro arquivos
  // e no dicionário, e `handoff-por-orcamento.test.ts` usa literalmente "Voltar
  // para a IA" como a sabotagem que deve reprovar. O rótulo não mudou quando o
  // significado mudou (deixou de filtrar `ai_handling` e passou a perguntar a
  // régua do motor) — e a posição sim: ela era a última fora do padrão.
  { value: "ai", label: "Automático" },
  { value: "unassigned", label: "Fila" },
  { value: "mine", label: "Minhas" },
  { value: "all", label: "Todas" },
  { value: "closed", label: "Fechadas" },
  // "Arquivadas" fica ao lado de "Fechadas" porque as duas são passado — e
  // separada dela porque são passados diferentes (#923): fechada é atendimento
  // encerrado, arquivada é o que saiu da fila de trabalho sem ser destruído.
  { value: "archived", label: "Arquivadas" },
];

/**
 * Visões visíveis por papel + escopo (G4-02, acceptance 1). 'Todas' fica oculta
 * para `agent` quando visibility_mode ≠ 'all'; viewer/manager/admin sempre veem.
 * É apenas cosmético — a RLS (G4-01) é quem garante o escopo mesmo via ?filter=all.
 */

/**
 * "Grupos" e "Aguardando resposta" se excluem: o segundo deixa grupo de fora,
 * então os dois juntos dariam sempre lista vazia (achado da auditoria do
 * filtro). Ligar um desliga o outro; "Não lidos" combina com qualquer um.
 */
export function alternarStatus<
  T extends { onlyUnread?: boolean; onlyAwaitingReply?: boolean; onlyGroups?: boolean },
>(value: T, campo: "onlyUnread" | "onlyAwaitingReply" | "onlyGroups"): T {
  const ligar = !value[campo];
  const proximo = { ...value, [campo]: ligar };
  if (ligar && campo === "onlyGroups") proximo.onlyAwaitingReply = false;
  if (ligar && campo === "onlyAwaitingReply") proximo.onlyGroups = false;
  return proximo;
}

export function visibleInboxTabs(role: Role, mode: VisibilityMode | undefined): InboxTab[] {
  const hideAll = role === "agent" && mode !== "all";
  return INBOX_TABS.filter((t) => !(t.value === "all" && hideAll)).map((t) => t.value);
}

export interface InboxFiltersValue {
  tab: InboxTab;
  search: string;
  onlyUnread: boolean;
  channel_session_id?: string;
  /**
   * A etiqueta escolhida, ou VÁRIAS (#1274).
   *
   * `string` continua aceito e continua significando a MESMA coisa: é o que o
   * `InboxLayout`, o deep-link e qualquer chamada antiga produzem. Uma etiqueta
   * só nunca tem dois sentidos, porque o caminho singular da régua
   * (`aplicarMarcador`) é o mesmo de antes — byte a byte.
   */
  tag?: string | readonly string[];
  /** E ou OU entre as etiquetas escolhidas (#1274). `e` é o padrão. */
  tagMode?: ModoDeEtiqueta;
  /** A aba "Grupos" (Task 10): manda `is_group=true` na listagem. */
  onlyGroups?: boolean;
  /**
   * "Aguardando resposta": a última mensagem é do cliente (migration 1027).
   * Manda `awaiting_reply=true`. Opcional pelo mesmo motivo de `onlyGroups`:
   * quem monta este objeto sem ele continua valendo "desligado".
   */
  onlyAwaitingReply?: boolean;
  /**
   * Só as conversas deste atendente (id do usuário). Filtro de GERENTE para cima;
   * ausente = todas. A aba Minhas já é "as minhas", então ali ele não vale.
   */
  assigned_to?: string;
}

/**
 * O QUE FICA NA LINHA DO CELULAR E O QUE VAI PARA O MENU DE SITUAÇÃO (#5465).
 *
 * A faixa de seis abas existe para o computador, onde a coluna tem 240–520px e
 * o `flex-wrap` do #2745 resolve. No celular ela gastava DUAS linhas antes da
 * primeira conversa, com contadores soltos ao lado do rótulo. A decisão do
 * oficial: quatro abas de TRABALHO na linha — todas visíveis em 360px, sem
 * rolagem horizontal — e as de histórico num menu ao lado, com contador.
 *
 * A função PRESERVA a ordem que recebe, e a linha nunca nasce vazia: sem duas
 * abas de trabalho visíveis, ela mostra as primeiras que sobraram.
 */
const ABAS_DE_TRABALHO: InboxTab[] = ["ai", "unassigned", "mine", "all"];

export function abasDoCelular(tabs: InboxTab[]): { linha: InboxTab[]; gaveta: InboxTab[] } {
  const linha = tabs.filter((tab) => ABAS_DE_TRABALHO.includes(tab));
  const gaveta = tabs.filter((tab) => !ABAS_DE_TRABALHO.includes(tab));
  if (linha.length >= 2) return { linha, gaveta };
  return { linha: tabs.slice(0, Math.min(4, tabs.length)), gaveta: tabs.slice(4) };
}

/**
 * QUANTOS FILTROS ESTÃO LIGADOS — o número do botão "Filtros" no celular (#5465).
 *
 * A busca NÃO entra: ela tem campo próprio na mesma linha e já se vê sozinha. A
 * aba também não: é a linha de cima, sempre à vista. O que conta é o que ficou
 * escondido na gaveta — sem este número, o botão seria uma porta cega.
 */
export function contarFiltrosAtivos(value: InboxFiltersValue): number {
  const etiquetas = marcadoresEscolhidos(
    typeof value.tag === "string" ? [value.tag] : (value.tag ?? []),
  ).length;
  return [
    value.onlyUnread,
    value.onlyAwaitingReply,
    value.onlyGroups,
    value.channel_session_id != null,
    etiquetas > 0,
    value.assigned_to != null,
  ].filter(Boolean).length;
}

/**
 * Trocar de aba, por QUALQUER caminho (clique na aba ou setas de "Aba anterior"/
 * "Próxima aba"). Minhas já é "só as minhas": um atendente escolhido antes não
 * vale ali, e seguir com ele deixaria as outras abas contando o atendente com o
 * seletor escondido.
 */
export function comAba(value: InboxFiltersValue, tab: InboxTab): InboxFiltersValue {
  return { ...value, tab, ...(tab === "mine" ? { assigned_to: undefined } : {}) };
}

interface Props {
  value: InboxFiltersValue;
  onChange: (next: InboxFiltersValue) => void;
}

export function InboxFilters({ value, onChange }: Props) {
  const t = useT();
  const idDoResumoDasTags = useId();
  const rd = useMarcaDoChat();
  const [searchInput, setSearchInput] = useState(value.search);
  const tabsListRef = useRef<HTMLDivElement>(null);
  const [moreTabs, setMoreTabs] = useState({ left: false, right: false });
  const updateMoreTabs = useCallback(() => {
    const list = tabsListRef.current;
    if (!list) return;
    const maxScroll = Math.max(0, list.scrollWidth - list.clientWidth);
    const next = { left: list.scrollLeft > 1, right: list.scrollLeft < maxScroll - 1 };
    setMoreTabs((previous) =>
      previous.left === next.left && previous.right === next.right ? previous : next,
    );
  }, []);
  useEffect(() => {
    const list = tabsListRef.current;
    if (!list) return;
    const centerSelectedTab = () => {
      // Deixar a aba só na borda esconde as vizinhas. Centralizar mostra o
      // contexto dos dois lados, salvo nas extremidades naturais da faixa.
      const selected = list.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (selected) {
        const selectedCenter =
          selected.getBoundingClientRect().left -
          list.getBoundingClientRect().left +
          list.scrollLeft +
          selected.offsetWidth / 2;
        const maxScroll = Math.max(0, list.scrollWidth - list.clientWidth);
        list.scrollLeft = Math.max(0, Math.min(maxScroll, selectedCenter - list.clientWidth / 2));
      }
      updateMoreTabs();
    };
    centerSelectedTab();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(centerSelectedTab);
    observer.observe(list);
    list.querySelectorAll<HTMLElement>('[role="tab"]').forEach((tab) => observer.observe(tab));
    return () => observer.disconnect();
  }, [value.tab, updateMoreTabs]);
  /**
   * O campo escuta o valor de FORA — e só ele.
   *
   * O estado do campo é próprio porque o debounce mora nele. O preço era não
   * saber quando o filtro morria por outro caminho: "Limpar filtros" zerava a
   * busca aplicada e deixava o termo escrito na tela, mostrando uma busca que
   * não valia mais — a mesma mentira de tela que esta entrega existe para matar.
   *
   * A ref guarda o que ESTE campo propagou. Valor de fora diferente dela = a
   * mudança veio de outro lugar, e o campo adota. Igual = foi o próprio campo, e
   * adotar atropelaria quem continuou digitando.
   *
   * ⚠️ O QUE O TESTE ALCANÇA, E O QUE NÃO. Tirar este efeito reprova o primeiro
   * caso de `tests/unit/limpar-filtros-limpa-o-campo.test.tsx` — medido. Já a
   * marca lá embaixo, no timer, NÃO é alcançada por teste determinístico: ela
   * defende a corrida entre o timer disparar e este efeito rodar, e nessa fresta
   * o teste nunca consegue digitar. Medido também: sabotá-la deixa os dois casos
   * verdes. Está escrito aqui em vez de fingir cobertura que não existe.
   */
  const propagado = useRef(value.search);
  useEffect(() => {
    if (value.search !== propagado.current) {
      propagado.current = value.search;
      setSearchInput(value.search);
    }
  }, [value.search]);
  const { data: channels } = useChannelSessions({ refetchInterval: 30_000 });
  const { activeOrg } = useAuth();
  /**
   * As opções são a UNIÃO das duas caixas — as mesmas que o filtro consulta
   * (`conversations.tags` ou `contacts.tags`, no handler da lista).
   *
   * Vinham só do vocabulário de CONVERSA: o marcador escrito no contato nem
   * aparecia para ser escolhido. Quem oferece e quem filtra lendo fontes
   * diferentes é o defeito espelhado — ou a opção existe e devolve vazio, ou o
   * marcador que funciona nunca é oferecido.
   */
  const orgId = activeOrg?.orgId ?? null;
  const { data: tagsDeConversa } = useConversationTagVocabulary(orgId);
  const { data: tagsDeContato } = useContactTagVocabulary(orgId);
  const tagVocabulary = useMemo(
    () =>
      tagsDeConversa == null && tagsDeContato == null
        ? undefined
        : [...new Set([...(tagsDeConversa ?? []), ...(tagsDeContato ?? [])])].sort((a, b) =>
            a.localeCompare(b),
          ),
    [tagsDeConversa, tagsDeContato],
  );
  // A lista de etiquetas escolhida, normalizada pelo MESMO caminho do servidor
  // (`marcadoresEscolhidos`): sem vazio, sem repetido, com a ordem da primeira
  // aparição. Duas fontes de verdade para "quantas etiquetas estão escolhidas"
  // fariam a tela mostrar um filtro e a lista aplicar outro.
  const etiquetas = useMemo(
    () => marcadoresEscolhidos(typeof value.tag === "string" ? [value.tag] : (value.tag ?? [])),
    [value.tag],
  );
  // Os MESMOS filtros que a lista aplicou. Badge que conta o que a aba não mostra
  // manda o atendente procurar trabalho que não existe — a regra já estava escrita
  // na rota; faltava alcançar os filtros ao lado da aba.
  // #3736 — o badge de contagem NÃO entra no HTML do servidor nem no primeiro
  // render da hidratação: a contagem chega por react-query e, quando a resposta
  // chegava no meio da hidratação, o `<span>` aparecia num render que o React
  // comparava com um HTML sem ele (React #418, `isText=false`). `depoisDeMontar`
  // é `false` no servidor E no snapshot de servidor do cliente, então o primeiro
  // render do cliente é idêntico ao HTML por construção; o badge entra na
  // re-renderização seguinte. Ver `hooks/ui/useDepoisDeMontar.ts`.
  const depoisDeMontar = useDepoisDeMontar();
  const { data: counts } = useConversationCounts(activeOrg?.orgId ?? null, {
    assigned_to: value.assigned_to,
    unread: value.onlyUnread,
    awaiting_reply: value.onlyAwaitingReply,
    tag: etiquetas,
    tagMode: value.tagMode,
    channel_session_id: value.channel_session_id,
  });

  // Filtro por ATENDENTE: só para gerente ou acima (a lista de quem atende é da
  // gestão; o atendente comum continua vendo só o escopo dele, que a RLS impõe).
  const podeFiltrarPorAtendente = roleAtLeast(activeOrg?.role, "manager");
  const mostrarSeletorDeAtendente = podeFiltrarPorAtendente && value.tab !== "mine";

  const tabs = activeOrg
    ? visibleInboxTabs(activeOrg.role, activeOrg.visibility_mode)
    : INBOX_TABS.map((t) => t.value);
  /**
   * A LINHA DE ABAS DO CELULAR (#5465): quatro de trabalho, o resto no menu de
   * situação. A separação mora em `abasDoCelular` — função pura, prendida por
   * teste, para a tela não ser a única prova da decisão.
   */
  const { gaveta: abasDaGaveta } = abasDoCelular(tabs);
  const rotuloDaAba = (tab: InboxTab) => t(INBOX_TABS.find((x) => x.value === tab)!.label);
  // A aba aberta está FORA da linha do celular (Fechadas, Arquivadas)? Então o
  // botão do menu mostra o nome dela: sem isso, quem entra por `?filter=closed`
  // no telefone via uma linha de quatro abas sem nenhuma marcada.
  const ativaNaGaveta = abasDaGaveta.includes(value.tab);
  const moveTab = (direction: -1 | 1) => {
    const next = tabs[tabs.indexOf(value.tab) + direction];
    if (next) onChange(comAba(value, next));
  };
  const countFor: Partial<Record<InboxTab, number>> = {
    // `fila` é o nome novo; `unassigned` é o alias que a rota versionada mantém.
    // O `??` cobre a janela em que a página ainda lê um cache de react-query
    // gravado antes do deploy — sem ele o badge sumiria por alguns segundos.
    unassigned: counts?.fila ?? counts?.unassigned,
    // A aba do automático ganhou contador junto com o significado: ela deixou de
    // filtrar `ai_handling` (2 conversas) e passou a mostrar o que o robô conduz
    // (47, na instalação onde isto foi medido). Um número que existe na API e não
    // aparece na tela é trabalho feito que ninguém vê.
    ai: counts?.automatico,
    mine: counts?.mine,
    all: counts?.all,
    closed: counts?.closed,
    archived: counts?.archived,
  };
  // Filtrar por um número que saiu da lista (o operador acabou de excluir o
  // canal) deixa o inbox mostrando um subconjunto — às vezes vazio — sem nada na
  // tela dizendo que há filtro. O número some do dropdown junto com o canal, e o
  // alternador inteiro sumiria com ele se sobrasse menos de dois.
  const filtroForaDaLista =
    value.channel_session_id != null &&
    channels != null &&
    !channels.some((c) => c.id === value.channel_session_id);
  // Alternador só aparece com 2+ números — com um só não há o que alternar.
  // `depoisDeMontar`: a lista de números vem por react-query e o HTML do servidor
  // nunca a tem. Chegando antes da hidratação, o seletor nascia num render
  // comparado com um HTML sem ele (React #418).
  const showChannelSwitch =
    depoisDeMontar && ((channels?.length ?? 0) >= 2 || filtroForaDaLista);
  /**
   * O SELETOR NÃO PODE SUMIR DEBAIXO DO MENU ABERTO.
   *
   * A condicional abaixo decide a EXISTÊNCIA do `<Select>`, e ela lê duas
   * queries em voo — as duas com `orgId` na chave e `enabled: !!orgId`. Um
   * único render em que o vocabulário volte a indefinido ou vazio (chave nova,
   * refetch, organização piscando) não escondia só o controle: DESMONTAVA o
   * Select, e o menu que o operador tinha acabado de abrir fechava sozinho, com
   * o gatilho de volta em "Todas as tags". Era o filtro fechando na cara de
   * quem ia escolher, e o `filtro-por-marcador-pela-tela.spec.ts` intermitente.
   *
   * Por isso o seletor passa a usar o último vocabulário NÃO-VAZIO que esta
   * tela conheceu: enquanto o de agora oscila, o de antes segura o controle
   * montado. O quadro nunca teve o defeito pelo mesmo motivo por outro caminho
   * — `components/kanban/FilterBar.tsx` mantém o gatilho montado e só o desliga
   * (`disabled`) sem opções. A lembrança faz o mesmo serviço sem estrear um
   * controle morto para a organização que ainda não tem etiqueta nenhuma: essa
   * continua sem o seletor, que é o que a condicional sempre quis dizer.
   *
   * Medido em `tests/unit/inbox-filtro-de-tag-nao-desmonta.test.tsx`.
   */
  const [ultimoVocabulario, setUltimoVocabulario] = useState<string[]>([]);
  if (tagVocabulary != null && tagVocabulary.length > 0 && tagVocabulary !== ultimoVocabulario) {
    // Ajuste de estado DURANTE a renderização (o padrão que a documentação do
    // React chama de "adjusting state when props change"): o React reinicia o
    // render deste componente com o valor novo antes de pintar, então o seletor
    // nunca chega à tela com o vocabulário velho. Efeito aqui não serviria —
    // ele roda DEPOIS da pintura, e a janela de um frame é exatamente a que
    // desmonta o Select.
    setUltimoVocabulario(tagVocabulary);
  }
  const vocabularioDoSeletor =
    tagVocabulary != null && tagVocabulary.length > 0 ? tagVocabulary : ultimoVocabulario;
  // O MESMO tratamento, agora para a etiqueta. Sem ele, o seletor inteiro some
  // com o filtro AINDA APLICADO — a lista fica num subconjunto, às vezes vazio,
  // e nada na tela diz que há filtro nem oferece como tirá-lo.
  // "Conhecido" e "não-vazio" são coisas diferentes, e é o primeiro que vale
  // aqui: a organização cuja ÚLTIMA etiqueta acabou de ser apagada responde
  // vocabulário vazio, e é justamente ela que precisa do seletor de volta para
  // desfazer o filtro que continua valendo.
  const vocabularioConhecido = tagVocabulary != null || ultimoVocabulario.length > 0;
  // ⚠️ A VALIDAÇÃO DO FILTRO ÓRFÃO PASSOU A SER SOBRE A LISTA (#1274). Com uma
  // etiqueta só, "está no vocabulário" é uma pergunta; com VÁRIAS, é outra: basta
  // uma das escolhidas ter sumido do vocabulário para o operador precisar da
  // válvula. O sintoma sem isto seria o pior dos dois: um filtro de duas
  // etiquetas, uma delas apagada, e a tela sem dizer que há filtro nenhum.
  // ⚠️ `&&` AQUI DEVOLVERIA `false | string[]`, e `false.length` não existe. A
  // forma é um ternário que devolve SEMPRE lista: o resto do componente só
  // precisa do comprimento, e um `false` no meio obrigaria cada uso a checar.
  const etiquetasForaDoVocabulario =
    etiquetas.length > 0 && vocabularioConhecido
      ? etiquetas.filter((tag) => !vocabularioDoSeletor.includes(tag))
      : [];
  const mostrarSeletorDeTag =
    vocabularioDoSeletor.length > 0 || etiquetasForaDoVocabulario.length > 0;
  // O menu não fecha a cada clique: quem escolhe duas etiquetas não pode ter de
  // reabrir o menu entre a primeira e a segunda, e o `DropdownMenuCheckboxItem`
  // é o item que NÃO fecha (o `Select` de hoje fecha). A regra é do componente,
  // e por isso o gatilho é um botão com `aria-expanded` em vez de um `Select`.
  const opcoesDoSeletor = [...vocabularioDoSeletor, ...etiquetasForaDoVocabulario];
  /**
   * A BUSCA DENTRO DO SELETOR (#2498) — e ela é de propósito SEM consulta.
   *
   * O vocabulário inteiro já está no navegador (as mesmas duas caixas que o
   * filtro consulta), então filtrar aqui custa um `filter` em memória. O que a
   * busca NÃO pode fazer é mexer em `value`: `tag`/`tagMode` são a CHAVE da
   * query de contagens e do pedido da lista, e cada tecla que os alterasse
   * mandaria uma ida ao servidor por caractere digitado — o oposto do que a
   * issue pede.
   *
   * O estado mora aqui e é ZERADO ao fechar o menu (`onOpenChange`): um termo
   * esquecido reabriria o seletor já filtrado, sem dizer que há filtro — a
   * mesma tela que mente que esta entrega existe para matar.
   */
  const [buscaDeEtiqueta, setBuscaDeEtiqueta] = useState("");
  const termoDaEtiqueta = buscaDeEtiqueta.trim().toLocaleLowerCase();
  const opcoesVisiveis = termoDaEtiqueta
    ? opcoesDoSeletor.filter((tag) => tag.toLocaleLowerCase().includes(termoDaEtiqueta))
    : opcoesDoSeletor;
  const alternaEtiqueta = (tag: string) => {
    const escolhida = etiquetas.includes(tag);
    const proximas = escolhida ? etiquetas.filter((t) => t !== tag) : [...etiquetas, tag];
    onChange({
      ...value,
      tag: proximas.length === 0 ? undefined : proximas,
      // O `modo` só faz sentido com DUAS: ao voltar para uma etiqueta só, ele
      // sai, porque `?tag=vip&modo=ou` é um link que não significa nada e
      // polui a URL (e a chave de cache do react-query) à toa.
      tagMode: proximas.length > 1 ? value.tagMode : undefined,
    });
  };

  // O timer lê o valor MAIS RECENTE, não o do render em que foi agendado.
  //
  // Antes, o efeito dependia só de `[searchInput]` e a closure capturava `value`
  // inteiro — `tab` incluso. Digitar e trocar de aba em menos de 250 ms fazia o
  // timer disparar com a aba VELHA e devolver o operador à aba anterior, sem ele
  // ter pedido. Some em teste manual: quem sabe do defeito digita devagar.
  //
  // As refs são o que permite manter `[searchInput]` como única dependência (pôr
  // `value`/`onChange` ali reagendaria o timer a cada render e a busca nunca
  // fecharia) SEM pagar o preço da closure velha.
  const valorRef = useRef(value);
  const onChangeRef = useRef(onChange);
  // A atualização vai num efeito, e não no corpo do render: escrever em ref
  // durante a renderização é proibido pela regra `react-hooks/refs` — o React
  // pode renderizar sem efetivar, e aí a ref passa a apontar para um estado que
  // nunca chegou à tela. O efeito roda depois do commit, quando `value` é real.
  useEffect(() => {
    valorRef.current = value;
    onChangeRef.current = onChange;
  });

  useEffect(() => {
    const t = setTimeout(() => {
      const atual = valorRef.current;
      if (searchInput !== atual.search) {
        // Marca ANTES de propagar: se o efeito de sincronização rodar depois de
        // a pessoa ter digitado mais uma tecla, ele veria o valor que ESTE campo
        // acabou de mandar e o adotaria por cima do que já está na tela. Sem
        // teste que alcance — ver o aviso no efeito lá em cima.
        propagado.current = searchInput;
        onChangeRef.current({ ...atual, search: searchInput });
      }
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  /**
   * LIMPAR A BUSCA — o X do campo e o Esc.
   *
   * Propaga na hora, sem o debounce: limpar é um gesto só. A marca em
   * `propagado` é a mesma do timer, para o efeito de sincronização não
   * reinjetar o termo que a pessoa acabou de apagar.
   */
  const campoDeBusca = useRef<HTMLInputElement>(null);
  const limparBusca = useCallback(() => {
    const atual = valorRef.current;
    propagado.current = "";
    setSearchInput("");
    if (atual.search !== "") onChangeRef.current({ ...atual, search: "" });
  }, []);

  // Filtros auxiliares definidos uma vez: no computador ficam inline (busca +
  // botões numa linha, seletores na de baixo); no celular vão todos para a gaveta.
  const celular = useAbaixoDeMd();
  /**
   * O MENU "STATUS" — "Não lidos", "Aguardando resposta" e "Grupos" num lugar só.
   *
   * Eram dois botões pressionáveis na linha da busca, e o terceiro filtro não
   * cabia na coluna de 280 px. O dono do produto pediu os três num menu, no
   * mesmo lugar e no mesmo estilo do seletor de etiquetas: multisseleção
   * (`DropdownMenuCheckboxItem`, que marca e NÃO fecha) e o gatilho destacado
   * com a contagem quando há algo marcado — "Não lidos" é lembrado entre
   * visitas, e um filtro ligado que não se anuncia faz a lista parecer vazia.
   *
   * Cada opção continua sendo o MESMO campo de antes (`onlyUnread`,
   * `onlyAwaitingReply`, `onlyGroups`): a consulta, a contagem, o lembrado e o
   * vazio por filtro não mudam de regra, só de controle.
   */
  const opcoesDeStatus: ReadonlyArray<{
    campo: "onlyUnread" | "onlyAwaitingReply" | "onlyGroups";
    rotulo: string;
  }> = [
    { campo: "onlyUnread", rotulo: t("Não lidos") },
    { campo: "onlyAwaitingReply", rotulo: t("Aguardando resposta") },
    { campo: "onlyGroups", rotulo: t("Grupos") },
  ];
  const statusMarcados = opcoesDeStatus.filter((o) => value[o.campo] === true).length;
  const filtrosAtivosNoCelular = contarFiltrosAtivos(value);
  // No redesign (computador) o "Status" abre a faixa de filtros, como no
  // protótipo v49 ("Não lidos · Todas as tags · Todos os atendentes" numa linha
  // só), em vez de ocupar uma linha sozinho abaixo da busca.
  const statusNaFaixa = rd("seletores") !== undefined && !celular;
  const botoesAuxiliares = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "h-9 shrink-0 rounded-full border border-transparent bg-surface-elevated px-3 text-xs font-medium whitespace-nowrap shadow-none",
            "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-hidden",
            statusMarcados > 0 ? "border-accent bg-accent-soft text-accent" : "text-text-muted",
          )}
          data-filtro-status={statusMarcados > 0 ? "ligado" : "desligado"}
          data-rd-chat={celular ? rd("gaveta-chip") : undefined}
        >
          {t("Status")}
          {statusMarcados > 0 && <span className="tabular-nums"> · {statusMarcados}</span>}
        </button>
      </DropdownMenuTrigger>
      {/* Na faixa o gatilho fica à esquerda: alinhado ao fim, o menu de 224 px
          não cabe e o Radix o empurra para cima do menu lateral. */}
      <DropdownMenuContent align={statusNaFaixa ? "start" : "end"} className="w-56">
        <DropdownMenuLabel>{t("Status")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {opcoesDeStatus.map((opcao) => (
          <DropdownMenuCheckboxItem
            key={opcao.campo}
            checked={value[opcao.campo] === true}
            onCheckedChange={() => onChange(alternarStatus(value, opcao.campo))}
            onSelect={(e) => e.preventDefault()}
          >
            {opcao.rotulo}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const seletoresAuxiliares = (
    <>
      {(statusNaFaixa || showChannelSwitch || mostrarSeletorDeTag || mostrarSeletorDeAtendente) && (
        <div
          data-rd-chat={celular ? rd("gaveta-seletores") : rd("seletores")}
          className={celular ? "flex flex-col gap-3" : "flex gap-2"}
        >
          {statusNaFaixa && botoesAuxiliares}
          {showChannelSwitch && (
            <Select
              value={value.channel_session_id ?? "all"}
              onValueChange={(v) =>
                onChange({ ...value, channel_session_id: v === "all" ? undefined : v })
              }
            >
              <SelectTrigger
                className={cn(
                  "h-8 min-w-0 flex-1 rounded-full border-transparent bg-surface-elevated px-3 text-xs shadow-none",
                  value.channel_session_id != null && "border-accent bg-accent-soft text-accent",
                )}
                aria-label={t("Filtrar por número de WhatsApp")}
              >
                <SelectValue placeholder={t("Todos os números")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("Todos os números")}</SelectItem>
                {filtroForaDaLista && value.channel_session_id != null && (
                  <SelectItem value={value.channel_session_id}>{t("Número removido")}</SelectItem>
                )}
                {channels?.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {channelLabel(c)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {mostrarSeletorDeTag && (
            <DropdownMenu
              onOpenChange={(aberto) => {
                if (!aberto) setBuscaDeEtiqueta("");
              }}
            >
              {/*
                  ⚠️ POR QUE ISTO DEIXOU DE SER UM `Select` (#1274).
                  O `Select` do Radix é de escolha ÚNICA e — o que mata a
                  multi-seleção — FECHA o menu a cada item escolhido. Para uma
                  etiqueta só isso era certo; para duas, o operador teria de
                  reabrir o menu entre a primeira e a segunda, e o custo do
                  segundo clique é o que faz a feature parecer idiota. O
                  `DropdownMenuCheckboxItem` marca e NÃO fecha, que é a
                  diferença entre um filtro de duas etiquetas e um formulário.

                  O gatilho continua com `aria-label="Filtrar por tag"` e a MESMA
                  aparência de cápsula, porque quem procura este controle no
                  Inbox (e o teste `inbox-filtro-de-tag-nao-desmonta`, que
                  vigia a desmontagem) não pode ver o filtro mudar de figura.
                */}
              {/*
                  O nome acessível COMEÇA por "Filtrar por tag" e CONTÉM o que o
                  gatilho mostra ("Filtrar por tag: Todas as tags", "…: quente +1").
                  Com o texto visível fora do nome (nem `aria-hidden` resolve), o
                  axe acusava `label-content-name-mismatch` (sério) assim que a
                  organização passava a ter etiquetas e o seletor aparecia. A lista
                  inteira vai à descrição.
                */}
              <span id={idDoResumoDasTags} className="sr-only">
                {etiquetas.length > 0 ? etiquetas.join(", ") : t("Todas as tags")}
              </span>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    "h-8 min-w-0 flex-1 truncate rounded-full border border-transparent bg-surface-elevated px-3 text-left text-xs shadow-none",
                    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-hidden",
                    etiquetas.length > 0 && "border-accent bg-accent-soft text-accent",
                  )}
                  aria-label={`${t("Filtrar por tag")}: ${
                    etiquetas.length > 0
                      ? `${etiquetas[0]}${etiquetas.length > 1 ? ` +${etiquetas.length - 1}` : ""}`
                      : t("Todas as tags")
                  }`}
                  aria-describedby={idDoResumoDasTags}
                >
                  <span>
                  {etiquetas.length > 0 ? (
                    <span className="inline-flex items-center gap-1">
                      {/* O CHIP da primeira etiqueta + o resto resumido: a coluna
                            é de 280 px e três chips não cabem. A cor continua sendo
                            a mesma que a lista mostra ao lado — mesma razão do
                            `border-accent`, que é o que faz o filtro ativo se
                            reconhecer de relance. */}
                      <ChipDeEtiqueta tag={etiquetas[0]!} className="h-5 px-1.5 text-[11px]" />
                      {etiquetas.length > 1 && (
                        <span className="text-[11px] tabular-nums">+{etiquetas.length - 1}</span>
                      )}
                    </span>
                  ) : (
                    t("Todas as tags")
                  )}
                  </span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                <DropdownMenuLabel>{t("Todas as tags")}</DropdownMenuLabel>
                {/*
                    A BUSCA (#2498): filtra o vocabulário que já está aqui dentro,
                    sem tocar em `value` — ver o comentário junto de
                    `opcoesVisiveis`. Ela fica ACIMA dos itens de propósito: o
                    "Todas as tags" (que limpa o filtro) e o E/OU continuam
                    alcançáveis mesmo com a lista toda filtrada, que é quando mais
                    se precisa deles.
                  */}
                <div className="px-2 pb-1">
                  <Input
                    value={buscaDeEtiqueta}
                    onChange={(e) => setBuscaDeEtiqueta(e.target.value)}
                    onKeyDown={(e) => {
                      // O typeahead do Radix lê QUALQUER tecla imprimível que
                      // suba do conteúdo e salta o foco para o item que começa
                      // com ela — dentro de um campo de texto isso rouba a
                      // segunda letra. `stopPropagation` só nas caracteres:
                      // Escape continua subindo e fecha o menu.
                      if (e.key.length === 1) e.stopPropagation();
                    }}
                    placeholder={t("Buscar tag")}
                    aria-label={t("Buscar tag")}
                    className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs shadow-none focus-visible:border-border"
                  />
                </div>
                <DropdownMenuItem
                  onClick={() => onChange({ ...value, tag: undefined, tagMode: undefined })}
                >
                  {t("Todas as tags")}
                </DropdownMenuItem>
                {/*
                    O E/OU só aparece havendo DUAS etiquetas. Com uma só o parâmetro
                    não muda o resultado, e um botão que não muda nada é um
                    controle morto — a mesma razão pela qual o seletor some quando
                    a organização não tem vocabulário.
                  */}
                {etiquetas.length > 1 && (
                  <>
                    <DropdownMenuSeparator />
                    {/* Rádio, e não item comum: marca o modo ATIVO (e só ele) e
                          expõe `aria-checked` a quem usa leitor de tela. */}
                    <DropdownMenuRadioGroup
                      value={value.tagMode === "ou" ? "ou" : "e"}
                      onValueChange={(modo) =>
                        onChange({ ...value, tagMode: modo === "ou" ? "ou" : undefined })
                      }
                    >
                      <DropdownMenuRadioItem value="e">{t("Todas (E)")}</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="ou">
                        {t("Qualquer uma (OU)")}
                      </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </>
                )}
                <DropdownMenuSeparator />
                {/* As órfãs entram na lista: sem elas o gatilho mostraria o
                      resumo de um filtro cujas opções não estão mais lá, e o
                      operador não teria como tirá-las. */}
                {opcoesVisiveis.map((tag) => (
                  <DropdownMenuCheckboxItem
                    key={tag}
                    checked={etiquetas.includes(tag)}
                    onCheckedChange={() => alternaEtiqueta(tag)}
                    onSelect={(e) => e.preventDefault()}
                  >
                    {/* Ponto, não chip: a opção é uma linha de 280 px que já
                          divide espaço com o filtro de número. O nome continua
                          sendo o que se lê; a cor só acelera o reconhecimento
                          de quem já conhece o vocabulário da operação. */}
                    <span className="inline-flex items-center gap-2">
                      <PontoDaEtiqueta tag={tag} />
                      {tag}
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
                {/* Dizer que NADA casou é diferente de uma lista vazia: sem
                      esta linha o operador lê um menu em branco e acha que o
                      seletor quebrou. Só existe quando há busca — sem termo,
                      lista vazia é o caso "organização sem etiqueta", que o
                      seletor nem deveria estar desenhando. */}
                {termoDaEtiqueta !== "" && opcoesVisiveis.length === 0 && (
                  <p className="px-2 py-1.5 text-xs text-text-subtle">
                    {t("Nenhuma tag com esse texto")}
                  </p>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {mostrarSeletorDeAtendente && (
            <SeletorDeAtendente
              value={value.assigned_to}
              onChange={(atendente) => onChange({ ...value, assigned_to: atendente })}
            />
          )}
        </div>
      )}
    </>
  );

  return (
    <div data-rd-chat={rd("filtros")} className="border-b border-border bg-background">
      <div className="space-y-2 px-3 pt-3 pb-2">
        <div data-rd-chat={rd("linha-busca")} className="flex items-center gap-2">
          <div data-rd-chat={rd("caixa-busca")} className="relative min-w-0 flex-1">
            <MagnifyingGlass
              size={15}
              weight="regular"
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-subtle"
              aria-hidden
            />
            <Input
              ref={campoDeBusca}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                // Com o campo vazio a tecla não é consumida.
                if (e.key === "Escape" && searchInput !== "") {
                  e.stopPropagation();
                  limparBusca();
                }
              }}
              placeholder={
                celular ? t("Buscar conversas") : t("Buscar no nome, telefone ou texto das mensagens")
              }
              className={cn(
                "h-9 rounded-full border-transparent bg-surface-elevated pl-9 shadow-none focus-visible:border-border focus-visible:bg-background",
                // Espaço para o X: sem ele o texto passa por baixo do botão.
                searchInput !== "" && "pr-9 pointer-coarse:pr-11",
              )}
              aria-label={t("Buscar conversas")}
              data-rd-chat={rd("busca")}
            />
            {searchInput !== "" && (
              <button
                type="button"
                onClick={() => {
                  limparBusca();
                  // O X some ao limpar; sem isto o foco cai no <body>.
                  campoDeBusca.current?.focus();
                }}
                aria-label={t("Limpar busca")}
                title={t("Limpar busca")}
                className="absolute top-1/2 right-1 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-text-subtle transition-colors hover:bg-surface-elevated hover:text-text-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden pointer-coarse:right-0 pointer-coarse:size-11"
              >
                <X size={14} aria-hidden />
              </button>
            )}
          </div>
          {celular ? (
            <FiltrosNoCelular
              ativos={filtrosAtivosNoCelular}
              marcas={
                rd("gaveta")
                  ? {
                      botao: { "data-rd-chat": rd("abrir-filtros") },
                      contador: { "data-rd-chat": rd("abrir-filtros-n") },
                      gaveta: { "data-rd-chat": rd("gaveta") },
                    }
                  : undefined
              }
            >
              <div className="flex gap-2">{botoesAuxiliares}</div>
              {seletoresAuxiliares}
            </FiltrosNoCelular>
          ) : statusNaFaixa ? null : (
            botoesAuxiliares
          )}
        </div>

        {celular ? null : seletoresAuxiliares}
      </div>

      {/* As setas aparecem só quando há abas fora da área visível; a faixa e o
          sublinhado continuam com a altura compacta do Inbox.

          `flex-wrap` + `gap-x-1` (#2745) — A FAIXA QUEBRA EM VEZ DE ESCONDER.
          Medido em browser real, com o CSS do produto compilado e a fonte
          verdadeira (`tests/sonda-abas-inbox-1280.test.tsx`), as seis abas
          somam 358px de rótulo+contagem e 378px com o gap de 4px; a coluna da
          lista vale de 240 (mínimo do arraste, `LIMITES_LISTA`) a 520px, e o
          padrão da faixa `xl` — a janela de 1280px da issue — é 272px. Sem
          quebra, o `overflow-x-auto` rolava 191px na coluna de 272 e 13px na
          de 450: "Fechadas" cortada e "Arquivadas" escondida atrás da seta,
          que era exatamente o corte medido. Agora, na mesma medição: 2 linhas
          (68px) em 272, 1 linha (30px) em 450, e as seis dentro da coluna em
          toda a faixa — rolagem zero.

          `shrink-0` + `whitespace-nowrap` seguem valendo: rótulo não encolhe
          nem parte no meio. O `gap-x-1` só aperta onde não há folga (com
          `justify-between` a sobra continua distribuída, então a faixa larga
          não muda de figura) — e é o que leva 272px de 3 linhas para 2. A
          seta de rolagem fica sendo o que sempre foi: reserva para o caso em
          que UMA aba sozinha não cabe (zoom alto, coluna arrastada no mínimo).

          Só o LAYOUT mudou: `value.tab`, `onChange`, `visibleInboxTabs` e
          `countFor` estão byte a byte como estavam — a aba continua o mesmo
          filtro com o mesmo rótulo, e "Automático" continua "Automático". */}
      <Tabs
        value={value.tab}
        onValueChange={(v) => onChange(comAba(value, v as InboxTab))}
        className="px-3"
      >
        <div className="flex items-center gap-1">
          {moreTabs.left ? (
            <button
              type="button"
              onClick={() => moveTab(-1)}
              aria-label={t("Aba anterior")}
              className="flex w-4 shrink-0 items-center justify-center text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:hidden"
            >
              <CaretLeft size={13} aria-hidden />
            </button>
          ) : (
            <span data-rd-chat={rd("aba-folga")} className="w-4 shrink-0 max-md:hidden" aria-hidden />
          )}
          <TabsList
            ref={tabsListRef}
            onScroll={updateMoreTabs}
            data-rd-chat={rd("abas")}
            /* CELULAR (#5465): quatro abas numa linha só, sem rolagem. As de
               histórico continuam na árvore (o `max-md:hidden` do gatilho é
               CSS, não `slice`) porque são o mesmo filtro e o mesmo contador —
               quem as alcança no telefone é o menu de situação ao lado.
               Largura NATURAL, e não colunas iguais: a 320 px colunas iguais
               cortavam "Automático" enquanto "Fila" sobrava. `flex-nowrap`
               vence o `flex-wrap` abaixo do `md`; do `md` para cima nada mudou. */
            className="h-auto min-w-0 flex-1 [scrollbar-width:none] flex-wrap justify-between gap-x-1 gap-y-2 rounded-none bg-transparent p-0 max-md:flex-nowrap max-md:gap-x-0.5 max-md:overflow-visible"
          >
            {tabs.map((tab) => {
              const meta = INBOX_TABS.find((t) => t.value === tab)!;
              const count = countFor[tab];
              const foraDaLinha = abasDaGaveta.includes(tab);
              return (
                <TabsTrigger
                  key={tab}
                  value={tab}
                  data-rd-chat={rd("aba")}
                  className={cn(
                    "shrink-0 gap-1 rounded-none border-b-2 border-transparent px-0 pt-1 pb-2 text-xs font-medium text-text-muted data-[state=active]:border-accent data-[state=active]:bg-transparent data-[state=active]:text-text data-[state=active]:shadow-none",
                    // `max-md:shrink` + `min-w-0`: se a tela for estreita demais
                    // até para a largura natural, o rótulo corta com «…» em vez
                    // de empurrar a linha para fora da tela.
                    "max-md:min-w-0 max-md:shrink max-md:gap-0.5 max-md:text-2xs max-md:whitespace-nowrap",
                    foraDaLinha && "max-md:hidden",
                  )}
                >
                  <span className="max-md:truncate">{t(meta.label)}</span>
                  {depoisDeMontar && typeof count === "number" && count > 0 && (
                    <span
                      /* Selo, e não número solto, só no celular (#5465): ao lado
                         do rótulo, no mesmo peso, a aba lia como "Automático12".
                         No computador, o número de sempre. */
                      data-testid="contador-da-aba"
                      data-rd-chat={rd("aba-n")}
                      className="text-[11px] text-text-subtle tabular-nums max-md:inline-flex max-md:h-4 max-md:min-w-4 max-md:items-center max-md:justify-center max-md:rounded-full max-md:bg-surface-elevated max-md:px-1 max-md:text-2xs max-md:font-semibold"
                    >
                      {count}
                    </span>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
          {moreTabs.right ? (
            <button
              type="button"
              onClick={() => moveTab(1)}
              aria-label={t("Próxima aba")}
              className="flex w-4 shrink-0 items-center justify-center text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-md:hidden"
            >
              <CaretRight size={13} aria-hidden />
            </button>
          ) : (
            <span data-rd-chat={rd("aba-folga")} className="w-4 shrink-0 max-md:hidden" aria-hidden />
          )}
          {/* O MENU DE SITUAÇÃO DO CELULAR (#5465): Fechadas e Arquivadas, com
              contador. Fica FORA do `TabsList` — dentro dele seria um item a
              mais num `tablist`, que o leitor de tela anunciaria como aba. No
              computador ele não existe: lá as duas são abas da faixa. */}
          {abasDaGaveta.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-testid="menu-de-situacao"
                  data-rd-chat={rd("aba-menu")}
                  aria-label={
                    ativaNaGaveta
                      ? `${rotuloDaAba(value.tab)} · ${t("Situação e abas")}`
                      : t("Situação e abas")
                  }
                  className={cn(
                    "flex h-9 shrink-0 items-center justify-center gap-0.5 rounded-full text-xs font-medium text-text-muted hover:bg-surface-elevated focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden md:hidden",
                    ativaNaGaveta ? "px-2 text-accent" : "-mr-1 w-8",
                  )}
                >
                  {ativaNaGaveta ? (
                    <>
                      {rotuloDaAba(value.tab)}
                      <CaretDown size={11} aria-hidden />
                    </>
                  ) : (
                    <DotsThree size={16} weight="bold" aria-hidden />
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuLabel className="text-xs">{t("Situação")}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={ativaNaGaveta ? value.tab : ""}
                  onValueChange={(v) => onChange(comAba(value, v as InboxTab))}
                >
                  {abasDaGaveta.map((aba) => {
                    const count = countFor[aba];
                    return (
                      <DropdownMenuRadioItem
                        key={aba}
                        value={aba}
                        data-testid={`situacao-${aba}`}
                        className="text-xs"
                      >
                        <span className="flex-1">{rotuloDaAba(aba)}</span>
                        {depoisDeMontar && typeof count === "number" && count > 0 && (
                          <span className="text-2xs text-text-subtle tabular-nums">{count}</span>
                        )}
                      </DropdownMenuRadioItem>
                    );
                  })}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </Tabs>
    </div>
  );
}
