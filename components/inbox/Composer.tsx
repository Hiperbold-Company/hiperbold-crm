"use client";
import { useT } from "@/hooks/i18n/useT";
import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ArrowRight, Note, PaperPlaneTilt, PencilSimple, Plus } from "@/lib/ui/icons";
import { Button } from "@/components/ui/button";
import { AttachMenu } from "@/components/inbox/composer/AttachMenu";
import { AttachmentPreviewDialog } from "@/components/inbox/composer/AttachmentPreviewDialog";
import { ContactPickerDialog } from "@/components/inbox/composer/ContactPickerDialog";
import { EnvioDeProdutos } from "@/components/inbox/composer/EnvioDeProdutos";
import { AudioRecorder } from "@/components/inbox/composer/AudioRecorder";
import { ReplyReviewPanel } from "@/components/inbox/composer/ReplyReviewPanel";
import { DraftReplyButton } from "@/components/inbox/composer/DraftReplyButton";
import { EmojiButton } from "@/components/inbox/composer/EmojiButton";
import { anexoLevaLegenda, indiceDaLegenda } from "@/components/inbox/media/legenda-do-anexo";
import {
  MentionMenu,
  opcoesDeMencao,
  resolverMencao,
  type OpcaoDeMencao,
} from "@/components/inbox/composer/MentionMenu";
import { resolveSlash, TemplateMenu } from "@/components/inbox/composer/TemplateMenu";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { useCreateNote } from "@/hooks/inbox/useCreateNote";
import { useGruposDeRespostas, useMessageTemplates } from "@/hooks/inbox/useMessageTemplates";
import { X } from "@/lib/ui/icons";
import { toast } from "sonner";
import { useSendMessage } from "@/hooks/inbox/useSendMessage";
import { useUploadMedia, type DestinoDoUpload } from "@/hooks/inbox/useUploadMedia";
import { useRascunhoAssistido } from "@/hooks/inbox/useRascunhoAssistido";
import { imagemDoClipboard } from "@/lib/inbox/clipboard-image";
import { recusaDeAnexoGrande } from "@/lib/messaging/media/types";
import {
  entregarFalha,
  novoEnvio,
  ouvirFalhas,
  recompor,
  type EnvioFalho,
} from "@/components/inbox/composer/envios-falhos";
import {
  LARGURA_DA_FRASE_AGENDADA,
  LARGURA_DA_FRASE_COMUM,
  rotuloDoPlaceholder,
  useLarguraUtilDoCampo,
} from "@/components/inbox/composer/rotulo-do-placeholder";
import {
  interpolateTemplate,
  motivoDoCuringaLiteral,
  payloadDeUso,
  type TemplateContact,
} from "@/lib/inbox/template-vars";
import {
  type AvisoDeRascunho,
  type MotivoDeRecusa,
} from "@/lib/inbox/rascunho-sugerido";
import { apiClient } from "@/lib/api/client";
import { anexosOferecidos } from "@/lib/channels/capabilities";
import { ApiError } from "@/lib/api/types";
import { avisoDaContinua } from "@/lib/channels/numero-do-atendente";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { mimeDaMidia, type MidiaDeTemplate } from "@/lib/templates/midias";
import {
  embutirMencoes,
  podarMencoes,
  podarMencoesDaEdicao,
  type MencaoEscolhida,
} from "@/lib/notifications/mentions";
import { mimeParaUpload } from "@/lib/messaging/media/upload-validation";
import { cn } from "@/lib/utils";
import { resolveSharedContact } from "@/lib/messaging/contact-card";
import { BarraDeRecursos } from "@/components/inbox/composer/BarraDeRecursos";
import { AgendarMensagemButton, SeloDeAgendamento } from "@/components/inbox/composer/AgendarMensagem";
import { PainelDeMensagens } from "@/components/inbox/composer/PainelDeMensagens";
import { Quotes } from "@/lib/ui/icons";
import { OpcoesDeEnvio } from "@/components/inbox/composer/OpcoesDeEnvio";
import { useEhMac } from "@/hooks/system/useEhMac";
import { ModeloDoAgendamento } from "@/components/inbox/composer/ModeloDoAgendamento";
import { useFusoDaOrganizacao } from "@/hooks/auth/AuthProvider";
import { useAgendarMensagem, type RepeticaoEscolhida } from "@/hooks/inbox/useMensagensAgendadas";
import { FUSO_PADRAO } from "@/lib/mensagens-agendadas/horario";
import { exigenciaAoAgendar, tipoAgendavel, type ModeloDaAgendada } from "@/lib/mensagens-agendadas/regras";
import { type Recurso } from "@/lib/inbox/recursos";
import { lerRespostaRapidaGravada } from "@/lib/inbox/resposta-rapida";
import type { Message } from "@/lib/types/messaging";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { useRedesign } from "@/lib/redesign/contexto";
import { useLayoutDaConversa } from "@/hooks/inbox/useLayoutDaConversa";
import { AZULEJO } from "@/components/inbox/composer/azulejo";

/**
 * O que o atendente deixou no campo de UMA conversa. O `InboxLayout` guarda isto
 * ao trocar de conversa e devolve ao voltar (#5588): o texto digitado para um
 * contato fica nele, e o campo do próximo abre vazio.
 */
export interface RascunhoDoComposer {
  texto: string;
  arquivos: File[];
  legenda: string | null;
  modo: "reply" | "note";
  modoDosArquivos: "reply" | "note";
  mencoes: MencaoEscolhida[];
  cursor: number;
  sugestaoUsada: boolean;
  /** O texto do modo que NÃO está aberto (ver `trocarModo`). */
  outroModo?: TextoDoModo;
}

/** O que ficou escrito em um dos modos: resposta ou nota interna. */
interface TextoDoModo {
  texto: string;
  mencoes: MencaoEscolhida[];
}

export interface ComposerHandle {
  focus: () => void;
  guardarRascunho?: () => RascunhoDoComposer;
}

/**
 * O que a tela diz quando o rascunho NÃO vale mais (issue #1611: "a conversa
 * abre sem texto e com aviso").
 *
 * Os quatro motivos são frases separadas de propósito: o atendente precisa
 * saber se o texto expirou, se alguém já usou ou se o link era de outra
 * conversa — e a única coisa que os quatro têm em comum (a conversa abriu sem
 * ele) é justamente o que ele não deve presumir sozinho.
 */
function avisoDeRascunhoIndisponivel(motivo: MotivoDeRecusa, t: (texto: string) => string): string {
  switch (motivo) {
    case "outra_conversa":
      return t("O texto sugerido pertence a outra conversa. A conversa abriu sem ele.");
    case "usado":
      return t("O texto sugerido já foi usado. A conversa abriu sem ele.");
    case "expirado":
      return t("O texto sugerido expirou. A conversa abriu sem ele.");
    case "nao_encontrado":
    default:
      return t("O texto sugerido não foi encontrado. A conversa abriu sem ele.");
  }
}

/**
 * Campo e envio descem JUNTOS quando não cabem ao lado dos ícones (tablet, visual
 * antigo). 8.25rem = campo de 80px + vão de 8 + botão de 44; o `flex-wrap` é para
 * o gravador aberto, mais largo que o botão. No redesign os dois seguem filhos
 * diretos da caixa, porque o CSS dele mira `caixa > enviar`.
 */
function CampoEEnvio({ solto, children }: { solto: boolean; children: ReactNode }) {
  if (solto) return <>{children}</>;
  return <div className="flex min-w-0 grow basis-[8.25rem] flex-wrap items-end gap-2">{children}</div>;
}

