"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { useLocaleDeData, useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

import type { Locale } from "date-fns";
import { format, formatDistanceStrict } from "date-fns";
import { useT } from "@/hooks/i18n/useT";
import { Check, Robot, Sparkle } from "@/lib/ui/icons";
import { ChannelLogo } from "@/components/inbox/ChannelLogo";
import { EtiquetaDaConexao } from "@/components/connections/EtiquetaDaConexao";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { ChipDeEtiqueta } from "@/components/tags/ChipDeEtiqueta";
import { useCoresDasEtiquetas } from "@/components/tags/CoresDasEtiquetas";
import { ordenarEtiquetasDaLista } from "@/lib/inbox/etiquetas-da-lista";
import { OwnerBadge } from "@/components/kanban/OwnerBadge";
import {
  comandoDaConversa,
  esperaDaConversa,
  ROTULO_DO_COMANDO,
  STATUS_ENCERRADOS,
} from "@/lib/inbox/comando-da-conversa";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import { rotuloParaAEquipe } from "@/lib/contacts/rotulo-do-contato";
import { partesDoNome } from "@/lib/inbox/destaque-do-nome";
import { partesDoTrecho } from "@/lib/inbox/busca-em-mensagens";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { iniciaisDoNome } from "@/lib/ui/iniciais";
import { rotuloDoCanalDaConversa } from "@/lib/channels/estado";
import { corDoAvatar, useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { padraoDiaEMes } from "@/lib/i18n/datas";

interface Props {
  conversation: ConversationWithContact;
  isSelected: boolean;
  onSelect: (id: string) => void;
  /**
   * Posição 1-based na fila de ESPERA (G5-03): a ordem de atendimento, em que o
   * mais antigo esperando é o 1º. Não é o índice da linha — a lista sai por
   * atividade recente. Presente só na visão Fila, quando o servidor a conhece.
   */
  queuePosition?: number;
  /**
   * A linha está na visão Fila (mostra "Aguardando há…"). Ausente = deduz da
   * posição, como antes; a lista passa explícito porque a posição pode faltar
   * (ver `comPosicaoNaFila`) sem a linha deixar de estar na Fila.
   */
  naFila?: boolean;
  /**
   * Mostrar POR ONDE a conversa entrou.
   *
   * Só com mais de um número conectado. Com um só, o rótulo seria a mesma
   * palavra em toda linha da lista — ruído que ensina o olho a ignorar a área
   * onde vivem os avisos que importam (bloqueado, tags).
   */
  mostrarCanal?: boolean;
  /**
   * Mostrar QUEM está no comando de cada conversa.
   *
   * Mesma regra do canal, e pelo mesmo motivo: só quando o rótulo DISCRIMINA. Nas
   * abas "Fila" (todas sem dono), "Minhas" (todas do mesmo dono) e "IA" o badge
   * seria a mesma palavra em toda linha — ruído que ensina o olho a ignorar a
   * área onde vivem os avisos que importam. Quem decide é a lista, que é quem
   * sabe quantos donos distintos ela tem.
   */
  mostrarAtendente?: boolean;
  /**
   * Mostrar o ícone de robô na prévia da mensagem, quando quem manda é o
   * automático. Mesma regra dos dois badges acima: só quando DISCRIMINA. Na
   * aba "Automático" toda linha já é robô, e o ícone repetido em cada uma vira
   * ruído. Ausente ou `true` = mostra (comportamento anterior, seguro para o
   * teste que não passa esta prop).
   */
  mostrarAutomatico?: boolean;
  /**
   * A org tem atendimento automático de pé? Vem por PROP e não por hook: um hook
   * por linha faria 50 assinaturas de query na mesma lista para responder a MESMA
   * pergunta org-wide. `undefined` = "não sei", e a função trata isso como "não
   * afirme nada".
   */
  automaticoDaOrg?: boolean;
  /**
   * Marca esta linha no lote (#2484, F1). Presente só quando a seleção
   * múltipla está ligada — sem ela a caixa não aparece, e a lista continua
   * sendo o que era.
   */
  selecionado?: boolean;
  /**
   * Liga o modo de seleção: com esta prop a linha ganha a caixa de marcação.
   * A ação da caixa é SEPARADA do clique na linha — quem marca não abre a
   * conversa, e quem abre não marca.
   */
  onAlternarSelecao?: (id: string) => void;
  /**
   * Marca (ou desmarca) ESTA conversa como exemplo para o agente aprender
   * (#3006). Presente = a linha monta o controle; AUSENTE = a linha é
   * exatamente a que era, sem controle nenhum e sem selo — é o que mantém os
   * testes que renderizam a linha sozinha, e a lista que não oferece a ação.
   *
   * A CHAMADA À ROTA NÃO MORA AQUI, e isso é de propósito. Vem por prop, como
   * o `automaticoDaOrg`: uma resposta por lista, não por linha — e, medido, a
   * linha é renderizada sem `QueryClientProvider` em vários testes do repo, o
   * que faria um `useQueryClient()` aqui dentro derrubar todos eles com "No
   * QueryClient set". Quem faz o `POST .../usable-for-rag` é a lista.
   */
  onAlternarExemplo?: (id: string, enabled: boolean) => void;
  /**
   * Menu do botão direito: marcar a conversa como não lida (ou como lida).
   * Sem a prop, a linha deixa o menu do navegador como sempre foi.
   */
  onMarcarLeitura?: (id: string, naoLida: boolean) => void;
  /**
   * O TERMO DA BUSCA DO INBOX (#1355). Chega quando a lista está filtrada por
   * `?search=`: é ele que decide o destaque do trecho casado da mensagem. Vazio
   * = o trecho (se houver) aparece sem destaque — adivinhar palavra seria pior.
   */
  termoDaBusca?: string;
  /** Bloco "Contatos" da busca: o pedaço do nome que casou sai em negrito. */
  destacarNome?: boolean;
  /**
   * TOQUE LONGO (#5589): ~450 ms com o dedo parado no cartão entra no modo
   * seleção e marca ESTA conversa, sem abrir. Ausente = o gesto não existe
   * (ex.: a lista que não oferece ação em lote).
   */
  onToqueLongo?: (id: string) => void;
  /** Alguma conversa da lista está marcada: o toque curto alterna a marca em vez de abrir. */
  emModoSelecao?: boolean;
  /** O instante da tela, do layout; ausente = relógio local. */
  agora?: Date;
}

/**
 * A COR SAI DE QUEM MANDA, NÃO DO STATUS.
 *
 * O mapa anterior era por `conversations.status`, e o roxo fixo do Tailwind de
 * `ai_handling` era a mesma mentira das abas em forma de cor: `ai_handling` é
 * escrito por UM caminho só em produção, então a bolinha do automático quase
 * nunca aparecia — enquanto o robô atendia a maior parte da lista — e, quando
 * aparecia, sobrevivia ao silêncio, porque o status não muda quando o atendente
 * cala o automático.
 *
 * As chaves são as de `Comando["quem"]`, ao lado de `ROTULO_DO_COMANDO`, pela
 * mesma razão que ele mora ali: a cor e a palavra dizem a mesma coisa e não
 * podem ser mantidas em arquivos diferentes.
 */
const COR_DO_COMANDO: Record<string, string> = {
  humano: "bg-info",
  automatico: "bg-ia",
  aguardando: "bg-warning",
  ninguem: "bg-muted-foreground/60",
  encerrada: "bg-muted-foreground/30",
};

/** Por letra (`lib/ui/iniciais`): "Rejeane 🧡" é "R", nunca "R" + meio emoji. */
function initials(name: string | null | undefined, fallback: string): string {
  return iniciaisDoNome(name) ?? fallback.slice(0, 2).toUpperCase();
}

function relativeTime(iso: string | null, locale: Locale, now: Date): string {
  if (!iso) return "";
  const d = new Date(iso);
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return format(d, "HH:mm");
  const diff = (now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24);
  if (diff < 7) return formatDistanceStrict(d, now, { addSuffix: false, locale: locale });
  return format(d, padraoDiaEMes(locale));
}

/**
 * "Aguardando há 5 min" — desde quando o cliente ESPERA.
 *
 * A régua é `esperaDaConversa`, a mesma `awaiting_since` que numera a posição
 * na Fila (#990): `last_inbound_at` é a ÚLTIMA mensagem do cliente, então a pílula de
 * quem insistia voltava para "há 1 min" a cada mensagem dele — o tempo na linha
 * contradizia a posição do lado. O fallback segue sendo a
 * criação, para a conversa que nunca recebeu mensagem.
 */
function waitingLabel(
  conversation: ConversationWithContact,
  t: (texto: string) => string = (texto) => texto, locale: Locale,
  agora: Date = new Date(),
): string {
  const since = esperaDaConversa(conversation);
  if (!since) return t("Aguardando");
  return `${t("Aguardando")} ${formatDistanceStrict(new Date(since), agora, { addSuffix: true, locale: locale })}`;
}

/** O dia da mensagem encontrada: "12/11", com o ano só quando não é o corrente. */
function diaCurto(iso: string, agora: Date, tagDeIdioma: string): string {
  const dia = new Date(iso);
  return dia.toLocaleDateString(tagDeIdioma, {
    day: "2-digit",
    month: "2-digit",
    ...(dia.getFullYear() === agora.getFullYear() ? {} : { year: "numeric" }),
  });
}

export function ConversationListItem({
  conversation,
  isSelected,
  onSelect,
  queuePosition,
  naFila: naFilaDaLista,
  mostrarCanal,
  mostrarAtendente,
  mostrarAutomatico = true,
  automaticoDaOrg,
  selecionado = false,
  onAlternarSelecao,
  onAlternarExemplo,
  onMarcarLeitura,
  termoDaBusca = "",
  destacarNome = false,
  onToqueLongo,
  emModoSelecao = false,
  agora: agoraDaTela,
}: Props) {
  const agora = agoraDaTela ?? new Date();
  const localeDaData = useLocaleDeData();
  const tagDeIdioma = useTagDeIdioma();
  const t = useT();
  const rd = useMarcaDoChat();
  const c = conversation.contacts ?? null;
  const displayName = rotuloParaAEquipe(c, t);
  const phoneFallback = c?.phone_number ? phoneForDisplay(c.phone_number) : "??";
  /**
   * A COR PRIMEIRO (oficial #5820, item 2). A etiqueta da lista é a do CONTATO
   * (unificação da 2.14.0: a etiqueta posta no chat vai só para o contato, e a
   * lateral não mostra mais a da conversa — a lista segue a mesma regra). As
   * que a empresa marcou com cor vêm antes das sem cor (régua pura em
   * `lib/inbox/etiquetas-da-lista.ts`); sem cor no vocabulário a ordem é a de
   * sempre. O teto de 2 do fork não muda.
   */
  const coresDasEtiquetas = useCoresDasEtiquetas();
  const tags = ordenarEtiquetasDaLista(c?.tags ?? [], coresDasEtiquetas);
  const visibleTags = tags.slice(0, 2);
  const overflow = tags.length - visibleTags.length;
  const hiddenTags = tags.slice(2);
  const preview = conversation.last_message_preview?.trim() || t("Sem mensagens");
  const truncated = preview.length > 60 ? `${preview.slice(0, 60)}…` : preview;
  const naFila = naFilaDaLista ?? queuePosition !== undefined;
  /**
   * A HORA DO CANTO RESPONDE À MESMA PERGUNTA QUE ORDENA A LISTA.
   *
   * Todas as abas, a Fila inclusive, saem por atividade recente (lote
   * 2026-10-22) — então a hora do canto é a da última mensagem de qualquer lado,
   * em toda linha, e a coluna de horas se lê em ordem de cima para baixo (#464).
   * Na Fila, "desde quando o cliente espera" continua na pílula "Aguardando há…"
   * (`waitingLabel`, por `esperaDaConversa`), ao lado da posição na fila.
   */
  const horaDaOrdem = conversation.last_message_at;
  const time = relativeTime(horaDaOrdem, localeDaData, agora);
  const unread = conversation.unread_count_for_assignee ?? 0;

  /**
   * TOQUE LONGO (#5589). O clique disparado no fim do gesto é engolido: sem o
   * `ref` `toqueLongoDisparado`, soltar o dedo abria a conversa recém-marcada.
   * `pointerType === "mouse"` deixa o computador como estava; `pointerType`
   * indefinido (sem PointerEvent) entra no toque.
   */
  const timerDoToque = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toqueLongoDisparado = useRef(false);
  /** O ponteiro que começou o gesto: o `click` sozinho não diz se foi dedo ou mouse. */
  const ponteiroDoGesto = useRef<string | null>(null);

  const cancelarToqueLongo = useCallback(() => {
    if (timerDoToque.current !== null) {
      clearTimeout(timerDoToque.current);
      timerDoToque.current = null;
    }
  }, []);

  useEffect(() => cancelarToqueLongo, [cancelarToqueLongo]);

  const iniciarToqueLongo = useCallback(
    (evento: ReactPointerEvent<HTMLButtonElement>) => {
      ponteiroDoGesto.current = evento.pointerType;
      if (!onToqueLongo || evento.pointerType === "mouse") return;
      cancelarToqueLongo();
      toqueLongoDisparado.current = false;
      timerDoToque.current = setTimeout(() => {
        timerDoToque.current = null;
        toqueLongoDisparado.current = true;
        onToqueLongo(conversation.id);
      }, 450);
    },
    [onToqueLongo, conversation.id, cancelarToqueLongo],
  );


  /**
   * Quem manda, pela MESMA regra do cabeçalho.
   *
   * `status === 'ai_handling'` era um proxy ruim e foi medido: o único escritor
   * desse status em produção é o botão "Devolver ao automático", então o ícone de
   * robô aparecia só em conversa que já tinha sido escalada E devolvida — nunca
   * na que o automático atendeu do começo ao fim, que é a maioria.
   */
  const { comando } = comandoDaConversa({
    status: conversation.status,
    assigned_to_user_id: conversation.assigned_to_user_id,
    assigned_to_user_name: conversation.assigned_to_user_name ?? null,
    assignee_kind: conversation.assignee_kind ?? null,
    bot_silenced_until: conversation.bot_silenced_until ?? null,
    last_handoff_reason: conversation.last_handoff_reason ?? null,
    force_human: c?.force_human ?? null,
    is_blocked: c?.is_blocked ?? null,
    is_group: conversation.is_group ?? false,
    automaticoDaOrg,
  });
  const isAi = comando.quem === "automatico";
  const dot = COR_DO_COMANDO[comando.quem] ?? COR_DO_COMANDO.ninguem;
  // A cor sozinha não se explica: quem não decorou a tabela perguntava o que
  // cada bolinha queria dizer. A palavra é a de ROTULO_DO_COMANDO, o rótulo que
  // o produto já define para cada estado, no passar do mouse e no leitor de
  // tela — antes ela era `aria-hidden`.
  //
  // Encerrada vence `humano` só na PALAVRA. Fechar não solta o dono
  // (`fn_service_status`), e `comandoDaConversa` segue dizendo `humano` para
  // nomear quem atendeu — a cor acompanha isso e fica como estava. Mas escrever
  // "Em atendimento" numa conversa fechada afirmaria no presente um atendimento
  // que acabou.
  const rotuloDoComando = t(
    STATUS_ENCERRADOS.has(conversation.status)
      ? ROTULO_DO_COMANDO.encerrada
      : (ROTULO_DO_COMANDO[comando.quem] ?? ROTULO_DO_COMANDO.ninguem),
  );

  // QUEM MANDA ESTA CONVERSA — o número DA EMPRESA por onde ela chegou, não o
  // do cliente. Com dois canais é o que decide o tom da resposta e qual número
  // a pessoa vê respondendo.
  //
  // #2383: quando o canal tem nome ou número, o texto é o MESMO do card da tela
  // de canais (`/app/connections`), com o nome amigável na frente — antes o
  // número vencia o nome, e um canal chamado "Peças" saía na lista como o
  // número cru. Sem canal associado (grupo, conversa sem sessão, não-WA) e sem
  // nome E sem número o badge continua não existindo, como estava.
  const canal = conversation.channel_sessions ?? null;
  const rotuloCanal = rotuloDoCanalDaConversa(canal, t);

  /**
   * A CONVERSA MARCADA COMO EXEMPLO PARA O AGENTE (#3006).
   *
   * `usable_for_rag` é a coluna que a rota `usable-for-rag` liga; quem a traz
   * para cá é o `SELECT_COLS` da lista. Os dois rótulos são literais `t()`
   * separados — a cerca de espanhol cobra chave por chave, e uma escolha
   * ternária dentro do `t()` ficaria invisível para ela.
   */
  const exemploMarcado = Boolean(conversation.usable_for_rag);
  const rotuloExemplo = exemploMarcado
    ? t("Deixar de usar como exemplo")
    : t("Usar como exemplo para a IA");

  const temSelos =
    visibleTags.length > 0 ||
    exemploMarcado ||
    (mostrarAtendente && comando.quem === "humano") ||
    (mostrarCanal && rotuloCanal != null) ||
    Boolean(c?.is_blocked) ||
    Boolean(c?.is_anonymized);

  const [menuEm, setMenuEm] = useState<{ x: number; y: number } | null>(null);
  /**
   * O último ponteiro que tocou a linha. No celular o toque longo também dispara
   * `contextmenu`; com o toque longo ligado, quem responde ao dedo é a seleção
   * (#5589), não o menu de leitura (#5869) — como no oficial.
   */
  const ultimoPonteiro = useRef("mouse");

  return (
    <div
      data-rd-chat={rd("linha")}
      className={cn(
        // `group/linha`: no visual antigo a caixa de seleção só aparece com o
        // ponteiro sobre o cartão, foco de teclado dentro dele, ou marcada
        // (#5472). No v2 isso é do CSS (`data-rd-selecao`).
        "relative flex w-full items-start border-b border-border/70",
        !rd("linha") && "group/linha",
        selecionado && "bg-accent-soft",
      )}
      onPointerDownCapture={(e) => {
        ultimoPonteiro.current = e.pointerType;
      }}
      onContextMenu={
        onMarcarLeitura
          ? (e) => {
              if (onToqueLongo && ultimoPonteiro.current === "touch") return;
              e.preventDefault();
              const caixa = e.currentTarget.getBoundingClientRect();
              setMenuEm({ x: e.clientX - caixa.left, y: e.clientY - caixa.top });
            }
          : undefined
      }
    >
      {onMarcarLeitura && menuEm && (
        <DropdownMenu open onOpenChange={(aberto) => !aberto && setMenuEm(null)}>
          {/* Âncora sem tamanho no ponto do clique: o menu nasce onde o mouse está. */}
          <DropdownMenuTrigger asChild>
            <span
              aria-hidden
              className="pointer-events-none absolute h-0 w-0"
              style={{ left: menuEm.x, top: menuEm.y }}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" onCloseAutoFocus={(e) => e.preventDefault()}>
            <DropdownMenuItem onSelect={() => onMarcarLeitura(conversation.id, unread === 0)}>
              {unread === 0 ? t("Marcar como não lida") : t("Marcar como lida")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {/*
        A CAIXA DE SELEÇÃO (#2484, F1) — fora do botão da linha, de propósito:
        controle interativo dentro de `<button>` é HTML inválido, e o clique na
        caixa NÃO pode abrir a conversa. Marcar e abrir são gestos diferentes.
      */}
      {onAlternarSelecao && (
        <button
          type="button"
          role="checkbox"
          aria-checked={selecionado}
          aria-label={t("Selecionar conversa")}
          title={t("Selecionar conversa")}
          data-testid={`selecao-em-lote-${conversation.id}`}
          data-rd-chat={rd("caixa-linha")}
          onClick={() => onAlternarSelecao(conversation.id)}
          className={cn(
            "mt-3 ml-2 flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border transition-colors",
            // SÓ AO PASSAR O PONTEIRO (#5472), no visual antigo. Saídas para
            // não esconder função de ninguém: foco de teclado, toque
            // (`md:pointer-coarse`: só o tablet — no celular quem liga a seleção é o toque
            // longo no cartão, #5589) e seleção em curso.
            // `opacity` e não `hidden`: o Tab continua chegando nela.
            !rd("caixa-linha") &&
              "opacity-0 transition-[opacity,background-color] group-hover/linha:opacity-100 focus-visible:opacity-100 md:pointer-coarse:opacity-100 group-data-[selecionando]/lista:opacity-100",
            !rd("caixa-linha") && selecionado && "opacity-100",
            "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent",
            selecionado
              ? "border-accent bg-accent text-accent-foreground"
              : "border-muted-foreground bg-background hover:bg-surface-elevated",
          )}
        >
          {selecionado && <Check size={12} weight="bold" aria-hidden />}
        </button>
      )}
      <button
        type="button"
        data-conversation-id={conversation.id}
        data-rd-chat={rd("item")}
        onClick={() => {
          // O clique que fecha um toque longo não abre (#5589): marcar e abrir
          // são gestos diferentes.
          const ponteiro = ponteiroDoGesto.current;
          ponteiroDoGesto.current = null;
          if (toqueLongoDisparado.current) {
            toqueLongoDisparado.current = false;
            return;
          }
          // Com seleção em curso, o toque curto alterna a marca e não abre. Só o
          // toque: sem `pointerdown` (teclado) ou com mouse, abre como sempre.
          if (emModoSelecao && onAlternarSelecao && ponteiro !== null && ponteiro !== "mouse") {
            onAlternarSelecao(conversation.id);
            return;
          }
          onSelect(conversation.id);
        }}
        onPointerDown={iniciarToqueLongo}
        onPointerUp={cancelarToqueLongo}
        onPointerLeave={cancelarToqueLongo}
        onPointerCancel={cancelarToqueLongo}
        className={cn(
          "group relative flex min-w-0 flex-1 items-start gap-3 px-3 text-left transition-colors hover:bg-surface-elevated",
          "focus-visible:outline-hidden focus-visible:bg-surface-elevated",
          // Cartão mais baixo só no visual antigo; no v2 o espaçamento é do CSS.
          rd("item") ? "py-2.5" : "py-2",
          // `accent-soft`, e não um degrau fixo da rampa: os degraus têm o MESMO
          // hex nos dois temas, e o `accent-50` (quase branco) no escuro deixava o
          // nome — `text-text`, claro no escuro — branco sobre branco.
          // Marcada no lote, quem pinta é o wrapper: no escuro o `accent-soft` é
          // translúcido, e pintar os dois o somava (prévia a 3,2:1). O botão fica
          // transparente também no hover/foco, senão o cinza do hover cobria só ele
          // e a linha ficava em dois tons; o foco vira anel, como o da caixa.
          isSelected &&
            (selecionado
              ? "hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              : "bg-accent-soft hover:bg-accent-soft"),
        )}
        aria-current={isSelected ? "true" : undefined}
      >
      {isSelected && (
        <span data-rd-chat={rd("marca-aberta")} className="absolute inset-y-0 left-0 w-0.5 bg-accent" aria-hidden />
      )}
      <div className="relative shrink-0">
        <Avatar
          className="h-10 w-10"
          data-rd-chat={rd("avatar")}
          data-rd-cor={rd("avatar") && corDoAvatar(c?.id ?? conversation.id)}
        >
          {/* Só monta a <img> quando existe arquivo: sem isso o browser pediria
              a rota para TODO contato da lista e levaria 404 em cada um sem
              foto — que é a maioria. O AvatarFallback do Radix já cobre o caso
              de a imagem não carregar, então as iniciais nunca somem. */}
          {c?.avatar_storage_path && !c?.is_anonymized ? (
            <AvatarImage
              src={`/api/v1/contacts/${c.id}/avatar`}
              alt=""
              className="object-cover"
            />
          ) : null}
          <AvatarFallback className="bg-surface-elevated text-xs font-medium text-text-muted">
            {initials(displayName, phoneFallback)}
          </AvatarFallback>
        </Avatar>
        <span
          className={cn(
            "absolute -bottom-0.5 -left-0.5 h-3 w-3 rounded-full border-2 border-background",
            dot,
          )}
          data-rd-chat={rd("ponto")}
          role="img"
          aria-label={rotuloDoComando}
          title={rotuloDoComando}
        />
        <ChannelLogo channel={canal} size={16} className="absolute -bottom-1 -right-1 rounded-md bg-background ring-2 ring-background" />
      </div>

      <div className="min-w-0 flex-1" data-rd-chat={rd("item-corpo")}>
        {naFila && (
          <div className="mb-1 flex items-center gap-1.5" data-rd-chat={rd("fila")}>
            {queuePosition !== undefined && (
              <span
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-soft px-1 text-2xs font-medium tabular-nums text-accent"
                aria-label={`${t("Posição")} ${queuePosition} ${t("na fila")}`}
              >
                {queuePosition}º
              </span>
            )}
            <span
              className="text-xs text-text-muted"
              title={t("Desde quando o cliente espera resposta")}
            >
              {waitingLabel(conversation, t, localeDaData, agora)}
            </span>
          </div>
        )}
        <div className="flex items-baseline justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              data-rd-chat={rd("nome")}
              className={cn(
                "truncate text-sm",
                unread > 0 ? "font-semibold text-text" : "font-medium text-text",
                c?.is_anonymized && "font-normal italic text-text-muted",
              )}
            >
              {destacarNome && termoDaBusca
                ? partesDoNome(displayName, termoDaBusca).map((parte, indice) =>
                    parte.casa ? (
                      <strong key={indice} data-rd-chat={rd("busca-destaque")} className="font-semibold">
                        {parte.texto}
                      </strong>
                    ) : (
                      <span key={indice}>{parte.texto}</span>
                    ),
                  )
                : displayName}
            </span>
            {/*
              A ETIQUETA "GRUPO", ao lado do nome.
              `conversations.is_group` já chega no SELECT do handler (schema
              original) — sem este selo, a lista não distingue um grupo de uma
              conversa individual até abrir a conversa e ver vários remetentes
              na mesma linha do tempo (ver `MessageBubble`, que mostra QUEM
              mandou cada mensagem dentro do grupo).
            */}
            {conversation.is_group && (
              <Badge variant="secondary" className="h-5 shrink-0 px-1.5 text-xs">
                {t("Grupo")}
              </Badge>
            )}
          </span>
          <span data-rd-chat={rd("hora")} className="shrink-0 text-xs tabular-nums text-text-muted">
            {time}
          </span>
        </div>

        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p
            data-rd-chat={rd("previa")}
            className={cn(
              "min-w-0 truncate text-sm",
              // Na aberta, `text-text`: `text-muted` sobre o `accent-soft` do
              // escuro dá 4,2:1, abaixo do AA (medido em selecionada-legivel-no-escuro.test).
              unread > 0 || isSelected ? "text-text" : "text-text-muted",
            )}
          >
            {isAi && mostrarAutomatico ? (
              <Robot size={12} weight="duotone" className="mr-1 inline align-[-2px]" aria-hidden />
            ) : null}
            {truncated}
          </p>
          {unread > 0 && (
            <span data-rd-chat={rd("nao-lidas")} className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-accent px-1.5 text-2xs font-semibold tabular-nums text-accent-foreground">
              {unread}
            </span>
          )}
        </div>

        {/* ─── POR QUE ESTA LINHA APARECEU (#1355) ──────────────────────────
            A busca do Inbox passou a casar o TEXTO das mensagens, e um resultado
            que só mostra o nome do cliente obriga a abrir o tique para descobrir
            o motivo — o mesmo rolar de antes, só que depois do clique. Aqui vai o
            trecho da mensagem que casou, com a palavra em destaque.

            Vem DEPOIS da prévia de propósito: a prévia continua sendo "o que
            chegou por último", e o trecho é "onde o termo está" — são respostas
            diferentes, e esconder a primeira para mostrar a segunda faria a linha
            mentir sobre o estado da conversa.

            O rótulo mora na PRÓPRIA linha, fora do `line-clamp-2`: na coluna de
            272 px (xl) ele sozinho ocupa quase uma linha, e dentro do clamp
            empurrava o termo para a 3ª linha, cortada. */}
        {conversation.busca_em_mensagem?.trecho ? (
          <div data-rd-chat={rd("trecho-busca")}>
            <span
              data-rd-chat={rd("trecho-busca-rotulo")}
              className="mt-0.5 block truncate text-xs font-medium text-accent"
            >
              {t("Encontrado em {data}").replace(
                "{data}",
                diaCurto(conversation.busca_em_mensagem.sent_at, agora, tagDeIdioma),
              )}
            </span>
            <p
              data-testid={`trecho-da-busca-${conversation.id}`}
              data-rd-chat={rd("trecho-busca-texto")}
              className="line-clamp-2 text-xs leading-snug text-text-muted"
            >
              {partesDoTrecho(conversation.busca_em_mensagem.trecho, termoDaBusca).map(
                (parte, indice) =>
                  parte.casa ? (
                    // No redesign o destaque é `<mark>` com o tom suave do tema
                    // (CSS do v2); no visual antigo segue o negrito do oficial.
                    rd("trecho-busca") ? (
                      <mark key={indice}>{parte.texto}</mark>
                    ) : (
                      <strong key={indice} className="font-semibold text-text">
                        {parte.texto}
                      </strong>
                    )
                  ) : (
                    <span key={indice}>{parte.texto}</span>
                  ),
              )}
            </p>
          </div>
        ) : null}

        {temSelos && (
          <div data-rd-chat={rd("selos")} className="mt-1.5 flex flex-wrap items-center gap-1">
            {/* A CONEXÃO VEM PRIMEIRO (decisão de 17/11): diz por qual número a
                conversa entrou, e a faixa de etiquetas corta do fim.
                #2383: `min-w-0` + `max-w` + `truncate` — o mesmo tratamento do
                badge do cabeçalho. Uma linha de badges é `flex-wrap`, então um
                nome de canal comprido ESTOURARIA a faixa para fora da coluna da
                lista (critério de aceite: layout utilizável com nomes maiores).
                O `title` devolve o texto inteiro para quem passa o mouse. */}
            {mostrarCanal && rotuloCanal && (
              <EtiquetaDaConexao
                texto={rotuloCanal}
                cor={canal?.label_color}
                title={`${t("Entrou por")} ${rotuloCanal}`}
              />
            )}
            {/* O SELO DO EXEMPLO vem ANTES das etiquetas de propósito: a faixa
                mostra no máximo 2 etiquetas e as que sobram viram "+N". Um
                estado que decide se a conversa entra na base de conhecimento
                do agente não pode ser o primeiro a ser cortado. */}
            {exemploMarcado && (
              <Badge
                variant="outline"
                data-testid="selo-exemplo-ia"
                className="h-5 gap-1 px-1.5 text-xs font-normal text-accent"
              >
                <Sparkle size={10} weight="fill" aria-hidden />
                {t("Exemplo para a IA")}
              </Badge>
            )}
            {visibleTags.map((t) => (
              <ChipDeEtiqueta key={t} tag={t} className="h-5 px-1.5 text-xs" data-rd-chat={rd("etiqueta")} />
            ))}
            {overflow > 0 && (
              <span className="text-2xs text-text-muted" title={hiddenTags.join(", ")}>+{overflow}</span>
            )}
            {mostrarAtendente && comando.quem === "humano" && (
              <OwnerBadge ownerKind="user" ownerName={comando.nome ?? t("Atendente")} compacto />
            )}
            {c?.is_blocked && (
              <Badge variant="destructive" className="h-5 px-1.5 text-xs">
                {t("Bloqueado")}
              </Badge>
            )}
            {c?.is_anonymized && (
              <Badge variant="outline" className="h-5 px-1.5 text-xs">
                {t("Anonimizado")}
              </Badge>
            )}
          </div>
        )}
      </div>
      </button>
      {/*
        O CONTROLE DE "EXEMPLO PARA A IA" (#3006) fica FORA do botão da linha,
        como a caixa de seleção logo acima e pelo mesmo motivo: controle
        interativo dentro de `<button>` é HTML inválido, e marcar não pode abrir
        a conversa. O gesto de marcar é separado do gesto de abrir.

        Fica sempre visível, e não só no hover: o defeito que esta issue
        conserta é justamente um recurso que ninguém achava. Um ícone que só
        aparece sob o cursor continuaria escondido no celular, onde não há
        hover — e o alvo de toque é maior do que o desenho sugere.

        Desmarcado usa `text-text-muted`, não `text-text-subtle`: é componente
        gráfico e precisa de 3:1 contra o fundo da linha. Medido na prova de
        tela, subtle dava 2,81:1 no escuro (#605e54 sobre #161510). Muted, no
        pior fundo de cada tema (linha selecionada, `bg-accent-soft`): 5,74:1 no
        claro (#5d594f sobre #e4ebe0) e 4,23:1 no escuro (#8e8b7f sobre #272b20).
      */}
      {onAlternarExemplo && (
        <button
          type="button"
          data-testid={`exemplo-ia-${conversation.id}`}
          aria-pressed={exemploMarcado}
          aria-label={rotuloExemplo}
          title={rotuloExemplo}
          onClick={() => onAlternarExemplo(conversation.id, !exemploMarcado)}
          className={cn(
            "mr-1 mt-2.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-sm transition-colors",
            "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent",
            exemploMarcado
              ? "text-accent hover:bg-accent-soft"
              : "text-text-muted hover:bg-surface-elevated hover:text-text",
          )}
        >
          <Sparkle size={14} weight={exemploMarcado ? "fill" : "regular"} aria-hidden />
        </button>
      )}
    </div>
  );
}