interface Props {
  conversationId: string;
  initialDraft?: string;
  rascunhoGuardado?: RascunhoDoComposer | null;
  initialMode?: "reply" | "note";
  onDraftChange?: (text: string, mode: "reply" | "note") => void;
  active?: boolean;
  disabled?: boolean;
  /** Set true when contact is blocked / anonymized — explanation shown. */
  blockedReason?: string | null;
  /**
   * Janela de 24h fechada: barra a RESPOSTA, e só ela.
   *
   * Separado de `blockedReason` porque a nota interna nunca chega ao cliente —
   * a regra da plataforma não a alcança, e barrá-la tira do atendente
   * justamente o lugar onde ele registra por que a conversa esfriou. A primeira
   * versão deste bloqueio usava `blockedReason` e levou a nota junto.
   */
  janelaFechada?: string | null;
  /**
   * A caixa travada até alguém ASSUMIR a conversa (#3012).
   *
   * Entra pela MESMA porta do bloqueio de canal (`isDisabled`), e não por um
   * segundo caminho: o que trava o campo, o envio, o anexo, o emoji, o áudio e
   * a resposta rápida é o de sempre. A diferença é a origem — não é o canal nem
   * o contato, é uma regra da organização que já vem resolvida de fora
   * (`composerBloqueadoAteAssumir`).
   *
   * Trava a caixa INTEIRA, nota interna inclusive. O corte da janela de 24h
   * separa a nota porque aquela regra é sobre o que CHEGA ao cliente; esta é
   * sobre começar o atendimento sem responsável, e uma nota escrita antes de
   * assumir organiza um atendimento que ainda não é de ninguém.
   */
  aguardandoAssumir?: boolean;
  /**
   * A mensagem que esta resposta CITA, quando o atendente escolheu responder
   * "em cima" de uma. `null` = envio solto, o caso comum.
   *
   * Vem de fora e não daqui porque quem escolhe é a lista de mensagens: o
   * composer só precisa mostrar o que foi escolhido e mandá-lo junto.
   */
  respondendo?: Pick<Message, "id" | "body" | "direction" | "type" | "metadata"> | null;
  /** Desfaz a escolha — o `x` da faixa de citação. */
  onCancelarResposta?: () => void;
  /** Nome do contato da conversa, para interpolar {{nome}}/{{primeiro_nome}} do template escolhido. */
  contactName?: string | null;
  /**
   * Rótulo do canal (`contacts.display_name`), fallback quando `contactName`
   * é vazio (issue #2744). Contato criado pela ingestão do canal ainda não tem
   * `name` gravado, e o template não podia mandar `{{nome}}` literal pro cliente.
   */
  contactDisplayName?: string | null;
  /** Contato da conversa — excluído do seletor de cartão compartilhado. */
  currentContactId?: string | null;
  /**
   * Texto sugerido por integração (issue #1611). O texto em si já vem em
   * `initialDraft` (é ele que preenche o campo); aqui vêm o AVISO de origem e o
   * `draft_id` que o consumo usa depois do clique.
   */
  rascunho?: AvisoDeRascunho | null;
  /**
   * Provider do canal da conversa. Decide QUAIS anexos e se o gravador de voz
   * aparecem (`capabilitiesOf(provider)`): o composer não oferece o que o canal
   * não envia. Ausente ou desconhecido = tudo, como era.
   */
  provider?: string | null;
  /**
   * O usuário logado (#3282). A barra de recursos lembra o recolhimento POR
   * usuário, e a chave da memória precisa do id. Vem de fora (o `InboxLayout`
   * tem o `user` do `AuthProvider`) para o compositor não ganhar uma dependência
   * de auth só por causa de uma preferência de tela.
   */
  usuarioId?: string | null;
  /**
   * Abre OUTRA conversa do mesmo contato (#3732).
   *
   * A recusa do envio pode dizer que a conversa continua em outra conversa —
   * a do número de quem está respondendo. Sem esta porta a pessoa leria a frase
   * e teria que procurar a conversa na lista; com ela, a caixa de resposta trava
   * e o botão leva direto para lá.
   */
  onAbrirConversa?: (id: string) => void;
  /**
   * Última mensagem do cliente (migration 1017): mede a janela de 24h NO
   * HORÁRIO escolhido para a mensagem agendada, com a MESMA régua da tela.
   */
  lastInboundAt?: string | null;
  /**
   * `janelaFechada` veio SÓ da janela de 24h (e não de permissão ou de conexão).
   * Aí agendar continua possível: o texto sai se o cliente escrever antes, e o
   * modelo escolhido sai se não escrever. Os outros bloqueios valem para o
   * agendamento também.
   */
  janelaSoDe24h?: boolean;
  /**
   * A conexão da conversa (painel de mensagens, 17/11/2026): a organização pode
   * ter várias contas oficiais, e os modelos são de cada uma.
   */
  channelSessionId?: string | null;
  /** Gerente para cima: compartilha resposta rápida e cria modelo no painel. */
  podeGerenciarMensagens?: boolean;
  /** A organização assina as mensagens dos atendentes: oferece "Enviar sem assinatura". */
  assinaHumanos?: boolean;
}

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  {
    conversationId,
    initialDraft = "",
    rascunhoGuardado,
    initialMode = "reply",
    active = true,
    onDraftChange,
    disabled,
    blockedReason,
    janelaFechada,
    aguardandoAssumir = false,
    contactName,
    contactDisplayName,
    currentContactId,
    respondendo,
    onCancelarResposta,
    rascunho = null,
    provider = null,
    usuarioId = null,
    onAbrirConversa,
    lastInboundAt = null,
    janelaSoDe24h = false,
    channelSessionId = null,
    podeGerenciarMensagens = false,
    assinaHumanos = false,
  },
  ref,
) {
  const t = useT();
  const rd = useMarcaDoChat();
  const redesignLigado = useRedesign();
  /** O painel de mensagens (botão de aspas): respostas rápidas e modelos. */
  const [painelAberto, setPainelAberto] = useState(false);
  /**
   * CELULAR (abaixo de `md`): o campo é UMA linha, com o "+", o campo e o
   * microfone ou o Enviar. O resto mora na área que o "+" abre logo abaixo.
   */
  /** Do toque no microfone até a gravação sair ou ser descartada. */
  const [gravando, setGravando] = useState(false);
  /** O seletor de arquivo do aparelho está por cima da página. */
  const [seletorAberto, setSeletorAberto] = useState(false);
  const celular = useLayoutDaConversa(gravando || seletorAberto);
  const [maisAberto, setMaisAberto] = useState(false);
  const botaoMaisRef = useRef<HTMLButtonElement>(null);
  const botaoDoPainelRef = useRef<HTMLButtonElement>(null);
  function fecharPainel() {
    setPainelAberto(false);
    requestAnimationFrame(() => (celular ? botaoMaisRef : botaoDoPainelRef).current?.focus());
  }
  const anexos = anexosOferecidos(provider);
  const ofereceAnexo = anexos.imagem || anexos.video || anexos.documento || anexos.contato;
  const [text, setTextoNaTela] = useState(rascunhoGuardado?.texto ?? initialDraft);
  /**
   * Espelho SÍNCRONO do campo: várias falhas podem chegar antes de o React
   * redesenhar, e a restauração precisa do texto que já vale.
   */
  const textoAtual = useRef(text);
  const setText = useCallback((valor: string | ((atual: string) => string)) => {
    textoAtual.current = typeof valor === "function" ? valor(textoAtual.current) : valor;
    setTextoNaTela(textoAtual.current);
  }, []);
  // O aviso some no primeiro ENVIO: depois do clique o rascunho foi usado, e
  // deixar a faixa prometendo texto que já saiu seria mentira de tela.
  const [rascunhoUsado, setRascunhoUsado] = useState(rascunhoGuardado?.sugestaoUsada ?? false);
  /**
   * A FILA de anexos (#2526): o "+" escolhe uma, a resposta rápida traz as
   * várias que o operador carregou no template. Uma lista e não um arquivo é o
   * que permite o preview das duas antes de qualquer byte sair.
   *
   * É a MESMA fila que recebe a mídia de um recurso da barra (#2833): o clique
   * do recurso passa pelo `applyTemplate`, e imagem e áudio entram aqui — com
   * prévia e retry — em vez de um caminho próprio que perdia a imagem.
   */
  const [pendingFiles, setPendingFiles] = useState<File[]>(rascunhoGuardado?.arquivos ?? []);
  /**
   * O ARRASTE DE ARQUIVO POR CIMA DO COMPOSITOR (#3708) — o realce, e o
   * CONTADOR que o sustenta.
   *
   * `arrastandoArquivo` é o que desenha. `arrasteEmCurso` existe porque
   * `dragenter`/`dragleave` disparam também ao passar sobre os FILHOS (o campo,
   * os botões, a faixa de citação): com um booleano solto, cada filho sob o
   * ponteiro apagava o realce e ele piscava o caminho inteiro — o mesmo defeito
   * que o campo de arquivo do card do funil tem hoje. Contar entradas e saídas
   * deixa o realce aceso enquanto o ponteiro estiver dentro, e só apaga quando o
   * contador volta a zero.
   *
   * `useRef` e não estado: o contador não desenha nada. Quem desenha é o
   * booleano, e um contador em estado re-renderizaria a cada filho atravessado.
   */
  const [arrastandoArquivo, setArrastandoArquivo] = useState(false);
  const arrasteEmCurso = useRef(0);
  /**
   * O texto da resposta rápida escolhida, guardado como LEGENDA.
   *
   * `null` no caminho do "+", onde a legenda nasce vazia; com o corpo
   * interpolado quando a escolha veio de um template com imagem — o texto não
   * pode estar nos dois lugares (campo E legenda), senão a mensagem sairia
   * duplicada.
   */
  const [legendaInicial, setLegendaInicial] = useState<string | null>(rascunhoGuardado?.legenda ?? null);
  /**
   * O modo em que o arquivo foi ESCOLHIDO, congelado na escolha — e não o modo
   * em que o diálogo está aberto agora.
   *
   * Sem isto, um anexo escolhido em "Nota interna" que o operador troque para
   * "Responder" antes de clicar Enviar sairia pela rota de MENSAGEM: o arquivo
   * subiria em `whatsapp-media` e iria para o cliente. É exatamente o defeito
   * que a F3 da #1863 existe para não ter — e um dropdown de dois botões não
   * pode ser a única coisa entre um print interno e o celular da pessoa.
   */
  const [pendingEm, setPendingEm] = useState<"reply" | "note">(rascunhoGuardado?.modoDosArquivos ?? "reply");
  const [contactPickerOpen, setContactPickerOpen] = useState(false);
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [mode, setMode] = useState<"reply" | "note">(rascunhoGuardado?.modo ?? initialMode);
  /**
   * CADA MODO GUARDA O PRÓPRIO TEXTO, em qualquer largura. Levar o texto junto na
   * troca deixaria a nota interna pronta para ser enviada ao cliente. O texto do
   * modo fechado nunca some calado: `avisoDoOutroModo` diz que ele existe. `modoAtual` é o espelho síncrono de `mode`, pelo mesmo
   * motivo de `textoAtual`: duas falhas podem chegar antes de o React redesenhar.
   */
  const modoAtual = useRef(mode);
  const outroModo = useRef<{ conversationId: string; guardado: TextoDoModo | undefined }>({
    conversationId,
    guardado: rascunhoGuardado?.outroModo,
  });
  /** O espelho de `outroModo` que a tela lê. */
  const [outroNaTela, setOutroNaTela] = useState({ conversationId, texto: rascunhoGuardado?.outroModo?.texto ?? "" });
  function guardarOutroModo(guardado: TextoDoModo) {
    outroModo.current = { conversationId, guardado };
    setOutroNaTela({ conversationId, texto: guardado.texto });
  }
  const temTextoNoOutroModo = outroNaTela.conversationId === conversationId && outroNaTela.texto.trim() !== "";
  /** O texto do modo fechado, só se for desta conversa. */
  const lerOutroModo = () =>
    outroModo.current.conversationId === conversationId ? outroModo.current.guardado : undefined;
  /**
   * Menção de atendente (#2372) — e o motivo de ser quatro estados.
   *
   * `caret` porque o gatilho `@` é relativo à POSIÇÃO do cursor, não ao fim do
   * texto: `@` no meio da frase tem de abrir a lista ali, e a inserção troca
   * o trecho dali pra frente.
   *
   * `mencoes` é o que foi ESCOLHIDO na lista. O campo mostra o nome
   * (`@Ana Lima`); o id entra só quando o corpo sai da tela (`embutirMencoes`),
   * porque ninguém lê `@[Ana Lima](mencao:2f9c…)` enquanto escreve.
   *
   * A lista é DERIVADA do campo, não um histórico do que já foi clicado
   * (#2463): cada escolha guarda a posição em que foi escrita, e a primeira
   * edição à mão que apagar aquele `@Nome` tira a pessoa da lista
   * (`podarMencoesDaEdicao`). Quem apagou o trecho não avisa mais ninguém.
   *
   * `mencaoDispensada` (Esc) e `mencaoIndice` (setas) são o mesmo desenho do
   * slash-menu de sempre, para os dois menus não disputarem a mesma tecla.
   */
  const [caret, setCaret] = useState(rascunhoGuardado?.cursor ?? initialDraft.length);
  const [mencoes, setMencoes] = useState<MencaoEscolhida[]>(rascunhoGuardado?.mencoes ?? []);
  const [mencaoDispensada, setMencaoDispensada] = useState(false);
  const [mencaoIndice, setMencaoIndice] = useState(0);
  /**
   * A CONVERSA QUE CONTINUA (#3732) — a recusa do envio com destino.
   *
   * Guarda a conversa em que a recusa aconteceu junto com o aviso: o compositor
   * NÃO é remontado ao trocar de conversa sem rascunho (a `key` do
   * `InboxLayout`), e um aviso da conversa anterior travaria a caixa da
   * seguinte. Com o id aqui, a faixa só vale para a conversa que a produziu.
   */
  const [continua, setContinua] = useState<{
    conversationId: string;
    conversaId: string;
    modelo: string;
    nome: string | null;
  } | null>(null);
  const continuaAqui = continua?.conversationId === conversationId ? continua : null;
  /**
   * O AGENDAMENTO (migration 1017): o horário escolhido no calendário e, quando
   * a janela de 24h estará fechada nele, o modelo. Guardado com a conversa pelo
   * mesmo motivo do `continua` acima: o compositor não é remontado ao trocar de
   * conversa, e o horário de uma não pode valer para a outra.
   */
  const [agenda, setAgenda] = useState<{
    conversationId: string;
    quando: Date;
    /** A repetição escolhida (migration 1056). Ausente = envio único. */
    repeticao?: RepeticaoEscolhida | null;
  } | null>(null);
  const [modeloAgendado, setModeloAgendado] = useState<ModeloDaAgendada | null>(null);
  /** "Enviar sem assinatura" escolhido pelo menu "+": vale para o próximo envio. */
  const [semAssinaturaArmada, setSemAssinaturaArmada] = useState(false);
  const ehMac = useEhMac();
  const agendaAqui = agenda?.conversationId === conversationId ? agenda : null;
  /**
   * TROCAR DE CONVERSA ZERA o painel de mensagens e o agendamento. O compositor
   * não é remontado na troca (a `key` do `InboxLayout` é fixa sem rascunho), e o
   * modelo escolhido na conversa A não pode sair na B. Ajuste de estado durante
   * o render (o padrão do React para "resetar quando a prop muda"), sem efeito.
   */
  const [conversaDoEstado, setConversaDoEstado] = useState(conversationId);
  if (conversaDoEstado !== conversationId) {
    setConversaDoEstado(conversationId);
    setPainelAberto(false);
    setAgenda(null);
    setModeloAgendado(null);
    setSemAssinaturaArmada(false);
    setMaisAberto(false);
  }
  const fusoDaOrganizacao = useFusoDaOrganizacao() ?? FUSO_PADRAO;
  const agendar = useAgendarMensagem();
  useEffect(() => {
    onDraftChange?.(text, mode);
  }, [text, mode, onDraftChange]);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  // O campo também vai para o estado: a medida do rótulo refaz quando ele remonta.
  const [campo, setCampo] = useState<HTMLTextAreaElement | null>(null);
  const amarrarCampo = useCallback((no: HTMLTextAreaElement | null) => {
    taRef.current = no;
    setCampo(no);
  }, []);
  const larguraUtilDoCampo = useLarguraUtilDoCampo(campo);
  /**
   * Os callbacks de um envio rodam mesmo depois que este compositor saiu da tela
   * (ver `useCallbacksPorEnvio`): o que mexe no pai ou segue enviando confere.
   */
  const montado = useRef(true);
  const citacaoAtual = useRef(respondendo);
  const agendaAtual = useRef(agendaAqui);
  useLayoutEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    citacaoAtual.current = respondendo;
    modoAtual.current = mode;
    agendaAtual.current = agendaAqui;
  });
  /** Devolve ao campo o texto de um envio que falhou. */
  const receberFalha = useRef<(falha: EnvioFalho) => void>(() => {});
  useLayoutEffect(() => {
    receberFalha.current = (falha) => {
      const outro = falha.nota !== (modoAtual.current === "note") ? lerOutroModo() : null;
      if (outro !== null && (!falha.nota || gravando)) {
        // A resposta falhou enquanto a pessoa escreve uma nota: volta para o
        // texto da RESPOSTA, que reaparece quando ela sair da nota. Gravando, a
        // nota que falhou também espera ali: abri-la tiraria o gravador da tela.
        const volta = recompor(conversationId, outro?.texto ?? "", falha);
        guardarOutroModo({
          texto: volta.texto,
          mencoes: falha.nota
            ? podarMencoes(volta.texto, [...volta.mencoes, ...(outro?.mencoes ?? [])])
            : (outro?.mencoes ?? []),
        });
        if (falha.semAssinatura) setSemAssinaturaArmada(true);
        const { agenda: horario } = falha;
        if (horario) setAgenda((a) => (a?.conversationId === conversationId ? a : { conversationId, ...horario }));
        return;
      }
      let base = textoAtual.current;
      if (outro !== null) {
        // A nota falhou com a resposta aberta: a resposta em curso fica guardada
        // e o campo passa para a nota, sem misturar os dois textos.
        guardarOutroModo({ texto: base, mencoes: [] });
        base = outro?.texto ?? "";
        modoAtual.current = "note";
      }
      const volta = recompor(conversationId, base, falha);
      setText(volta.texto);
      if (falha.nota) {
        // Texto de nota interna nunca volta para o campo que fala com o cliente.
        setMode("note");
        setMencoes((atual) =>
          podarMencoes(volta.texto, [
            ...volta.mencoes,
            ...(outro?.mencoes ?? atual).filter((m) => !volta.mencoesAnteriores.includes(m)),
          ]),
        );
      }
      // Sem isto o "Enviar" de novo mandaria o cupom com o nome na frente.
      if (falha.semAssinatura) setSemAssinaturaArmada(true);
      // Um agendamento volta com o horário: sem ele o Enter mandaria na hora.
      const { agenda: horario } = falha;
      if (horario) setAgenda((a) => (a?.conversationId === conversationId ? a : { conversationId, ...horario }));
      requestAnimationFrame(() => autoresize());
    };
  });
  useLayoutEffect(
    () => ouvirFalhas(conversationId, (falha) => receberFalha.current(falha)),
    [conversationId],
  );
  const send = useSendMessage();
  const upload = useUploadMedia();
  const [erroDoAnexoAgendado, setErroDoAnexoAgendado] = useState(false);
  const createNote = useCreateNote();
  const templates = useMessageTemplates();
  // Os GRUPOS (#3245) — vazio é o caso de quem nunca criou grupo, e aí a barra
  // e o slash-menu são exatamente os de antes.
  const grupos = useGruposDeRespostas();
  const slash = resolveSlash(text);
  // O Esc/escolha vale só para o `/` em curso: saiu do `/` por QUALQUER caminho
  // (digitado ou escrito pelo `applyTemplate`, inclusive o clique da barra com o
  // campo vazio), o próximo `/` volta a abrir o menu.
  if (menuDismissed && !slash.open) setMenuDismissed(false);
  const menuOpen = mode === "reply" && slash.open && !menuDismissed;

  /**
   * QUAL DAS DUAS FORMAS DA ASSISTÊNCIA APARECE (issue #3027).
   *
   * O `ReplyReviewPanel` era montado SEMPRE em modo resposta — com borda, título
   * "Assistência do agente" e o botão "Sugerir resposta" —, mesmo sem sugestão
   * nenhuma, e comia 2-3 linhas do histórico da conversa em tela de notebook.
   *
   * O sinal de "há sugestão" é o MESMO que o painel já usava para escolher o
   * texto (`sugestaoParaMostrar`): a consulta é uma só, com uma chave só, lida
   * pelos dois (ver `hooks/inbox/useRascunhoAssistido.ts`). Não há um segundo
   * estado para divergir do primeiro.
   *
   * `mode === "reply"`: em nota o compositor não oferece sugestão de resposta, e
   * a consulta nem sai.
   *
   * `!blockedReason`: compositor bloqueado (suporte somente leitura, papel sem
   * escrita) devolve só o aviso, lá embaixo — e antes o painel, que fazia esta
   * consulta, nem chegava a montar. Com a consulta aqui em cima ela sairia mesmo
   * assim, a cada 4s, e o `GET` exige papel `agent`: 403 em loop para quem só lê.
   */
  const { sugestao, invalidar } = useRascunhoAssistido(
    conversationId,
    mode === "reply" && !blockedReason,
  );

  /**
   * O contato da conversa, do jeito que a interpolação e o gate do curinga
   * (#2744) precisam: o `name` do CRM e o `display_name` do canal. Um objeto,
   * um lugar — o `applyTemplate` e a trava leem da MESMA fonte.
   */
  const contato: TemplateContact = {
    name: contactName ?? null,
    displayName: contactDisplayName ?? null,
  };

  // SÓ em nota: a menção é assunto interno, e uma menção no campo de resposta
  // sairia para o cliente como texto solto. A query roda enquanto a lista está
  // aberta — fechou o `@`, não há porque ir buscar os atendentes.
  const gatilho = mode === "note" && !mencaoDispensada ? resolverMencao(text, caret) : null;
  const membros = useAssignableMembers(gatilho !== null);
  const opcoes = gatilho ? opcoesDeMencao(membros.data ?? [], gatilho.query, t) : [];
  const mencaoAberta = gatilho !== null;
  const opcaoAtual = opcoes[mencaoIndice] ?? opcoes[0];

  useImperativeHandle(ref, () => ({
    focus: () => taRef.current?.focus(),
    guardarRascunho: () => ({
      texto: text,
      arquivos: pendingFiles,
      legenda: legendaInicial,
      modo: mode,
      modoDosArquivos: pendingEm,
      mencoes,
      cursor: caret,
      sugestaoUsada: rascunhoUsado,
      outroModo: lerOutroModo(),
    }),
  }));

  // send/createNote fora do disable: o texto some na hora do envio; travar o campo
  // até a API voltar impedia digitar a próxima mensagem com o campo ainda cheio.
  // `aguardandoAssumir` (#3012) entra AQUI, no mesmo lugar: um termo a mais na
  // trava de sempre, nunca um desabilitar paralelo que pudesse divergir dela.
  const isDisabled =
    disabled || !!blockedReason || upload.isPending || aguardandoAssumir || continuaAqui !== null;
  // A janela só alcança o que SAI. Em modo nota o composer segue liberado: a
  // nota interna nunca chega ao cliente, e é onde o atendente registra por que
  // a conversa esfriou — barrá-la tira exatamente o que ainda dá para fazer.
  //
  // Agendando com a janela de 24h fechada, o campo LIBERA: o texto é para quando
  // o cliente escrever, e o modelo escolhido cobre o caso de ele não escrever.
  // Só a janela de 24h: permissão e conexão continuam barrando (`janelaSoDe24h`).
  const agendando = mode === "reply" && agendaAqui !== null;
  const ofereceSemAssinatura = assinaHumanos && mode === "reply" && !agendando;
  const armadaAqui = ofereceSemAssinatura && semAssinaturaArmada;
  const respostaBarrada =
    isDisabled || (mode === "reply" && !!janelaFechada && !(agendando && janelaSoDe24h));
  const exigenciaDoAgendamento = agendaAqui
    ? exigenciaAoAgendar(provider, lastInboundAt, agendaAqui.quando)
    : null;
  const faltaModeloNoAgendamento =
    agendando && exigenciaDoAgendamento?.tipo === "modelo_obrigatorio" && modeloAgendado === null;
  /** O calendário segue o que trava a resposta, menos a janela de 24h (ver acima). */
  const calendarioBarrado = isDisabled || (!!janelaFechada && !janelaSoDe24h);
  function tirarAgendamento() {
    setAgenda(null);
    setModeloAgendado(null);
  }

  /**
   * O QUE O DROP ACEITA — a MESMA guarda do Ctrl+V e do botão de anexar (#3708).
   *
   * `respostaBarrada` é o `disabled` do `AttachMenu` e a primeira condição do
   * `onPaste`; `pendingFiles.length > 0` é a outra — a colagem também recusa
   * enquanto a prévia está aberta, porque um segundo anexo substituiria em
   * silêncio o que o operador já escolheu. Um `drop` com regra própria seria a
   * forma mais fácil de furar o bloqueio até assumir (#3012): o botão
   * `disabled` não impede um arquivo de ser solto em cima do compositor.
   */
  const aceitaArquivoArrastado = !respostaBarrada && pendingFiles.length === 0;

  /**
   * O RASCUNHO QUE JÁ ESTÁ NO CAMPO (#3354).
   *
   * A barra de respostas rápidas entrega o recurso ao MESMO `applyTemplate` do
   * `/` — e o `applyTemplate` SUBSTITUI o campo (`escreverNoCampo`) ou, com
   * mídia que aceita legenda, o ZERA. Com uma frase escrita, um clique apagava
   * o que o atendente tinha digitado, sem aviso e sem desfazer. Aqui a barra
   * passa a ficar desligada enquanto houver rascunho, e o botão diz por quê.
   *
   * O `/` em curso NÃO conta: o menu só abre quando o campo inteiro é o comando
   * (`resolveSlash`), e o que ele troca é o próprio `/consulta` — quem digitou
   * uma frase jamais chega lá com o menu aberto. É a mesma régua do menu, e não
   * `startsWith("/")`: um rascunho como `/ola, tudo bem?` tem espaço e continua
   * sendo rascunho.
   *
   * Sem o termo `!respostaBarrada` a dica erraria a mão: com a janela de 24h
   * fechada e um texto sugerido por integração (#1611) no campo, ela mandaria
   * apagar um rascunho que o campo travado não deixa apagar. Ali o motivo é
   * outro, e o `title` continua o de sempre.
   */
  const rascunhoNoCampo = !respostaBarrada && text.trim() !== "" && !slash.open;

  /**
   * O curinga literal (#2744, opção A) — um SINAL IRMÃO do `janelaFechada`, e
   * não um termo a mais no `respostaBarrada`.
   *
   * A diferença é o CAMPO: `respostaBarrada` desabilita o `<textarea>` (a janela
   * fechada não tem o que editar), mas o curinga literal PEDE edição — o motivo
   * que a faixa mostra é "edite antes de enviar". Travar o campo aqui seria
   * negar a própria instrução. Então só o ENVIO é barrado; o operador continua
   * digitando, apaga o `{{nome}}` e manda.
   *
   * Só em RESPOSTA: a nota interna nunca chega ao cliente e passa — a mesma
   * fronteira do `janelaFechada`. Contato com nome não entra (o curinga resolve);
   * `{{codigo}}` cru também não (chave desconhecida não é problema de nome).
   */
  const motivoCuringa = mode === "reply" ? motivoDoCuringaLiteral(text, contato) : null;
  // O que trava o ENVIO: o de sempre, mais o curinga. O que trava o CAMPO
  // (`respostaBarrada`) NÃO recebe o curinga — ver acima.
  const envioBarrado = respostaBarrada || !!motivoCuringa || faltaModeloNoAgendamento;

  /**
   * Escolhe os arquivos e MARCA o modo da escolha (ver `pendingEm`).
   *
   * UMA função para os três gestos — o clique do "+", a imagem colada e o
   * arquivo arrastado (#3708). É por ela que a fila de anexos do #2526 recebe,
   * e é isso que mantém limite de tamanho, tipo aceito, prévia, legenda e retry
   * idênticos nos três: um segundo caminho de upload divergiria no dia em que um
   * dos dois mudasse (foi o que o #3151 já pagou uma vez).
   *
   * Lista e não arquivo solto porque o `drop` pode trazer vários de uma vez e a
   * fila já sabe enviá-los em sequência com a legenda no primeiro que a aceita.
   */
  function escolherArquivos(files: File[]) {
    if (!files.length) return;
    // Recusado na escolha, antes de qualquer byte subir.
    if (files.some((file) => recusaDeAnexoGrande(file.size))) {
      toast.error(t("O arquivo excede o limite de 50 MB."));
      return;
    }
    // Agendando vai UM arquivo, imagem ou documento (migration 1302), e o texto do campo é a legenda.
    if (agendando) {
      const arquivo = files[0]!;
      if (files.length > 1 || !tipoAgendavel(mimeParaUpload(arquivo.type, arquivo.name))) {
        toast.error(files.length > 1 ? t("Só dá para agendar um arquivo por mensagem.") : t("Não dá para agendar este tipo"));
        return;
      }
      setPendingFiles([arquivo]);
      setLegendaInicial(text.trim() || null);
      setPendingEm(mode);
      escreverNoCampo("", false);
      return;
    }
    setPendingFiles(files);
    setLegendaInicial(null);
    setPendingEm(mode);
  }

  /** Troca entre resposta e nota, cada uma com o próprio texto. */
  function trocarModo(novo: "reply" | "note") {
    setMaisAberto(false);
    if (novo === modoAtual.current || gravando) return;
    const volta = lerOutroModo() ?? { texto: "", mencoes: [] };
    guardarOutroModo({ texto: textoAtual.current, mencoes });
    modoAtual.current = novo;
    setText(volta.texto);
    setMencoes(volta.mencoes);
    setCaret(volta.texto.length);
    setMode(novo);
    // No computador o foco fica na aba, onde o teclado a deixou.
    if (celular) taRef.current?.focus();
    // De novo só se o campo estava travado (janela de 24h): repetir o foco sempre
    // fecharia o "+" de quem já tocou nele de novo.
    const semFoco = celular && document.activeElement !== taRef.current;
    requestAnimationFrame(() => {
      if (semFoco) taRef.current?.focus();
      autoresize();
    });
  }

  /** O microfone foi tocado (ou a gravação acabou): nada mais fica aberto junto. */
  function aoGravar(valor: boolean) {
    setGravando(valor);
    if (!valor) return;
    setMaisAberto(false);
    setPainelAberto(false);
  }

  // O navegador nem sempre avisa que o seletor foi cancelado: o primeiro toque ou
  // tecla de volta na página diz que ele fechou.
  useEffect(() => {
    if (!seletorAberto) return;
    const fechou = () => setSeletorAberto(false);
    document.addEventListener("pointerdown", fechou, true);
    document.addEventListener("keydown", fechou, true);
    return () => {
      document.removeEventListener("pointerdown", fechou, true);
      document.removeEventListener("keydown", fechou, true);
    };
  }, [seletorAberto]);

  // A coluna mudou de largura com o texto no campo (aparelho girado): as linhas
  // quebram em outro lugar, e a altura antiga cortaria o que foi escrito.
  const larguraAnterior = useRef(larguraUtilDoCampo);
  useLayoutEffect(() => {
    if (larguraAnterior.current === larguraUtilDoCampo) return;
    larguraAnterior.current = larguraUtilDoCampo;
    if (textoAtual.current) autoresize();
  });

  /**
   * O CAMPO REMONTA quando a tela troca de desenho (tablet girado, janela
   * estreitada): foco, cursor e altura voltam ao que eram.
   */
  const campoFocado = useRef(false);
  const desenhoAnterior = useRef(celular);
  useLayoutEffect(() => {
    if (desenhoAnterior.current === celular) return;
    desenhoAnterior.current = celular;
    autoresize();
    if (!campoFocado.current) return;
    taRef.current?.focus();
    taRef.current?.setSelectionRange(caret, caret);
  });

  /** A escolha de UM arquivo — o menu "+" e a imagem colada chamam por aqui. */
  function escolherArquivo(file: File) {
    escolherArquivos([file]);
  }

  function autoresize() {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
  }

  /**
   * Escolhe da lista e escreve o NOME no campo (`@Ana Lima `) — o id entra só
   * na hora de salvar (`embutirMencoes`), porque é o nome que quem digita lê.
   *
   * A posição vem do `gatilho`, não do fim do texto: o `@` pode estar no meio
   * da frase, e o que se troca é do `@` até o cursor. Ela também é GUARDADA na
   * escolha (`inicio`): com duas pessoas de rótulo idêntico é a única coisa que
   * distingue a menção apagada da que ficou (#2463, resíduo a).
   */
  function escolherMencao(opcao: OpcaoDeMencao): void {
    const gatilhoAqui = resolverMencao(text, caret);
    if (!gatilhoAqui) return;
    const inserido = `@${opcao.rotulo} `;
    const novo = text.slice(0, gatilhoAqui.start) + inserido + text.slice(caret);
    setText(novo);
    setMencoes((atual) => [
      // A inserção desloca o que já estava à direita dela — a mesma conta da
      // edição à mão, feita uma vez só (`podarMencoesDaEdicao`).
      ...podarMencoesDaEdicao(text, novo, atual),
      { id: opcao.membro.user_id, nome: opcao.rotulo, inicio: gatilhoAqui.start },
    ]);
    const pos = gatilhoAqui.start + inserido.length;
    setCaret(pos);
    setMencaoIndice(0);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(pos, pos);
      autoresize();
    });
  }

  function handleSubmit(pedidoSemAssinatura = false) {
    const legivel = text.trim();
    if (!legivel || (mode === "note" ? isDisabled : envioBarrado)) return;

    // A menção vira token AQUI, na saída do campo (#2372): o que fica no
    // rascunho, no `onDraftChange` e no `restoreOnError` é o nome legível, e
    // o id só viaja no corpo que sai para o banco. Em modo RESPOSTA não há
    // token nenhum — menção é assunto de nota interna, e uma menção no campo
    // de resposta sairia para o cliente.
    // O curinga DIGITADO interpola como o template aplicado (#2891): quem escreve
    // `{{primeiro_nome}}` à mão quer o nome do cliente, não o token cru — e até
    // 14/10/2026 esse texto saía literal para o contato, sem faixa e com o
    // Enviar habilitado. A fonte é a MESMA do `applyTemplate` e da trava: o
    // `contato` montado uma linha acima, e a MESMA `interpolateTemplate`. Só a
    // RESPOSTA passa por aqui: a nota interna não vai ao cliente e continua
    // levando o texto como escrito (fronteira do `janelaFechada`, #2744).
    const corpo =
      mode === "note" ? embutirMencoes(legivel, mencoes) : interpolateTemplate(legivel, contato);

    const semAssinatura = ofereceSemAssinatura && (pedidoSemAssinatura || semAssinaturaArmada);

    setText("");
    if (semAssinatura) setSemAssinaturaArmada(false);
    requestAnimationFrame(() => autoresize());

    // A falha devolve o texto à conversa DESTE envio, aberta ou não.
    const ordem = novoEnvio(conversationId);
    const devolver = (extra: Partial<EnvioFalho> = {}) =>
      entregarFalha(conversationId, { ordem, texto: legivel, mencoes: [], nota: false, ...extra });
    // As escolhas DESTA nota, guardadas no envio: o campo segue editável
    // durante o envio, e a 1ª tecla poda `mencoes` contra um texto que já não
    // tem o `@Nome` enviado. Sem isto, o retry voltava sem o id e saía como
    // texto puro (com homônimos, avisando os dois).
    const mencoesEnviadas = mencoes;

    if (mode === "note") {
      createNote.mutate(
        { conversation_id: conversationId, body: corpo },
        {
          onError: () => devolver({ nota: true, mencoes: mencoesEnviadas }),
          // Só depois de gravar, e só as escolhas DESTA nota — a lista pode já
          // ter a menção da PRÓXIMA, escolhida enquanto esta ainda estava no ar
          // (`mencoesEnviadas`): zerar tudo apagava a escolha dela, e a nota
          // seguinte sairia como texto puro (com homônimos, avisando os dois).
          onSuccess: () =>
            setMencoes((atual) => atual.filter((m) => !mencoesEnviadas.includes(m))),
        },
      );
      return;
    }
    // Com horário escolhido, o Enviar AGENDA (migration 1017). Quem manda na hora
    // é o cron, pela mesma porta de envio; aqui só se grava a intenção.
    if (agendando && agendaAqui) {
      agendar.mutate(
        {
          conversationId,
          body: corpo,
          sendAt: agendaAqui.quando,
          template: exigenciaDoAgendamento?.tipo === "modelo_obrigatorio" ? modeloAgendado : null,
          repeticao: agendaAqui.repeticao ?? null,
        },
        {
          onSuccess: () => {
            // Só o horário que foi enviado: o escolhido depois fica.
            if (agendaAtual.current === agendaAqui) tirarAgendamento();
            toast.success(t("Mensagem agendada."));
            requestAnimationFrame(() => autoresize());
          },
          onError: () =>
            devolver({ agenda: { quando: agendaAqui.quando, repeticao: agendaAqui.repeticao } }),
        },
      );
      return;
    }
    send.mutate(
      {
        conversation_id: conversationId,
        body: corpo,
        type: "text",
        ...(respondendo ? { reply_to_message_id: respondendo.id } : {}),
        ...(semAssinatura ? { sem_assinatura: true } : {}),
      },
      {
        onSuccess: () => {
          // A citação vale para UMA mensagem. Mantê-la depois do envio faria a
          // próxima frase sair citando algo que o atendente já respondeu. Só a
          // citação ENVIADA: a escolhida enquanto esta saía continua.
          if (montado.current && respondendo && citacaoAtual.current === respondendo) {
            onCancelarResposta?.();
          }
          consumirRascunhoEnviado();
          // #3732: a trava da conversa que continua cai quando o envio volta a
          // ser aceito (o número mudou, ou alguém mexeu na conversa).
          setContinua(null);
          requestAnimationFrame(() => autoresize());
        },
        // Do upstream, e fica: sem isto o texto some quando o envio falha, e
        // quem escreveu um parágrafo o perde sem ter como recuperá-lo.
        //
        // #3732: e quando a recusa é "esta conversa está no número de outro
        // atendente", a faixa diz PARA ONDE IR e trava a caixa — a frase
        // sozinha mandava transferir uma conversa que já é de quem está aqui.
        onError: (erro) => {
          devolver({ semAssinatura });
          const aviso = erro instanceof ApiError ? avisoDaContinua(erro.code, erro.details) : null;
          if (aviso) setContinua({ conversationId, ...aviso });
        },
      },
    );
  }

  /**
   * Marca o rascunho como usado — só depois do ENVIO humano dar certo.
   *
   * Fire-and-forget de propósito: o texto já saiu, e a falha do consumo não pode
   * virar erro de envio. O aviso some na mesma hora (estado local), porque a
   * proposta é de uso único: repetir a dica depois do clique seria encher a tela
   * de alguém que já leu.
   */
  function consumirRascunhoEnviado(): void {
    const leitura = rascunho?.leitura;
    if (rascunhoUsado || leitura?.estado !== "sugerido") return;
    setRascunhoUsado(true);
    void apiClient
      .post(`/api/v1/conversations/${conversationId}/drafts/consume`, {
        draft_id: leitura.draftId,
      })
      .catch(() => {
        /* silêncio: ver docstring */
      });
  }

  /**
   * Escreve no campo e poe o cursor no fim — o de sempre, isolado para reuso.
   *
   * `focar: false` existe para quem devolve texto com o diálogo de anexos
   * ABERTO (#3151): o foco pertence ao diálogo, e puxá-lo para o textarea que
   * está atrás dele tiraria do operador o Esc e o Enter da prévia.
   */
  function escreverNoCampo(conteudo: string, focar = true) {
    setText(conteudo);
    // Substituir o campo também mexe no texto das menções: o que sumiu sai da
    // lista aqui, e o que sobrou (ou deslizou) fica com a posição certa. Sem
    // isto a lista voltaria a ser um histórico do que já foi clicado (#2463).
    setMencoes((atual) => podarMencoesDaEdicao(text, conteudo, atual));
    const ta = taRef.current;
    if (!ta) return;
    requestAnimationFrame(() => {
      if (focar) {
        ta.focus();
        ta.selectionStart = ta.selectionEnd = conteudo.length;
      }
      autoresize();
    });
  }

  /**
   * A escolha de um recurso na barra (#2833) — o MESMO caminho do `/`.
   *
   * Não existe plano próprio da barra: o recurso é entregue ao `applyTemplate`,
   * que já separa as duas naturezas — texto cai no campo editável, e mídia
   * (imagem OU áudio) entra na fila de anexos com o corpo como legenda. Era o
   * caminho próprio que perdia a imagem do recurso. Nada é enviado aqui: é o
   * critério central da issue, e o teste o cobre.
   */
  function escolherRecurso(recurso: Recurso) {
    setMaisAberto(false);
    void applyTemplate(recurso);
  }

  /**
   * Baixa os BYTES de uma imagem do template (#2526).
   *
   * Pela própria origem (`/midias/:indice` devolve o corpo, não um 302): o
   * compositor precisa do `Blob` para montar o `File` que o envio de mídia
   * consome, e um redirect cruzaria a origem dependendo do CORS do bucket —
   * que, em self-host, é do operador e não nosso.
   */
  async function arquivoDaMidia(
    templateId: string,
    midia: MidiaDeTemplate,
    indice: number,
  ): Promise<File> {
    const res = await fetch(`/api/v1/message-templates/${templateId}/midias/${indice}`);
    if (!res.ok) throw new ApiError(res.status, "midia_indisponivel", undefined, "", "");
    const blob = await res.blob();
    const nome = midia.storage_path.split("/").pop() ?? `imagem-${indice + 1}`;
    // O tipo sai do CAMINHO (que a rota de upload escolheu pelos bytes), não
    // do `media_mime` da linha, que é texto livre gravado pelo PATCH.
    return new File([blob], nome, { type: mimeDaMidia(midia.storage_path) });
  }

  /**
   * Escolhe a resposta rápida (#2526) — e é o MESMO caminho da barra de recursos
   * (#2833): o `/` e a barra entregam o recurso AQUI, um caminho só.
   *
   * SÓ TEXTO continua sendo o de sempre, byte por byte: o corpo interpolado
   * vai para o campo. Com IMAGEM, o texto sai como legenda da primeira imagem
   * e as imagens entram na fila de anexos — texto + mídia numa única mensagem
   * editável, que é o que a issue pede e o que o envio de mídia já faz. Nada
   * aqui cria caminho de envio novo: a saída é o `useUploadMedia` +
   * `useSendMessage` de sempre, então canal, janela, opt-out, limite e retry
   * continuam valendo exatamente como estão.
   *
   * Baixar os bytes NA ESCOLHA (e não na hora de enviar) é o que permite
   * preview: sem o Blob não há o que mostrar, e o operador só poderia aprovar
   * às cegas.
   *
   * COMBINAÇÕES (#3009) não abriram caminho nenhum: imagem e áudio entram na
   * MESMA fila, na ordem gravada, e o texto vira legenda do primeiro anexo que
   * a aceita (imagem sim, áudio não — #3151). Era o que faltava para existir
   * texto+áudio e imagem+áudio: o áudio deixou de ser um modo do cadastro, e
   * não precisou de transporte próprio aqui.
   */
  async function applyTemplate(template: Recurso) {
    // A RÉGUA, antes de qualquer efeito (#3009): uma resposta rápida sem
    // conteúdo nenhum (corpo em branco e nenhuma mídia) escreveria string vazia
    // no campo e deixaria o operador achando que escolheu algo. O motivo é da
    // régua — o mesmo que a barra mostra no `title` do botão e que o cadastro
    // recusa ao salvar; aqui ele vira aviso, porque o clique não pode acontecer
    // e sair em silêncio.
    const leitura = lerRespostaRapidaGravada(template);
    if (!leitura.ok) {
      setMenuDismissed(true);
      toast.error(t(leitura.motivo));
      return;
    }

    const payload = payloadDeUso(template, contato);
    setMenuDismissed(true);

    // O contato sem `name` NEM `display_name` (#2744): o `{{nome}}` sobrevive
    // literal no corpo e iria pro cliente como `{{nome}}`. O toast é o primeiro
    // aviso; a faixa persistente (mais abaixo) é o que fica, porque o operador
    // precisa editar antes de mandar.
    if (motivoDoCuringaLiteral(template.body, contato)) {
      toast.warning(
        t("Contato sem nome no CRM: {{nome}}/{{primeiro_nome}} ficaram literais no texto. Edite antes de enviar."),
      );
    }

    // `respostaBarrada` cobre a resposta barrada (janela fechada, canal
    // bloqueado) — enfileirar um upload que o dispatcher vai recusar deixaria
    // arquivo órfão no bucket. O texto segue no campo, como sempre esteve.
    // Agendando, a mídia do recurso não entra: anexo sai na hora, e o
    // agendamento é só de texto.
    if (!payload.midias.length || respostaBarrada || agendando) {
      escreverNoCampo(payload.texto);
      return;
    }

    // O arquivo demora a baixar, e a pessoa pode ter ido para a nota interna: o
    // texto da resposta espera no lado dela, sem mexer no que está no campo.
    const porNaResposta = (texto: string, noCampo: () => void) => {
      if (modoAtual.current === "reply") noCampo();
      else guardarOutroModo({ texto, mencoes: [] });
    };

    try {
      const arquivos = await Promise.all(
        payload.midias.map((midia, indice) => arquivoDaMidia(template.id, midia, indice)),
      );
      setPendingEm("reply");
      setPendingFiles(arquivos);
      // Áudio NÃO leva legenda em nenhum adaptador de canal
      // (#3151): sem anexo na fila que a
      // leve, o corpo volta para o CAMPO em vez de virar legenda de um áudio
      // que a descarta — o texto continua na tela, para o operador mandar como
      // mensagem. Com anexo que a leve (imagem, vídeo, documento), o texto sai
      // do campo e vira a legenda dele, como sempre.
      if (arquivos.some(anexoLevaLegenda)) {
        setLegendaInicial(payload.texto);
        porNaResposta("", () => setText(""));
      } else {
        setLegendaInicial(null);
        // Sem foco: o diálogo de prévia está abrindo POR CIMA do campo.
        porNaResposta(payload.texto, () => escreverNoCampo(payload.texto, false));
      }
    } catch (erro) {
      // Sem os bytes não há prévia nem envio. O caminho honesto é o de texto,
      // com o aviso de que a imagem não veio — sumir em silêncio seria entregar
      // metade do template sem ninguém perceber.
      showApiError(erro);
      porNaResposta(payload.texto, () => escreverNoCampo(payload.texto));
    }
  }

  /**
   * A FILA de anexos (#2526) — e ela é um laço, não um tiro.
   *
   * Cada arquivo sobe pelo `useUploadMedia` e sai pelo `useSendMessage` /
   * `useCreateNote` de sempre; só o PRIMEIRO anexo que ACEITA legenda leva o
   * texto — o mesmo contrato de "texto + mídia numa mensagem" que o envio de
   * mídia já pratica. Não é sempre o índice 0 (#3151): numa fila [áudio,
   * imagem] o texto iria com o áudio e o canal o descartaria em silêncio.
   * A recursão entra pelo `onSuccess`, então uma falha INTERROMPE a fila e o
   * diálogo fica aberto para o retry — como já ficava no caminho de um arquivo.
   */
  /**
   * O anexo da mensagem AGENDADA (migration 1302): sobe só agora, no "Agendar", e
   * nada sai na hora. Se o arquivo não subir, a agendada não é criada e a prévia fica.
   */
  async function agendarAnexo(caption: string): Promise<void> {
    const arquivo = pendingFiles[0];
    if (!arquivo || !agendaAqui || upload.isPending || agendar.isPending) return;
    setErroDoAnexoAgendado(false);
    let enviado;
    try {
      enviado = await upload.mutateAsync({ conversationId, file: arquivo, destino: "mensagem" });
    } catch {
      setErroDoAnexoAgendado(true);
      return;
    }
    agendar.mutate(
      {
        conversationId,
        body: caption,
        anexo: { storage_path: enviado.storage_path, media_filename: enviado.media_filename ?? null },
        sendAt: agendaAqui.quando,
        template: exigenciaDoAgendamento?.tipo === "modelo_obrigatorio" ? modeloAgendado : null,
        repeticao: agendaAqui.repeticao ?? null,
      },
      {
        onSuccess: () => {
          setPendingFiles([]);
          setLegendaInicial(null);
          if (agendaAtual.current === agendaAqui) tirarAgendamento();
          toast.success(t("Mensagem agendada."));
        },
      },
    );
  }

  function enviarAnexos(caption: string, indice = 0): void {
    const arquivo = pendingFiles[indice];
    if (!arquivo) {
      setPendingFiles([]);
      setLegendaInicial(null);
      setSemAssinaturaArmada(false);
      return;
    }
    const destino: DestinoDoUpload = pendingEm === "note" ? "nota" : "mensagem";
    // `-1` (fila só de áudio) não casa com índice nenhum: a legenda não sai com
    // anexo algum, em vez de sair com um áudio que a descarta.
    const indiceLegenda = indiceDaLegenda(pendingFiles);
    const legenda =
      destino === "nota" ? caption : indice === indiceLegenda ? caption || undefined : undefined;
    void upload
      .mutateAsync({ conversationId, file: arquivo, destino })
      .then((uploaded) => {
        // Cada arquivo que SAIU deixa a fila, e a legenda com ele: se o
        // próximo falhar, o retry do diálogo recomeça do que falhou, sem
        // reenviar o que já foi nem repetir o texto (#2526, critério "falha
        // no envio da mídia não causa duplicação do texto"). Zerar a
        // `legendaInicial` é o que faz o diálogo repor a legenda VAZIA quando
        // a fila encolhe.
        const proximo = () => {
          // Fora da tela a fila não segue: o rascunho guardado ainda a tem.
          if (!montado.current) return;
          setPendingFiles((fila) => fila.slice(1));
          setLegendaInicial(null);
          enviarAnexos(caption, indice + 1);
        };
        if (destino === "nota") {
          createNote.mutate(
            {
              conversation_id: conversationId,
              body: legenda ?? "",
              anexo: {
                storage_path: uploaded.storage_path,
                media_mime: uploaded.media_mime,
                media_size_bytes: uploaded.media_size_bytes,
              },
            },
            { onSuccess: proximo },
          );
          return;
        }
        send.mutate(
          {
            conversation_id: conversationId,
            type: uploaded.kind,
            body: legenda,
            media_storage_path: uploaded.storage_path,
            // O nome que a pessoa escolheu: o path no bucket é `out-<uuid>`,
            // e é este campo que vira o `filename` do documento no WhatsApp
            // e o rótulo do balão.
            media_filename: uploaded.media_filename ?? undefined,
            media_mime: uploaded.media_mime,
            media_size_bytes: uploaded.media_size_bytes,
            ...(armadaAqui ? { sem_assinatura: true } : {}),
          },
          { onSuccess: proximo },
        );
      })
      .catch(() => {
        // toast já disparado pelo onError de useUploadMedia; diálogo fica aberto p/ retry
      });
  }

  /**
   * Ctrl/Cmd+V com imagem no clipboard cai no MESMO caminho do menu "+":
   * abre o preview com legenda e envia por ali. Nada de atalho paralelo — a
   * validação, o toast de erro e o retry já vivem lá.
   *
   * As DUAS guardas antes de olhar o clipboard não são zelo: com um anexo já em
   * preview a colagem substituiria em silêncio o que o operador escolheu, e
   * desabilitado é desabilitado. Em qualquer um desses casos o Ctrl+V precisa
   * continuar sendo o Ctrl+V de sempre.
   *
   * O MODO saiu da guarda (#1863, F3): "Nota interna" passou a aceitar anexo,
   * e a imagem colada ali vira exatamente o mesmo preview de sempre — com o
   * modo congelado na escolha (`escolherArquivo`), para ela não escapar para o
   * cliente se o operador trocar de aba no meio. `respostaBarrada` já cobre os
   * dois modos: em nota ele é só `isDisabled` (a janela fechada barra a
   * RESPOSTA, e só ela — a nota continua sendo o lugar onde se registra por que
   * a conversa esfriou).
   */
  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (respostaBarrada || pendingFiles.length > 0) return;
    const imagem = imagemDoClipboard(e.clipboardData, new Date());
    if (!imagem) return; // colagem de texto segue o caminho normal do browser
    e.preventDefault();
    escolherArquivo(imagem);
  }

  /**
   * O ARRASTE CARREGA ARQUIVO? (#3708)
   *
   * Arrastar texto selecionado, um link ou um trecho de dentro da própria
   * página também dispara `dragenter`/`dragover`/`drop` aqui — sem esta
   * pergunta, soltar uma frase em cima do compositor abriria uma prévia vazia
   * (ou pior, `preventDefault` no `dragover` impediria o `drop` de texto de
   * fazer o que o navegador faria). `types` só lista o que o arraste carrega,
   * nunca o conteúdo: é a checagem certa e a única disponível antes do drop.
   */
  function trazArquivo(e: DragEvent<HTMLElement>): boolean {
    return Array.from(e.dataTransfer?.types ?? []).includes("Files");
  }

  /**
   * O `preventDefault` daqui é o que impede o navegador de ABRIR o arquivo —
   * trocando a conversa por um PDF na mesma aba, sem volta. Ele vale MESMO com
   * a caixa bloqueada: navegar para fora do atendimento é pior que recusar o
   * anexo, e a recusa silenciosa já é a regra do botão desabilitado.
   */
  function onDragOver(e: DragEvent<HTMLDivElement>) {
    if (!trazArquivo(e)) return;
    e.preventDefault();
    // O cursor diz o que o drop vai fazer antes de o operador soltar: "copiar"
    // com a caixa livre, "proibido" com ela travada (até assumir, janela
    // fechada, prévia já aberta).
    e.dataTransfer.dropEffect = aceitaArquivoArrastado ? "copy" : "none";
  }

  function onDragEnter(e: DragEvent<HTMLDivElement>) {
    if (!trazArquivo(e) || !aceitaArquivoArrastado) return;
    e.preventDefault();
    arrasteEmCurso.current += 1;
    setArrastandoArquivo(true);
  }

  /**
   * `dragleave` sem pergunta de tipo DE PROPÓSITO: alguns navegadores entregam
   * `types` vazio na saída, e um `return` cedo ali deixaria o realce preso na
   * tela. Descontar sempre é seguro — entrar só conta quando houve arquivo, e o
   * piso em zero impede que uma saída a mais (arraste que começou fora daqui)
   * derrube o contador abaixo do que a próxima entrada vai somar.
   */
  function onDragLeave(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    arrasteEmCurso.current = Math.max(0, arrasteEmCurso.current - 1);
    if (arrasteEmCurso.current === 0) setArrastandoArquivo(false);
  }

  /**
   * SOLTOU — e o arquivo cai na MESMA fila de anexos do botão (#3708).
   *
   * Nada de envio aqui: `escolherArquivos` abre a prévia, como o clique, e quem
   * sobe o byte é o `enviarAnexos` de sempre. É o que mantém canal, janela,
   * limite de tamanho e retry iguais aos do "+", e o que faz o drop respeitar
   * `aceitaArquivoArrastado` em vez de furar o bloqueio por uma porta nova.
   *
   * `stopPropagation`: se um dia a tela da conversa também ouvir `drop`, o
   * arquivo solto no campo não pode ser tratado duas vezes — e soltar sobre uma
   * mensagem da lista continua sem anexar em conversa nenhuma.
   */
  function onDrop(e: DragEvent<HTMLDivElement>) {
    if (!trazArquivo(e)) return;
    e.preventDefault();
    e.stopPropagation();
    arrasteEmCurso.current = 0;
    setArrastandoArquivo(false);
    if (!aceitaArquivoArrastado) return;
    escolherArquivos(Array.from(e.dataTransfer?.files ?? []));
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Escape" && menuOpen) {
      setMenuDismissed(true);
      return;
    }
    // A lista de menções come as teclas ANTES do Enter salvar — a mesma lei
    // do slash-menu: com o menu aberto, Enter escolhe, não envia.
    if (mencaoAberta) {
      if (e.key === "Escape") {
        setMencaoDispensada(true);
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMencaoIndice((i) => (opcoes.length ? (i + 1) % opcoes.length : 0));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMencaoIndice((i) => (opcoes.length ? (i - 1 + opcoes.length) % opcoes.length : 0));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (opcaoAtual) escolherMencao(opcaoAtual);
        return;
      }
      // Tab só é intercepted quando HÁ o que escolher: sem opção, o Tab tem de
      // continuar Tab — prender o foco num menu vazio é teclado sequestrado.
      if (e.key === "Tab" && opcaoAtual) {
        e.preventDefault();
        escolherMencao(opcaoAtual);
        return;
      }
    }
    // Ctrl/⌘+Shift+Enter: esta mensagem sai sem assinatura. Só onde a opção existe;
    // fora dela a tecla continua quebrando linha.
    if (e.key === "Enter" && e.shiftKey && (e.ctrlKey || e.metaKey) && ofereceSemAssinatura && !menuOpen) {
      e.preventDefault();
      handleSubmit(true);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      if (menuOpen) {
        e.preventDefault(); // deixa o Enter pro menu; não envia /query como mensagem
        return;
      }
      // No toque, a tecla de retorno do teclado virtual QUEBRA LINHA, como no
      // próprio WhatsApp — quem envia é o botão. Ctrl/Cmd+Enter envia sempre
      // (iPad com teclado físico). Lido aqui, no keydown, e não no render: o
      // servidor não sabe o ponteiro, e ler no render faria as duas pontas
      // desenharem coisas diferentes.
      const forcaEnvio = e.ctrlKey || e.metaKey;
      if (!forcaEnvio && window.matchMedia?.("(pointer: coarse)").matches) return;
      e.preventDefault();
      handleSubmit();
    }
  }

  if (blockedReason) {
    return (
      <div data-rd-chat={rd("travado")} className="border-t border-border bg-muted/40 px-4 py-3 text-center text-xs text-muted-foreground">
        {blockedReason}
      </div>
    );
  }

  const agendarNo =
    mode === "reply" ? (
            <AgendarMensagemButton
              disabled={calendarioBarrado}
              emGrade={celular}
              fuso={fusoDaOrganizacao}
              onEscolher={(quando, repeticao) => {
                setAgenda({ conversationId, quando, repeticao });
                setModeloAgendado(null);
                requestAnimationFrame(() => taRef.current?.focus());
              }}
            />
    ) : null;

  const envioTravado = (mode === "note" ? isDisabled : envioBarrado) || !text.trim();
  const rotuloDoEnviar = agendando ? t("Agendar") : armadaAqui ? t("Enviar sem assinatura") : t("Enviar");
  // Com o menu ao lado, o raio fica só nas pontas de fora. No celular o menu mora
  // no "+", e o botão continua inteiro.
  const coladoAoMenu = ofereceSemAssinatura && !armadaAqui && "md:rounded-r-none";
  const botaoEnviar = celular ? (
    // Sem a marca do redesign: o CSS dele deixa o botão com 36px, e aqui o alvo é 44.
    <Button
      type="button"
      size="icon"
      className={cn(
        "shrink-0 rounded-full",
        mode === "note" && "bg-warning-fg text-background hover:bg-warning-fg/90",
      )}
      onClick={() => handleSubmit()}
      disabled={envioTravado}
      aria-label={rotuloDoEnviar}
    >
      <PaperPlaneTilt size={18} weight="fill" aria-hidden />
    </Button>
  ) : redesignLigado ? (
    <Button
      type="button"
      data-rd-chat="enviar"
      className={cn(
        "shrink-0",
        // O CSS do visual novo mira o filho DIRETO da caixa; dentro do grupo as
        // mesmas medidas vêm daqui.
        ofereceSemAssinatura && "h-9 gap-1.5 rounded-[8px] px-3.5 font-semibold",
        coladoAoMenu,
      )}
      onClick={() => handleSubmit()}
      disabled={envioTravado}
      aria-label={rotuloDoEnviar}
    >
      <span className="rd-fs-13">{rotuloDoEnviar}</span>
      <ArrowRight size={14} weight="bold" aria-hidden />
    </Button>
  ) : (
    <Button
      type="button"
      size={armadaAqui ? "default" : "icon"}
      className={cn("shrink-0", coladoAoMenu)}
      onClick={() => handleSubmit()}
      disabled={envioTravado}
      aria-label={rotuloDoEnviar}
    >
      {armadaAqui && <span className="mr-1.5">{rotuloDoEnviar}</span>}
      <PaperPlaneTilt size={16} weight="fill" aria-hidden />
    </Button>
  );

  const modosEl = (
    <div data-rd-chat={rd("modos")} className="mb-1.5 flex gap-1">
          <button
            type="button"
            data-rd-chat={rd("modo-responder")}
            onClick={() => trocarModo("reply")}
            disabled={gravando}
            className={cn(
              "min-h-11 rounded-full px-3 py-1 text-xs font-medium transition-colors lg:min-h-0 lg:px-2.5",
              mode === "reply"
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:bg-muted",
            )}
          >
            {t("Responder")}
          </button>
          <button
            type="button"
            data-rd-chat={rd("modo-nota")}
            onClick={() => trocarModo("note")}
            disabled={gravando}
            className={cn(
              "min-h-11 rounded-full px-3 py-1 text-xs font-medium transition-colors lg:min-h-0 lg:px-2.5",
              mode === "note"
                ? "bg-warning text-warning-fg"
                : "text-muted-foreground hover:bg-muted",
            )}
          >
            {t("Nota interna")}
          </button>
        </div>
  );

  const barraDeRecursos = mode === "reply" && (
    <BarraDeRecursos
      recursos={templates.data ?? []}
      grupos={grupos.data ?? []}
      disabled={respostaBarrada || rascunhoNoCampo}
      dica={
        rascunhoNoCampo
          ? t(
              "A resposta rápida substitui o texto do campo. Envie ou apague o rascunho antes.",
            )
          : undefined
      }
      onEscolher={escolherRecurso}
      usuarioId={usuarioId}
    />
  );
  const anexar = (
    <AttachMenu
      disabled={respostaBarrada}
      emGrade={celular}
      agendando={agendando}
      onAbrirSeletor={() => setSeletorAberto(true)}
      onPick={(file) => {
        setSeletorAberto(false);
        setMaisAberto(false);
        escolherArquivo(file);
      }}
      onPickContact={mode === "reply" && anexos.contato ? () => { setMaisAberto(false); setContactPickerOpen(true); } : undefined}
      onPickProduct={mode === "reply" ? () => { setMaisAberto(false); setProductPickerOpen(true); } : undefined}
      onSemAssinatura={
        ofereceSemAssinatura
          ? () => {
              setMaisAberto(false);
              setSemAssinaturaArmada(true);
              requestAnimationFrame(() => taRef.current?.focus());
            }
          : undefined
      }
      aceita={mode === "reply" ? anexos : undefined}
    />
  );
  const emoji = (
    <EmojiButton
      disabled={isDisabled}
      emGrade={celular}
      onPick={(emoji) => {
        const ta = taRef.current;
        if (!ta) {
          setText((t) => t + emoji);
          return;
        }
        const start = ta.selectionStart ?? text.length;
        const end = ta.selectionEnd ?? text.length;
        const next = text.slice(0, start) + emoji + text.slice(end);
        setText(next);
        // O emoji entra no meio do texto e desloca o que está à direita
        // dele — as menções andam junto (#2463).
        setMencoes((atual) => podarMencoesDaEdicao(text, next, atual));
        requestAnimationFrame(() => {
          ta.focus();
          ta.selectionStart = ta.selectionEnd = start + emoji.length;
          autoresize();
        });
      }}
    />
  );
  const sugerir = mode === "reply" && !sugestao && (
    <DraftReplyButton
      conversationId={conversationId}
      disabled={isDisabled}
      comRotulo={redesignLigado && !celular}
      className={celular ? "h-11 w-11" : undefined}
      onDraft={() => {
        void invalidar();
      }}
    />
  );
  const campoDeTexto = (
    <textarea
      ref={amarrarCampo}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const pos = e.target.selectionStart ?? e.target.value.length;
        setCaret(pos);
        setMencaoIndice(0);
        // A escolha que sumiu do texto sai da lista AGORA (#2463): com
        // duas pessoas de mesmo rótulo, a escolha apagada roubava o
        // `@Nome` da próxima e a nota notificava quem não foi mencionado.
        // A régua é a posição guardada em cada escolha, não a presença do
        // rótulo — "apagar a primeira de duas `@Ana Lima`" deixa a lista
        // com a SEGUNDA, e é a ela que o aviso vai.
        //
        // Só na edição À MÃO, de propósito: o envio limpa o campo sem
        // passar por aqui, e é isso que mantém as menções valendo para o
        // retry depois de uma falha. Quem digita DURANTE o envio poda as
        // escolhas aqui — o `onError` da nota devolve as que foram enviadas.
        setMencoes((atual) => podarMencoesDaEdicao(text, e.target.value, atual));
        // Sumiu o `@` (apagou, ou o Enter escolheu): o Esc de uma vez
        // não pode travar a lista da PRÓXIMA menção.
        if (!resolverMencao(e.target.value, pos)) setMencaoDispensada(false);
        autoresize();
      }}
      // Seta e clique movem o cursor sem digitar: sem isto o `caret`
      // ficaria parado no fim e a lista abriria onde o texto não está.
      // Celular: o teclado e a área do "+" nunca dividem a tela.
      onFocus={() => {
        campoFocado.current = true;
        if (celular) setMaisAberto(false);
      }}
      onBlur={() => {
        campoFocado.current = false;
      }}
      onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      rows={1}
      // O atalho saiu do placeholder e foi para o diálogo de atalhos (`?`)
      // e para o `title` aqui. Dois motivos, nesta ordem: ele some assim
      // que se digita a primeira letra — isto é, some justamente quando
      // você ia quebrar linha —; e, com a coluna do inbox mais estreita
      // depois do conserto do layout, a frase quebrava em duas linhas
      // dentro de um campo de uma linha só.
      //
      // "(só o time vê)" FICA: não é atalho, é consequência. Quem escreve
      // uma nota interna precisa saber que ela não vai para o cliente, e
      // essa informação não pode depender de abrir um diálogo.
      placeholder={
        mode === "note"
          ? celular
            ? t("Nota interna")
            : t("Escreva uma nota interna… (só o time vê)")
          : rotuloDoPlaceholder(
              agendando ? t("Escreva a mensagem agendada…") : t("Escreva uma mensagem…"),
              t("Mensagem…"),
              larguraUtilDoCampo,
              agendando ? LARGURA_DA_FRASE_AGENDADA : LARGURA_DA_FRASE_COMUM,
            )
      }
      title={
        mode === "note"
          ? t("Enter salva a nota · Shift+Enter quebra linha")
          : t("Enter envia · Shift+Enter quebra linha")
      }
      className={cn(
        // 16px abaixo do `md`: o Safari do iPhone AMPLIA a página ao focar
        // campo com fonte menor, e a conversa sai do quadro. 44px de alvo
        // até o `lg`, como o resto dos botões de toque.
        "max-h-40 min-h-11 min-w-20 flex-1 resize-none rounded-md border border-input bg-background px-3 py-2 text-base md:text-sm lg:min-h-9",
        "placeholder:text-muted-foreground focus:ring-1 focus:ring-ring focus:outline-hidden",
        celular && "block w-full rounded-3xl md:text-base",
        celular && mode === "reply" && !sugestao && "pr-12",
        celular && mode === "note" && "border-dashed border-warning",
      )}
      disabled={mode === "note" ? isDisabled : respostaBarrada}
      aria-label={t("Mensagem")}
      data-rd-chat={rd("campo")}
    />
  );
  /**
   * O MICROFONE VIRA ENVIAR. Com o campo vazio, gravar é o que sobra a fazer;
   * com texto, nota, horário marcado ou envio sem assinatura escolhido, é o
   * Enviar. Canal sem voz mostra sempre o Enviar.
   */
  const mostraGravador =
    active &&
    anexos.voz &&
    // Gravando, o gravador fica: um texto devolvido por falha de envio espera no campo.
    (gravando || (mode === "reply" && !text.trim() && !agendando && !armadaAqui));
  const linhaDoCelular = celular && (
    <>
      {/* `flex-wrap`: a linha só quebra se algo não couber; gravando, o "+" e o
          campo saem e o gravador fica com a linha inteira. */}
      <div data-composer-linha data-rd-chat={rd("caixa")} className="group/caixa flex flex-wrap items-end gap-1">
        <button
          ref={botaoMaisRef}
          type="button"
          aria-label={t("Mais opções")}
          aria-expanded={maisAberto}
          aria-controls="composer-mais"
          disabled={isDisabled || gravando}
          onClick={() => {
            // Sem o foco no campo o teclado do celular desce e a área cabe.
            taRef.current?.blur();
            setMaisAberto((v) => !v);
          }}
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 group-has-[[data-gravando]]/caixa:hidden"
        >
          <Plus size={22} className={cn("transition-transform", maisAberto && "rotate-45")} aria-hidden />
        </button>
        <div className="relative min-w-20 flex-1 group-has-[[data-gravando]]/caixa:hidden">
          {campoDeTexto}
          <div className="absolute right-0.5 bottom-0 empty:hidden">{sugerir}</div>
        </div>
        {mostraGravador ? (
          <div className="ml-auto shrink-0">
            <AudioRecorder conversationId={conversationId} disabled={respostaBarrada} onGravando={aoGravar} />
          </div>
        ) : (
          botaoEnviar
        )}
      </div>
      {/* Sempre na página, só escondida: os seletores de arquivo moram aqui
          dentro, e um seletor desmontado no meio do toque não abre nada. */}
      <div id="composer-mais" data-testid="composer-mais" hidden={!maisAberto} className="max-h-[45dvh] overflow-y-auto pt-1.5">
        <div className="grid grid-cols-4 gap-1 max-[359px]:grid-cols-3">
          {anexar}
          {mode === "reply" && (
            <button
              type="button"
              aria-label={t("Mensagens rápidas e modelos")}
              aria-haspopup="dialog"
              disabled={isDisabled}
              onClick={() => {
                setMaisAberto(false);
                setPainelAberto(true);
              }}
              className={AZULEJO}
            >
              <Quotes size={22} aria-hidden />
              {t("Mensagens rápidas")}
            </button>
          )}
          {agendarNo}
          {mode === "reply" && (
            <button type="button" onClick={() => trocarModo("note")} className={AZULEJO}>
              <Note size={22} aria-hidden />
              {t("Nota interna")}
            </button>
          )}
          {emoji}
        </div>
        {barraDeRecursos && <div className="pt-1.5 [&_[role=toolbar]>button]:min-h-11">{barraDeRecursos}</div>}
      </div>
    </>
  );

  return (
    <>
      <div
        data-testid="composer"
        data-rd-chat={rd("compositor")}
        data-rd-modo={rd("compositor") && mode}
        data-desenho={celular ? "celular" : undefined}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={cn(
          "relative border-t border-border bg-background",
          celular ? "px-2 py-1.5" : "px-3 py-2",
          mode === "note" && "border-warning/40 bg-warning-bg",
        )}
      >
        {/* O REALCE DO ARRASTE (#3708) — a única coisa que o operador vê antes
            de soltar o arquivo. Sem ele, o gesto não tem confirmação nenhuma:
            solta, a prévia abre, mas ninguém sabia que aquele espaço aceitava
            arquivo. `pointer-events-none` porque a camada cobre justamente a
            área que precisa receber o `drop`; com eventos, ela interceptaria os
            `dragleave` dos filhos e o contador nunca fecharia. */}
        {arrastandoArquivo && (
          <div
            data-testid="arraste-de-arquivo"
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-sm border-2 border-dashed border-primary bg-primary/10 px-3 text-center text-xs font-medium text-primary"
          >
            {t("Solte o arquivo para anexar")}
          </div>
        )}
        {/* A CONVERSA CONTINUA EM OUTRO NÚMERO (#3732) — a faixa que diz PARA
            ONDE IR. Ela nasce da recusa do envio (409 do número de outro
            atendente) e só aparece quando o servidor apontou a conversa que
            continua: a frase de antes mandava transferir uma conversa que já é
            de quem está tentando responder. Com a faixa de pé, a caixa fica
            travada (é o `isDisabled` de sempre) e o botão leva à conversa nova,
            onde a resposta sai. */}
        {continuaAqui && (
          <div
            role="status"
            data-testid="conversa-continua-em-outro-numero"
            className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-warning/40 bg-warning-bg px-3 py-2 text-xs"
          >
            <span>{t(continuaAqui.modelo).replace("{nome}", continuaAqui.nome ?? "")}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onAbrirConversa?.(continuaAqui.conversaId)}
            >
              {t("Abrir a conversa")}
            </Button>
          </div>
        )}
        {/* O BLOCO DA ASSISTÊNCIA SÓ COM SUGESTÃO (issue #3027): sem rascunho
            para mostrar, ele não é montado e não ocupa faixa nenhuma; o botão de
            ícone (`DraftReplyButton`), que é o mesmo gesto, fica na linha de
            ações do compositor (ver abaixo). Com sugestão, o bloco aparece
            inteiro, como sempre — e sai quando ela é enviada ou descartada.
            Com o teclado virtual aberto, a sugestão sai da frente (F2): sobram
            ~250px de tela num iPhone, e o fio da conversa vale mais que ela. O
            marcador é da camada da conversa (`useAlturaVisivel`), e o `max-md:`
            mantém o computador intacto. */}
        {mode === "reply" && sugestao && (
          <div className="max-md:group-data-[teclado-aberto]/conversa:hidden">
            <ReplyReviewPanel conversationId={conversationId} disabled={isDisabled} />
          </div>
        )}
        <TemplateMenu
          open={menuOpen}
          query={slash.query}
          templates={templates.data ?? []}
          grupos={grupos.data ?? []}
          onPick={applyTemplate}
          onClose={() => setMenuDismissed(true)}
        />
        {/* A LISTA DE ATENDENTES (#2372) — só em nota, só enquanto o `@` está
            aberto. O MESMO canto do slash-menu, que só existe em resposta: os
            dois nunca aparecem juntos. */}
        <MentionMenu
          open={mencaoAberta}
          opcoes={opcoes}
          indice={opcaoAtual ? opcoes.indexOf(opcaoAtual) : 0}
          onPick={escolherMencao}
        />
        {/* O AVISO DO RASCUNHO SUGERIDO (issue #1611) — acima dos modos, sempre
            que a resposta está liberada. Nada aqui envia: a faixa só diz de onde
            veio o texto que já está no campo (e, quando o rascunho não vale
            mais, por que o campo está vazio). */}
        {rascunho && !rascunhoUsado && mode === "reply" && (
          <div
            data-testid="aviso-rascunho"
            className="mb-1.5 flex items-start gap-2 rounded-md border-l-2 border-primary bg-muted/60 px-2 py-1.5 text-xs"
          >
            <p className="min-w-0 flex-1 text-muted-foreground">
              {rascunho.leitura.estado === "sugerido" ? (
                <>
                  {t("Texto sugerido por")}{" "}
                  <span className="font-medium text-foreground">{rascunho.leitura.origem}</span>.{" "}
                  {t("Revise antes de enviar.")}
                </>
              ) : (
                avisoDeRascunhoIndisponivel(rascunho.leitura.motivo, t)
              )}
            </p>
          </div>
        )}
        {/* O AVISO DO CURINGA LITERAL (#2744) — visível e PERSISTENTE, e não só
            o toast que some. Vale para o texto DIGITADO, não só para o modelo
            aplicado: quem escreveu `{{primeiro_nome}}` na mão precisa ver por
            que o botão não manda, junto da borda do compositor. Só em RESPOSTA
            (modo nota passa), e só com o literal sobrevivente — contato com
            nome resolve o curinga e não vê aviso nenhum. */}
        {motivoCuringa && (
          <div
            data-testid="aviso-curinga-literal"
            className="mb-1.5 flex items-start gap-2 rounded-md border-l-2 border-warning bg-warning-bg px-2 py-1.5 text-xs text-warning-fg"
          >
            <p className="min-w-0 flex-1">
              {t("Contato sem nome no CRM: {{nome}}/{{primeiro_nome}} ficaram literais no texto. Edite antes de enviar.")}
            </p>
          </div>
        )}
        {/* O AVISO DO BLOQUEIO ATÉ ASSUMIR (#3012) — a caixa está travada e o
            motivo precisa estar junto dela, não só no botão lá em cima. A saída
            da regra é o "Assumir" do cabeçalho, que continua visível em todos os
            estados; esta faixa só diz o que fazer para voltar a escrever. */}
        {aguardandoAssumir && (
          <div
            data-testid="aviso-assumir"
            className="mb-1.5 flex items-start gap-2 rounded-md border-l-2 border-primary bg-muted/60 px-2 py-1.5 text-xs"
          >
            <p className="min-w-0 flex-1 text-muted-foreground">
              {t("Assuma esta conversa para responder.")}
            </p>
          </div>
        )}
        {celular ? (
          mode === "note" && (
            <div
              data-testid="faixa-da-nota"
              data-rd-chat={rd("nota-faixa")}
              className="flex items-center gap-2 pl-2 text-sm font-semibold text-warning-fg"
            >
              <Note size={18} className="shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">{t("Nota interna · só o time vê")}</span>
              <button
                type="button"
                aria-label={t("Voltar a responder ao cliente")}
                onClick={() => trocarModo("reply")}
                className="inline-flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-warning/20 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X size={18} aria-hidden />
              </button>
            </div>
          )
        ) : redesignLigado ? (
          <div data-rd-chat="modos-linha">
            {modosEl}
            <span data-rd-chat="dica">
              {mode === "note"
                ? t("Enter salva a nota · Shift+Enter quebra linha")
                : t("Enter envia · Shift+Enter quebra linha")}
            </span>
          </div>
        ) : (
          modosEl
        )}
        {/* O texto do modo fechado existe e a pessoa precisa saber dele. */}
        {temTextoNoOutroModo && (
          <button
            type="button"
            data-testid="aviso-do-outro-modo"
            onClick={() => trocarModo(mode === "note" ? "reply" : "note")}
            disabled={gravando}
            className="mb-1 flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 max-lg:min-h-11"
          >
            <PencilSimple size={14} className="shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              {mode === "note" ? t("Há uma resposta não enviada.") : t("Há uma nota interna não salva.")}
            </span>
            <span className="shrink-0 font-medium text-foreground underline">{t("Abrir")}</span>
          </button>
        )}
        {/*
          A FAIXA DA CITAÇÃO — o que o atendente escolheu responder.

          Fica ACIMA do campo, como no WhatsApp, e não dentro dele: o texto
          citado pode ter várias linhas, e empurrá-lo para dentro do campo faria
          o que se digita disputar espaço com o que se cita.

          `line-clamp-2` porque o objetivo é reconhecer qual mensagem é, não
          relê-la — ela está logo acima, no fio.
        */}
        {respondendo && mode === "reply" && (
          <div className="mb-1 flex items-start gap-2 rounded-md border-l-2 border-primary bg-muted/60 px-2 py-1.5">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-primary">
                {respondendo.direction === "outbound" ? t("Você") : t("Cliente")}
              </div>
              <div className="line-clamp-2 text-xs text-muted-foreground">
                {respondendo.type === "contact"
                  ? resolveSharedContact(respondendo)?.name || t("Contato")
                  : respondendo.body?.trim() || t("(sem texto)")}
              </div>
            </div>
            <button
              type="button"
              onClick={onCancelarResposta}
              aria-label={t("Cancelar resposta")}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:size-auto lg:p-0.5"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
        )}
        {/* A BARRA DE RECURSOS (#2833) — um botão por título cadastrado. O clique
            NÃO envia: entrega o recurso ao MESMO `applyTemplate` que o `/` usa.
            Texto cai no campo editável; mídia (imagem OU áudio) entra na fila de
            anexos, com prévia e legenda — não há barra de anexo própria. */}
        {agendando && agendaAqui && (
          <div className="mb-1 space-y-1.5">
            <SeloDeAgendamento
              quando={agendaAqui.quando}
              fuso={fusoDaOrganizacao}
              repeticao={agendaAqui.repeticao ?? null}
              onTirar={tirarAgendamento}
            />
            {exigenciaDoAgendamento?.tipo === "modelo_obrigatorio" && (
              <ModeloDoAgendamento
                key={`${conversationId}:${agendaAqui.quando.toISOString()}`}
                provider={provider}
                channelSessionId={channelSessionId}
                onChange={setModeloAgendado}
              />
            )}
            {exigenciaDoAgendamento?.tipo === "sem_saida_fora_da_janela" && (
              <p role="status" className="text-xs text-warning-fg">
                {t("A janela de 24 horas estará fechada nesse horário e este canal não envia modelo: a mensagem só sai se o cliente escrever antes.")}
              </p>
            )}
          </div>
        )}
        {mode === "reply" && (
          <PainelDeMensagens
            // Remonta por conversa: busca, aba, modelo escolhido e valores da
            // conversa anterior não sobrevivem à troca.
            key={conversationId}
            aberto={painelAberto && !isDisabled}
            onFechar={fecharPainel}
            conversationId={conversationId}
            provider={provider}
            channelSessionId={channelSessionId}
            podeGerenciar={podeGerenciarMensagens}
            onInserir={(resposta) => void applyTemplate(resposta)}
          />
        )}
        {!celular && barraDeRecursos}
        {celular && armadaAqui && (
          <div className="mb-1 flex items-center gap-2 rounded-md bg-muted/60 pl-2 text-xs font-medium">
            <PencilSimple size={16} className="shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">{t("Enviar sem assinatura")}</span>
            <button
              type="button"
              aria-label={t("Voltar a enviar com assinatura")}
              onClick={() => setSemAssinaturaArmada(false)}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X size={16} aria-hidden />
            </button>
          </div>
        )}
        {celular ? (
          linhaDoCelular
        ) : (
        <div data-rd-chat={rd("caixa")} className="flex flex-wrap items-end gap-2">
          {/* O "+" existe nos DOIS modos desde a F3 da #1863: em "Nota interna"
              ele abre o mesmo menu, com as DUAS primeiras opções — foto/vídeo e
              documento — porque a nota passou a aceitar anexo. A terceira
              (Contato) some: cartão de contato é `type: "contact"`, uma MENSAGEM
              para o cliente, e nota com cartão de contato não existe. O `disabled`
              continua o de sempre: em modo nota `respostaBarrada` é só
              `isDisabled`, e a janela fechada barra a resposta, não a nota.
              Hiperbold: na resposta, o canal decide o que o menu oferece
              (`anexosOferecidos(provider)`); a nota é interna e não depende do canal. */}
          <div
            data-composer-secundarios
            // Só um agrupador: `contents` não cria caixa e a linha é a de sempre. O
            // `hidden` cobre o instante antes de a página hidratar no celular.
            className={redesignLigado ? "contents" : "hidden sm:contents"}
          >
          {anexar}
          {emoji}
          {/*
            O BOTÃO DE ÍCONE DA ASSISTÊNCIA (issue #3027) — "Sugerir resposta",
            o mesmo gesto do bloco, no lugar onde ele NÃO custa faixa nenhuma:
            junto do "+" e do emoji, na linha do campo.

            Os dois nunca aparecem juntos: com sugestão montada, o bloco traz o
            próprio botão de texto; sem sugestão, fica só este ícone. Ninguém
            escolhe entre dois botões iguais.

            O clique gera pelo MESMO `POST /conversations/:id/draft-reply` do
            bloco; o rascunho criado entra pelo `invalidateQueries` da chave
            compartilhada, e é isso que monta o bloco com o texto e as ações. O
            texto NÃO é despejado no campo: quem revisa e decide é o bloco, e ter
            o mesmo texto nos dois lugares diria duas vezes a mesma coisa.
          */}
          {mode === "reply" && (
            <button
              ref={botaoDoPainelRef}
              type="button"
              data-botao-painel-de-mensagens
              aria-label={t("Mensagens rápidas e modelos")}
              aria-expanded={painelAberto}
              aria-haspopup="dialog"
              title={t("Mensagens rápidas e modelos")}
              disabled={isDisabled}
              onClick={() => (painelAberto ? fecharPainel() : setPainelAberto(true))}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 lg:size-8"
            >
              <Quotes size={18} aria-hidden />
            </button>
          )}
          {!redesignLigado && agendarNo}
          {redesignLigado && mode === "reply" && active && anexos.voz && (
            <AudioRecorder conversationId={conversationId} disabled={respostaBarrada} discreto onGravando={aoGravar} />
          )}
          {sugerir}
          </div>
          <CampoEEnvio solto={redesignLigado}>
          {campoDeTexto}
          {redesignLigado && agendarNo && (
            <span data-rd-chat="agendar">{agendarNo}</span>
          )}
          {redesignLigado || (!gravando && (text.trim() || mode === "note" || armadaAqui)) ? (
            ofereceSemAssinatura ? (
              <span data-rd-chat={rd("enviar-grupo")} className="inline-flex shrink-0 items-center">
                {botaoEnviar}
                {armadaAqui ? (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="shrink-0"
                    onClick={() => setSemAssinaturaArmada(false)}
                    aria-label={t("Voltar a enviar com assinatura")}
                    title={t("Voltar a enviar com assinatura")}
                  >
                    <X size={16} aria-hidden />
                  </Button>
                ) : (
                  <OpcoesDeEnvio
                    disabled={envioTravado}
                    atalho={ehMac ? "⌘⇧↵" : "Ctrl+Shift+Enter"}
                    onSemAssinatura={() => handleSubmit(true)}
                  />
                )}
              </span>
            ) : (
              botaoEnviar
            )
          ) : (
            active && anexos.voz && <AudioRecorder conversationId={conversationId} disabled={respostaBarrada} onGravando={aoGravar} />
          )}
          </CampoEEnvio>
        </div>
        )}
      </div>
      <AttachmentPreviewDialog
        files={pendingFiles}
        legendaInicial={legendaInicial}
        notaInterna={pendingEm === "note"}
        agendando={agendando && pendingEm === "reply"}
        bloqueado={faltaModeloNoAgendamento}
        erro={erroDoAnexoAgendado ? t("Não foi possível enviar o arquivo. Tente de novo.") : null}
        sending={upload.isPending || send.isPending || createNote.isPending || agendar.isPending}
        onCancel={() => {
          setErroDoAnexoAgendado(false);
          const devolver = legendaInicial;
          setPendingFiles([]);
          setLegendaInicial(null);
          // Cancelar a prévia DEVOLVE o texto ao campo (#2526): ele estava ali
          // como legenda da imagem que não vai sair, e sumir com o que o
          // operador acabou de decidir não enviar seria perder a única cópia do
          // texto escolhido no menu.
          if (devolver) escreverNoCampo(devolver);
        }}
        onRemove={(indice, caption) => {
          const resto = pendingFiles.filter((_, i) => i !== indice);
          // Sobra SEM anexo que leve legenda — fila vazia ou só de áudio — é
          // nada a legendar: o texto volta para o campo, como no cancelar, para
          // o que o operador escreveu não sumir junto com o último anexo que o
          // levaria (#3151). Tirar a imagem de uma fila [imagem, áudio] é
          // exatamente este caminho. Na NOTA o texto é o corpo dela e vale com
          // áudio também: só a fila vazia o devolve.
          if (resto.length === 0 || (pendingEm !== "note" && indiceDaLegenda(resto) === -1)) {
            setPendingFiles(resto);
            setLegendaInicial(null);
            // Sem foco: o diálogo continua ABERTO com o áudio que sobrou.
            if (caption) escreverNoCampo(caption, false);
            return;
          }
          // A legenda editada sobrevive à troca da fila (o diálogo a repõe a
          // partir de `legendaInicial` sempre que a fila muda).
          setLegendaInicial(caption);
          setPendingFiles(resto);
        }}
        onSend={(caption) => {
          // A BIFURCAÇÃO (#1863, F3) — e ela é decidida pelo modo CONGELADO NA
          // ESCOLHA (`pendingEm`), não pelo modo de agora.
          //
          //   reply  → upload em `whatsapp-media` + `useSendMessage`: exatamente
          //            o que era antes, byte por byte. Nada aqui mudou para o
          //            cliente.
          //   note   → upload em `internal-media` + `useCreateNote`, com o trio
          //            como `anexo`. Não existe passo de envio: a nota não é
          //            mensagem, não tem `type`, não tem destino no WhatsApp.
          //
          // O tratamento de erro continua o de sempre: falha de upload mostra o
          // toast do próprio hook e o diálogo fica aberto, nos dois casos.
          if (agendando && pendingEm === "reply") void agendarAnexo(caption);
          else enviarAnexos(caption);
        }}
      />
      <ContactPickerDialog
        open={contactPickerOpen}
        onOpenChange={setContactPickerOpen}
        excludeContactId={currentContactId}
        sending={send.isPending}
        onPick={(payload) => {
          send.mutate(
            {
              conversation_id: conversationId,
              type: "contact",
              metadata: payload.contactId
                ? { shared_contact_id: payload.contactId }
                : {
                    shared_contact: {
                      name: payload.name,
                      phone_number: payload.phone_number,
                    },
                  },
            },
            { onSuccess: () => setContactPickerOpen(false) },
          );
        }}
      />
      {productPickerOpen && (
        <EnvioDeProdutos
          conversationId={conversationId}
          contactId={currentContactId}
          aceitaImagem={anexos.imagem}
          onFechar={() => setProductPickerOpen(false)}
          onInsertText={(textoProduto) => {
            setText((atual) => (atual.trim() ? `${atual}\n\n${textoProduto}` : textoProduto));
            requestAnimationFrame(() => {
              taRef.current?.focus();
              autoresize();
            });
          }}
        />
      )}
    </>
  );
});
