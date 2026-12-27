"use client";

import { CartaoDaCarteira } from "@/components/contacts/CartaoDaCarteira";
import { RoteirosDoContato } from "@/components/contacts/RoteirosDoContato";
import { AcervoSearch } from "./AcervoSearch";
import { LeadEnrichment, type DadoDaEmpresaNaTela } from "./LeadEnrichment";
import { useBuscarDadosDaEmpresa } from "@/hooks/contacts/useBuscarDadosDaEmpresa";
import type { StatusDoEnriquecimento } from "@/lib/enriquecimento/regras";
import { AnuncioDoContato, type AnuncioDeOrigem, type AnuncioMaisRecente } from "./AnuncioDoContato";
import { UltimasComprasDoContato } from "@/components/contacts/UltimasCompras";
import type { PersonalizacaoProspeccao } from "@/lib/prospecting/personalizar";
import { useAuth, usePermission } from "@/hooks/auth/AuthProvider";
import { roleAtLeast } from "@/lib/auth/types";
import { papelPode } from "@/lib/permissoes/resolver";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { formatValorDoNegocio } from "@/lib/money";

import type { Locale } from "date-fns";
import Link from "next/link";
import { useT } from "@/hooks/i18n/useT";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { format } from "date-fns";
import { ChipDeEtiqueta } from "@/components/tags/ChipDeEtiqueta";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { AnotacoesDoCliente } from "@/components/inbox/AnotacoesDoCliente";
import { Tag, Receipt, Users, ArrowRight, CaretDoubleLeft, CaretDoubleRight, CaretLeft, CaretRight } from "@/lib/ui/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { agendarRecargaDasConversas } from "@/hooks/inbox/recargaDasConversas";
import type { Contact } from "@/lib/types/contacts";
import { apiClient } from "@/lib/api/client";
import { toast } from "sonner";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import { activityLabel, actorLabel, actorShape } from "@/lib/leads/activity-vocabulary";
import { SeloDeIA } from "@/components/leads/SeloDeIA";
import { soChavesAlteradas } from "@/lib/leads/custom-fields-so-diff";
import { rotuloDaRecorrencia } from "@/lib/leads/valor-recorrente";
import { ContactTagsEditor } from "./ContactTagsEditor";
import { TarefasDaDemanda } from "./TarefasDaDemanda";
import { PainelDoContato } from "./PainelDoContato";
import { FollowupDoContato } from "./FollowupDoContato";
import { DialogoDosModulos } from "./DialogoDosModulos";
import { PainelDoContatoAbas } from "./painel-do-contato-abas";
import { corDaEtapaValida } from "@/lib/kanban/cor-da-coluna";
import { RegistrarEvento } from "@/components/kanban/RegistrarEvento";
import {
  modulosPadrao,
  type IdModuloDaLateral,
  type ModuloDaLateral,
} from "@/lib/inbox/modulos-da-lateral";
import { useDefaultPipeline } from "@/hooks/pipelines/useDefaultPipeline";
import { LoseLeadDialog } from "@/components/kanban/LoseLeadDialog";
import { NewLeadDialog } from "@/components/kanban/NewLeadDialog";
import { MoveToOtherPipelineDialog } from "@/components/kanban/MoveToOtherPipelineDialog";
import { CustomFieldsEditor, type CustomFieldDef } from "@/components/contacts/CustomFieldsEditor";
import { useEditLead } from "@/hooks/kanban/useUpdateLead";
import { useBulkAction } from "@/hooks/kanban/useBulkAction";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { BloqueioDoBotao } from "@/lib/billing/planos/estado-do-bloqueio";
import { PROXIMO_PASSO_DA_MENSAGEM_NOVA } from "@/lib/atendimento/proximo-passo-padrao";
import { rotuloParaAEquipe } from "@/lib/contacts/rotulo-do-contato";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { AtalhosDoNegocio } from "@/components/kanban/AtalhosDoCard";
import type { AtalhoDoCard } from "@/lib/leads/atalhos-do-card";
import { corDoAvatar, useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { iniciaisDoNome } from "@/lib/ui/iniciais";
import { padraoDiaEMes } from "@/lib/i18n/datas";

interface Props {
  conversation: ConversationWithContact | null;
  /** Fase F3, tarefa 9: item "leads" da matriz do plano, para o "Novo Lead" deste painel. */
  bloqueio?: BloqueioDoBotao;
  /**
   * O painel inteiro recolhido (issue #3004): em vez do conteúdo, desenha só o
   * trilho com o botão de expandir — e a tela (`InboxLayout`) devolve a largura
   * ao fio da conversa. São DOIS valores, um estado: `recolhido` diz como
   * desenhar, `onAlternarRecolhido` diz se há controle.
   */
  recolhido?: boolean;
  /**
   * O clique do controle. Só existe na coluna do desktop: o painel do celular
   * abre dentro de um `Sheet`, que já tem o próprio gesto de fechar — por isso o
   * controle é OPCIONAL, como o `showCollapseControl` do menu da esquerda, e o
   * `Sheet` do Inbox não o passa.
   */
  onAlternarRecolhido?: () => void;
  /**
   * Os módulos que ESTA pessoa escolheu mostrar, na ordem dela (#3008), já
   * lidos no servidor (`app/app/inbox/page.tsx`) para o primeiro paint sair
   * certo. Ausente = o padrão do produto, que é a lateral de hoje: quem nunca
   * abriu o diálogo não pode ver a tela mudar por causa desta feature.
   */
  modulosIniciais?: ModuloDaLateral[];
}

interface LeadRow {
  id: string;
  title: string;
  status: string;
  value_cents: number | null;
  /** Mensalidade do negócio (fatia 1 da #3602); `null`/ausente = sem recorrência. */
  recurring_value_cents?: number | null;
  recurring_period?: string | null;
  recurring_months?: number | null;
  currency: string | null;
  updated_at: string;
  pipeline_id: string;
  custom_fields: Record<string, unknown> | null;
  field_defs: CustomFieldDef[];
  funil_nome: string | null;
  etapa_nome: string | null;
  /** Etiquetas do NEGÓCIO (`crm_leads.tags`) — não aparecem no painel (moram no contato). */
  tags?: string[] | null;
  stage_id?: string;
  /** As etapas ativas do funil, na ordem do quadro (rota crm-summary). */
  etapas_do_funil?: Array<{ id: string; name: string; is_won: boolean; is_lost: boolean; cor?: string }>;
  motivos_de_perda?: string[];
  /**
   * Os atalhos do card do funil deste negócio (#3487) — o MODELO de link, como
   * está em `crm_pipelines.settings.atalhos`. O painel do Inbox não tem o quadro
   * em cache, então a rota `crm-summary` manda junto.
   */
  atalhos?: AtalhoDoCard[];
}

interface OrderRow {
  id: string;
  external_id: string | null;
  status: string | null;
  total_cents: number | null;
  currency: string | null;
  created_at: string;
}

interface ActivityRow {
  id: string;
  type: string;
  source_module: string;
  performed_at: string;
  payload: Record<string, unknown> | null;
  /** 0071 — o porquê legível e quem agiu. */
  reason: string | null;
  actor_kind: string | null;
  /**
   * O NOME de quem agiu. `actor_kind` responde "uma pessoa ou o agente?"; esta
   * responde "qual pessoa?" — e é a diferença entre "Transferiu a conversa ·
   * Você/time" e "Transferiu a conversa · Maria Silva", que é a pergunta que o
   * painel existe para responder. `null` é estado declarado (sem service role),
   * e aí a linha volta ao rótulo genérico.
   */
  performed_by_name?: string | null;
  /** Agente de IA envolvido (inclusive em ação `system` sem lastro) e o nome dele. */
  actor_agent_id?: string | null;
  actor_agent_name?: string | null;
}

/**
 * Passo 4 do cap. 5 — a demanda no lugar onde o humano atende.
 *
 * As outras três listas contam o que já aconteceu (negócio, pedido, histórico).
 * Esta conta o que **ainda não acabou**, que é a pergunta que a pessoa do outro
 * lado está fazendo. Sem ela, o atendente encerra a conversa sem saber que a
 * demanda continua aberta e sem próximo passo — e o vazamento só reaparece
 * depois, como número numa métrica que ele não abre.
 */
interface DemandaRow {
  id: string;
  revision: number;
  aberta_em: string;
  origem: string;
  estado: string;
  proximo_passo: string | null;
  proximo_passo_em: string | null;
  prazo_em: string | null;
}

interface DesfechoDraft {
  conversationId: string;
  contactId: string;
  demandaId: string;
  revision: number;
  desfecho: string;
  salvando: boolean;
}

function EncerrarDemanda({ draft, onAbrir, onAlterar, onFechar, onPronto }: {
  draft: DesfechoDraft | null;
  onAbrir: () => void;
  onAlterar: (patch: Partial<Pick<DesfechoDraft, "desfecho" | "salvando">>) => void;
  onFechar: () => void;
  onPronto: () => void;
}) {
  const t = useT();
  if (!draft) return <Button size="sm" variant="ghost" onClick={onAbrir}>{t("Encerrar demanda")}</Button>;
  return <form className="mt-2 space-y-2" onSubmit={async (event) => {
    event.preventDefault(); onAlterar({ salvando: true });
    try {
      await apiClient.patch(`/api/v1/demandas/${draft.demandaId}`, { action: "encerrar", desfecho: draft.desfecho, expected_revision: draft.revision });
      toast.success(t("Desfecho registrado.")); onFechar(); onPronto();
    } catch { toast.error(t("Não foi possível encerrar. Cancele esta edição e abra novamente para revisar o desfecho.")); onPronto(); }
    finally { onAlterar({ salvando: false }); }
  }}>
    <label className="block">{t("Desfecho")}
      <select aria-label={t("Desfecho da demanda")} className="mt-1 w-full rounded-md border bg-background p-2" value={draft.desfecho} onChange={(e) => onAlterar({ desfecho: e.target.value })}>
        <option value="resolvida">{t("Resolvida")}</option><option value="convertida">{t("Convertida")}</option>
        <option value="nao_procede">{t("Não procede")}</option><option value="encerrada_pelo_cliente">{t("Encerrada pelo cliente")}</option>
        <option value="perdida">{t("Perdida")}</option><option value="expirada_sem_resposta">{t("Expirada sem resposta")}</option>
      </select>
    </label>
    <p>{t("Registra o resultado desta demanda. As conversas dos outros canais permanecem disponíveis.")}</p>
    <Button size="sm" disabled={draft.salvando} type="submit">{t("Confirmar desfecho")}</Button>
    <Button size="sm" variant="ghost" type="button" disabled={draft.salvando} onClick={onFechar}>{t("Cancelar")}</Button>
  </form>;
}

const DESFECHO_LEGIVEL: Record<string, string> = {
  resolvida: "Resolvida", convertida: "Convertida", nao_procede: "Não procede",
  encerrada_pelo_cliente: "Encerrada pelo cliente", perdida: "Perdida", expirada_sem_resposta: "Expirada sem resposta",
};

/** Vocabulário de quem atende, não o do banco. */
const ESTADO_LEGIVEL: Record<string, string> = {
  aberta: "Aberta",
  em_atendimento: "Em atendimento",
  aguardando_cliente: "Aguardando o cliente",
};

function horasDesde(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000));
}

/**
 * Marcar o próximo passo, no lugar onde o atendente já está.
 *
 * Fica FECHADO por padrão: a lista costuma ter mais de uma demanda, e um campo
 * de texto aberto em cada uma transformaria a seção de contexto em formulário.
 * O botão é a promessa; o campo aparece quando alguém aceita.
 *
 * Sem data de propósito nesta superfície. Obrigar hora aqui faria o atendente
 * inventar uma para se livrar do campo — e data inventada é pior que ausente,
 * porque o Radar passa a cobrar no dia errado. A rota aceita
 * `proximo_passo_em`; quem precisa de compromisso datado usa o retorno.
 */
function MarcarProximoPasso({ demandaId, onPronto }: { demandaId: string; onPronto: () => void }) {
  const t = useT();
  const [aberto, setAberto] = useState(false);
  const [texto, setTexto] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function salvar() {
    const passo = texto.trim();
    if (passo.length < 3) return;
    setSalvando(true);
    try {
      await apiClient.patch(`/api/v1/demandas/${demandaId}`, { proximo_passo: passo });
      setAberto(false);
      setTexto("");
      onPronto();
    } catch {
      // Falha NÃO fecha o campo: fechar devolveria a tela ao estado de sucesso
      // e o texto se perderia sem que ninguém tivesse gravado nada.
      toast.error(t("Não consegui salvar o próximo passo. Tente de novo."));
    } finally {
      setSalvando(false);
    }
  }

  if (!aberto) {
    return (
      <Button
        size="sm"
        variant="outline"
        className="mt-1.5 h-11 text-xs lg:h-7"
        data-testid="marcar-proximo-passo"
        onClick={() => setAberto(true)}
      >
        {t("Marcar próximo passo")}
      </Button>
    );
  }

  return (
    <div className="mt-1.5 space-y-1.5">
      <input
        autoFocus
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void salvar();
          if (e.key === "Escape") setAberto(false);
        }}
        maxLength={500}
        placeholder={t("O que acontece a seguir?")}
        aria-label={t("Próximo passo desta demanda")}
        data-testid="campo-proximo-passo"
        className="w-full rounded-md border border-input bg-background px-2 py-1 text-base focus:outline-hidden focus:ring-1 focus:ring-ring md:text-xs"
      />
      <div className="flex gap-1.5">
        <Button
          size="sm"
          className="h-11 text-xs lg:h-7"
          disabled={salvando || texto.trim().length < 3}
          data-testid="salvar-proximo-passo"
          onClick={() => void salvar()}
        >
          {salvando ? t("Salvando…") : t("Salvar")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="h-11 text-xs lg:h-7"
          onClick={() => setAberto(false)}
        >
          {t("Cancelar")}
        </Button>
      </div>
    </div>
  );
}

/** A moeda do negócio decide o formato, nunca o idioma da tela. */
function formatMoney(cents: number | null, currency: string | null): string {
  if (cents == null) return "—";
  return formatValorDoNegocio(cents, currency ?? "BRL");
}

function shortDate(iso: string, locale: Locale): string {
  return format(new Date(iso), `${padraoDiaEMes(locale)}/yy HH:mm`, { locale: locale });
}

/**
 * O que cada seção mostra quando não tem lista para mostrar.
 *
 * Peça única porque são TRÊS seções tomando a MESMA decisão — e foi por essa
 * decisão viver repetida em três lugares que as três mentiam juntas.
 *
 * Fora do componente de propósito: declarada dentro do corpo, ela vira um tipo
 * novo a cada render e o React remonta a peça inteira. O linter reprovou, com
 * razão — e eu tinha notado o cheiro e seguido em frente.
 *
 * Erro sem saída também é beco, por isso o botão.
 */
function SemLista({
  vazio,
  erro,
  onTentarDeNovo,
}: {
  vazio: string;
  erro: boolean;
  onTentarDeNovo: () => void;
}) {
  const t = useT();
  if (!erro) return <p className="mt-2 text-xs text-muted-foreground">{t(vazio)}</p>;
  return (
    <div className="mt-2 space-y-1">
      <p className="text-xs text-error-fg">{t("Não consegui ler estes dados.")}</p>
      <Button size="sm" variant="outline" onClick={onTentarDeNovo}>
        {t("Tentar de novo")}
      </Button>
    </div>
  );
}

/**
 * Só os campos do funil, no lugar onde a conversa acontece.
 *
 * Título e valor já têm casa no dossiê. Quem atende descobre o dado
 * customizado (CPF, plano, endereço) aqui — e tinha de ir no Kanban gravar.
 * As etiquetas são as do contato, no editor do próprio painel.
 */
/**
 * O banco guarda `open`/`won`/`lost`; a tela mostrava a palavra crua (#943).
 *
 * ⚠️ NÃO troque "Ganho"/"Perdido" por `crm_pipelines.vocabulary` sem antes
 * mudar o que essa coluna guarda. O DEFAULT dela é o de e-commerce (`won:
 * Pago`, `lost: Cancelado`, supabase/baseline.sql) e nenhum caminho normal a
 * reescreve: o onboarding troca só as ETAPAS pelo quadro do ramo
 * (`fn_aplicar_quadro_do_onboarding` atualiza nome e slug do funil), e
 * `POST /api/v1/pipelines` não a preenche — quem escreve é só a tela Etapas do
 * funil, à mão. Lida daqui, ela faria uma clínica recém-instalada ver "Pago"
 * ao lado de "Consulta marcada". Guardado em
 * tests/unit/inbox-leads-recentes-com-funil.test.tsx.
 */
const STATUS_DO_LEAD: Record<string, string> = { open: "Aberto", won: "Ganho", lost: "Perdido" };

/** "Funil · Etapa" — sem isto dois leads de mesmo título ficam idênticos (#943). */
function ondeEstaOLead(l: LeadRow): string {
  return [l.funil_nome, l.etapa_nome].filter(Boolean).join(" · ");
}

/**
 * `line-clamp-2`, não `truncate` — e a diferença não depende de medir pixel.
 *
 * `truncate` corta numa linha só, e corte de texto some pela DIREITA: a metade
 * perdida é sempre a ETAPA, que é justamente a que diz onde o negócio está.
 * "Funil de Vendas Consultivas B2B · Proposta enviada" nesta coluna de 296px
 * viraria "Funil de Vendas Consul…" — o operador lê o funil, que ele já sabia,
 * e perde a etapa, que é o dado novo. A medida por ferramenta diria a partir de
 * QUE largura isso acontece; não muda QUAL metade morre, que é o defeito.
 *
 * Duas linhas dobram o orçamento sem mexer no texto (mesmo uso que
 * `Composer.tsx:259` e `MessageBubble.tsx:193` já fazem), e o `title` devolve a
 * frase inteira no hover para o resto — com o nome do funil cortado não há
 * outro lugar na tela onde lê-lo.
 *
 * ⚠️ NÃO medido: a largura em que a segunda linha também estoura, e o
 * comportamento em tela de celular (onde não há hover). Fica para quem rodar a
 * spec de tela com `getBoundingClientRect`.
 */
const CLASSES_DE_ONDE_ESTA = "line-clamp-2 text-muted-foreground";

/**
 * As tags do NEGÓCIO saíram do painel (parte 2a da unificação das etiquetas no
 * contato): todo negócio daqui é do contato da conversa, e a etiqueta dele mora
 * no CONTATO — a mesma caixa que o editor do painel já mostra e edita. Mostrar a
 * coluna crua do negócio ao lado repetiria a etiqueta ou mostraria a velha.
 */
function InboxLeadEditor({
  leads,
  selecionadoId,
  onSelecionar,
  onSalvo,
  podeLevarParaOutroFunil,
  onTrocouDeNegocio,
}: {
  leads: LeadRow[];
  selecionadoId: string | null;
  onSelecionar: (id: string) => void;
  onSalvo: () => void;
  /** Mesmo portão do Kanban (`negocios.mover`) — ver `LevarParaOutroFunil`. */
  podeLevarParaOutroFunil: boolean;
  /** Recarrega o resumo e deixa o negócio NOVO (se algum nasceu) virar o ativo. */
  onTrocouDeNegocio: () => void;
}) {
  const t = useT();
  const rd = useMarcaDoChat();
  const ativo = leads.find((l) => l.id === selecionadoId) ?? leads[0]!;
  const status = (l: LeadRow) => t(STATUS_DO_LEAD[l.status] ?? l.status);
  /**
   * A MENSALIDADE do negócio, ao lado do valor único (fatia 1 da #3602).
   *
   * A régua é a mesma do card (`rotuloDaRecorrencia`), e `null` quando não há
   * recorrência: negócio de valor único continua mostrando um número só — a
   * mesma tela de antes. `sufixo` entra traduzido porque a frase é da tela, e a
   * regra de qual texto cabe em qual periodicidade é do módulo puro.
   */
  const recorrenteDoNegocio = (l: LeadRow) =>
    rotuloDaRecorrencia(l.recurring_value_cents, l.recurring_period, l.currency ?? "BRL", {
      sufixo: t("/mês"),
    });

  return (
    <div className="mt-2 space-y-2">
      {leads.length > 1 && (
        <ul className="space-y-1">
          {leads.map((l) => {
            const marcado = l.id === ativo.id;
            return (
              <li key={l.id}>
                <button
                  type="button"
                  data-testid={`inbox-lead-${l.id}`}
                  aria-pressed={marcado}
                  onClick={() => onSelecionar(l.id)}
                  className={cn(
                    "w-full rounded-md border p-2 text-left text-xs",
                    marcado ? "border-accent bg-accent/10" : "border-border",
                  )}
                >
                  <div className="truncate font-medium">{l.title}</div>
                  <div className={CLASSES_DE_ONDE_ESTA} title={ondeEstaOLead(l)}>
                    {ondeEstaOLead(l)}
                  </div>
                  <div className="text-muted-foreground">
                    {status(l)} · {formatMoney(l.value_cents, l.currency)}
                    {/* A MENSALIDADE ao lado do valor único (fatia 1 da #3602):
                        os dois aparecem, e o negócio de valor único fica sem
                        este trecho — nada de "/mês" inventado. */}
                    {recorrenteDoNegocio(l) && (
                      <span className="ml-1" data-testid={`inbox-lead-recorrente-${l.id}`}>
                        + {recorrenteDoNegocio(l)}
                      </span>
                    )}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {leads.length === 1 && rd("negocio-unico") ? (
        /* Redesign (onda 7, v49): título e valor na mesma linha, em negrito;
           situação e "funil · etapa" embaixo. Mesmos dados e `data-testid`. */
        <div data-testid="inbox-lead-unico" data-rd-chat={rd("negocio-unico")} className="space-y-1 text-xs">
          <div data-rd-chat={rd("negocio-linha")} className="flex items-start justify-between gap-3 text-sm font-semibold text-text">
            <span className="min-w-0 wrap-anywhere">{ativo.title}</span>
            <span data-testid="inbox-lead-unico-valor" className="shrink-0 text-right tabular-nums">
              {formatMoney(ativo.value_cents, ativo.currency)}
              {recorrenteDoNegocio(ativo) && <> + {recorrenteDoNegocio(ativo)}</>}
            </span>
          </div>
          <p className="text-muted-foreground">{status(ativo)}</p>
          <p className={CLASSES_DE_ONDE_ESTA} title={ondeEstaOLead(ativo)}>
            {ondeEstaOLead(ativo)}
          </p>
        </div>
      ) : null}
      {leads.length === 1 && !rd("negocio-unico") && (
        <div data-testid="inbox-lead-unico" className="text-xs text-muted-foreground">
          <p>{ativo.title} · {status(ativo)}</p>
          {/* O valor do negócio — único e recorrente — também no caso de UM só
              negócio, que antes não mostrava valor nenhum no painel (fatia 1
              da #3602: quem atende precisa ver o contrato sem abrir o quadro). */}
          <p data-testid="inbox-lead-unico-valor">
            {formatMoney(ativo.value_cents, ativo.currency)}
            {recorrenteDoNegocio(ativo) && <> + {recorrenteDoNegocio(ativo)}</>}
          </p>
          <p className={CLASSES_DE_ONDE_ESTA} title={ondeEstaOLead(ativo)}>
            {ondeEstaOLead(ativo)}
          </p>
        </div>
      )}
      {/*
        A ETAPA DO NEGÓCIO SAI DAQUI (oficial #5472, item 8): ela é o dado mais
        usado por quem vende e passou a viver no cartão em destaque da aba
        Resumo, que abre sem rolar. Continua o MESMO componente
        (`EtapaDoNegocio`), uma vez só na tela — duplicar o seletor daria dois
        combobox com o mesmo nome acessível e duas leituras do mesmo negócio.
      */}
      {/*
        ABRIR O NEGÓCIO NO QUADRO DO FUNIL (issue #3004).

        Antes, ir do atendimento ao card exigia sair do Inbox, abrir o quadro e
        procurar o negócio na mão — trabalho que o próprio sistema já sabia fazer:
        a rota do funil entende `?lead=`, o MESMO parâmetro que
        `app/app/leads/[id]/page.tsx` já usa para jogar quem chega pela captação
        direto no negócio (`KanbanBoard.leadInicial` abre o dossiê do card). Aqui
        só se reusa essa âncora com o `pipeline_id` do negócio ativo — nada novo
        de rota, nada de quadro reimplementado.
      */}
      <Button asChild size="sm" variant="outline" className="h-11 w-full text-xs lg:h-7">
        <Link
          href={`/app/pipelines/${ativo.pipeline_id}?lead=${ativo.id}`}
          data-testid="inbox-abrir-no-funil"
        >
          <ArrowRight size={12} className="mr-1" weight="regular" aria-hidden />
          {t("Abrir no funil")}
        </Link>
      </Button>
      <LevarParaOutroFunil
        key={`levar-${ativo.id}`}
        lead={ativo}
        podeLevar={podeLevarParaOutroFunil}
        onTrocouDeNegocio={onTrocouDeNegocio}
      />
      <CamposDoFunil
        key={`${ativo.id}-${ativo.pipeline_id}`}
        leadId={ativo.id}
        pipelineId={ativo.pipeline_id}
        fieldDefs={ativo.field_defs ?? []}
        valores={ativo.custom_fields}
        onSalvo={onSalvo}
      />
    </div>
  );
}

/**
 * O NEGÓCIO EM DESTAQUE, na primeira aba (oficial #5472, item 8).
 *
 * É o dado mais usado por quem vende — o negócio, onde está no funil, o valor e
 * a ETAPA, alterável aqui mesmo — e ele ficava no fim de uma coluna de ~3.700
 * px, dentro de "Negócios recentes". A aba Resumo abre com ele, então o cartão
 * aparece sem rolar. A etapa leva a COR dela (a mesma do quadro do funil): um
 * ponto no rótulo e a borda do cartão.
 *
 * Nada de seletor novo: quem move a etapa continua sendo o `EtapaDoNegocio`
 * (mesma rota, `/api/v1/leads/bulk` ação `move`), agora montado aqui — e só
 * aqui, para não haver dois combobox com o mesmo nome acessível.
 */
function NegocioEmDestaque({ lead, onMovido }: { lead: LeadRow; onMovido: () => void }) {
  const t = useT();
  const rd = useMarcaDoChat();
  const corCrua = lead.etapas_do_funil?.find((e) => e.id === lead.stage_id)?.cor;
  const cor = corDaEtapaValida(corCrua) ? corCrua : undefined;
  return (
    <section
      data-testid="inbox-negocio-em-destaque"
      data-rd-chat={rd("negocio-destaque")}
      data-etapa-com-cor={cor ? "sim" : undefined}
      className={cn("rounded-lg border bg-accent/5 p-3", cor ? "border-l-4" : "border-accent/40")}
      style={cor ? { borderColor: cor } : undefined}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-xs font-semibold text-text">{t("Negócio em destaque")}</h3>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {formatMoney(lead.value_cents, lead.currency)}
        </span>
      </div>
      <p className="mt-1 truncate text-sm font-medium" title={lead.title}>
        {lead.title}
      </p>
      <p
        className={cn(CLASSES_DE_ONDE_ESTA, "flex items-center gap-1.5")}
        title={ondeEstaOLead(lead)}
        data-rd-chat={rd("negocio-etapa")}
      >
        {cor ? (
          <span
            data-testid="inbox-negocio-em-destaque-cor"
            aria-hidden
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: cor }}
          />
        ) : null}
        <span className="min-w-0">{ondeEstaOLead(lead)}</span>
      </p>
      <div className="mt-2">
        {/* O funil entra na chave: levar para outro funil mantém o MESMO id, e o
            seletor de etapa precisa nascer de novo com o funil novo. */}
        <EtapaDoNegocio key={`destaque-etapa-${lead.id}-${lead.pipeline_id}`} lead={lead} onMovido={onMovido} />
      </div>
    </section>
  );
}

/**
 * Mover o negócio de etapa SEM sair da conversa — ex.: passar a "Pedido
 * confirmado" quando o cliente confirma pelo WhatsApp. Antes só dava pelo quadro
 * do funil: quem atendia tinha de sair da conversa, achar o card e arrastá-lo.
 *
 * Usa o MESMO caminho do "Mover para…" do quadro (`/api/v1/leads/bulk`, que
 * posiciona o card no banco e emite atividade, evento e auditoria), então a
 * etapa que avisa na Central avisa igual. A etapa de PERDA aparece também, mas
 * não move direto: ela pede o motivo, então abre o mesmo `LoseLeadDialog` do
 * quadro (issue #2871).
 */
function EtapaDoNegocio({ lead, onMovido }: { lead: LeadRow; onMovido: () => void }) {
  const t = useT();
  const mover = useBulkAction(lead.pipeline_id);
  const [perdendo, setPerdendo] = useState(false);
  // Trocar a etapa é `negocios.mover`; sem a permissão o seletor nem aparece.
  const podeMover = usePermission("negocios.mover");
  const etapas = lead.etapas_do_funil ?? [];
  if (!podeMover || !lead.stage_id || etapas.length === 0) return null;

  async function escolher(stageId: string) {
    if (stageId === lead.stage_id) return;
    if (etapas.find((e) => e.id === stageId)?.is_lost) {
      setPerdendo(true);
      return;
    }
    try {
      await mover.mutateAsync({ action: "move", lead_ids: [lead.id], params: { stage_id: stageId } });
      toast.success(t("Etapa atualizada."));
      onMovido();
    } catch {
      // o hook já mostrou o erro
    }
  }

  return (
    <div className="space-y-1" data-testid="inbox-etapa-do-negocio">
      <label className="block text-xs font-medium text-text" htmlFor={`etapa-${lead.id}`}>
        {t("Etapa do funil")}
      </label>
      <Select value={lead.stage_id} onValueChange={(v) => void escolher(v)} disabled={mover.isPending}>
        <SelectTrigger id={`etapa-${lead.id}`} className="h-8 w-full text-xs" data-testid="inbox-etapa-select">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {etapas.map((e) => (
            <SelectItem key={e.id} value={e.id} className="text-xs">
              {e.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <LoseLeadDialog
        open={perdendo}
        onOpenChange={setPerdendo}
        leadId={lead.id}
        pipelineId={lead.pipeline_id}
        onPerdido={onMovido}
        motivos={lead.motivos_de_perda}
      />
    </div>
  );
}

/**
 * "Levar para outro funil" no lead ATIVO da conversa — o que faltava ao lado de
 * "Etapa do funil". Antes, mudar de funil exigia sair, abrir o Kanban, achar o
 * card e usar a mesma ação lá.
 *
 * Nada de transferência é reimplementado aqui: abre o MESMO diálogo do quadro
 * (`components/kanban/MoveToOtherPipelineDialog`, o que `KanbanCardActions`
 * usa), que por sua vez reusa `useMoveLeadToPipeline` / `useDestinosDeFunil` e a
 * rota `POST /api/v1/leads/[id]/mover-para-outro-funil` — o MESMO negócio passa
 * para o funil destino (na etapa de entrada escolhida, ou na primeira aberta
 * quando ninguém escolhe, issue #3643), sem clone e sem encerrar nada. Ao
 * fechar, o resumo é relido e o negócio ativo (mesmo id) aparece no funil novo.
 *
 * O portão é o do Kanban: `negocios.mover` — a MESMA chave de `usePermission`
 * em `KanbanCardActions` e a que a rota confere no servidor. Aqui a régua
 * entra pelo `papelPode` direto (o `usePermission` não sobrevive aos dublês de
 * `useAuth` dos testes do painel); a semântica é idêntica — papel e mapa da
 * organização, mais o atalho do platform admin. Mostrar a ação a quem o servidor
 * recusaria seria prometer o que não se cumpre.
 *
 * O erro sai como toast pelo `onError` do hook (o próprio `showApiError` do
 * quadro, em `ApiErrorToast`), e o diálogo fica ABERTO para o operador ler e
 * corrigir — igual ao card.
 */
function LevarParaOutroFunil({
  lead,
  podeLevar,
  onTrocouDeNegocio,
}: {
  lead: LeadRow;
  podeLevar: boolean;
  onTrocouDeNegocio: () => void;
}) {
  const t = useT();
  const [aberto, setAberto] = useState(false);
  if (!podeLevar) return null;

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-11 w-full text-xs lg:h-7"
        data-testid="inbox-levar-para-outro-funil"
        onClick={() => setAberto(true)}
      >
        {t("Levar para outro funil")}
      </Button>
      <MoveToOtherPipelineDialog
        open={aberto}
        onOpenChange={(next) => {
          setAberto(next);
          // Fechar — confirmar OU cancelar — relê o resumo: quem decide se a
          // seleção muda é o diff de ids em `load`, não este evento. Assim um
          // cancelamento não troca o negócio ativo por engano.
          if (!next) onTrocouDeNegocio();
        }}
        leadId={lead.id}
        pipelineId={lead.pipeline_id}
      />
    </>
  );
}

function CamposDoFunil({
  leadId,
  pipelineId,
  fieldDefs,
  valores,
  onSalvo,
}: {
  leadId: string;
  pipelineId: string;
  fieldDefs: CustomFieldDef[];
  valores: Record<string, unknown> | null;
  onSalvo: () => void;
}) {
  const t = useT();
  const rd = useMarcaDoChat();
  const edit = useEditLead(pipelineId);
  const [customFields, setCustomFields] = useState(valores ?? {});
  // A RÉGUA do diff (issue #2132): o último valor lido do servidor. Só o que a
  // pessoa mudar daqui vai viajar — o merge é do servidor.
  const [camposCarregados, setCamposCarregados] = useState(valores ?? {});
  const [valoresRecebidos, setValoresRecebidos] = useState(valores);

  // O resumo relido traz o que outra pessoa ou o agente gravou (oficial #6871):
  // adota o dado novo e mantém o que está sendo digitado aqui. `valores` chega
  // sem `?? {}`: um objeto novo a cada render faria este ajuste girar sem fim.
  if (valoresRecebidos !== valores) {
    const rascunho = soChavesAlteradas(camposCarregados, customFields);
    setValoresRecebidos(valores);
    setCamposCarregados(valores ?? {});
    setCustomFields({ ...valores, ...rascunho });
  }

  if (fieldDefs.length === 0) {
    // Redesign (onda 7): sem campos, nada de "Campos do funil" recolhível vazio.
    if (rd("campos-do-funil")) return null;
    return <p className="text-xs text-muted-foreground">{t("Este funil não tem campos extras.")}</p>;
  }

  async function salvar() {
    const payload = soChavesAlteradas(camposCarregados, customFields);
    try {
      await edit.mutateAsync({ leadId, patch: { custom_fields: payload } });
      // Só o que foi enviado vira a nova régua: uma releitura ou mais digitação
      // podem ter chegado enquanto a gravação estava em andamento.
      setCamposCarregados((atual) => ({ ...atual, ...payload }));
      toast.success(t("Campos atualizados"));
      onSalvo();
    } catch {
      // toast already shown
    }
  }

  const editor = (
    <div className="space-y-3">
      <CustomFieldsEditor
        fields={fieldDefs}
        value={customFields}
        onChange={setCustomFields}
        mode="lead"
        leadId={leadId}
        className="gap-3 md:grid-cols-1"
      />
      <Button
        size="sm"
        className="h-11 w-full text-xs lg:h-7"
        disabled={edit.isPending}
        onClick={() => void salvar()}
      >
        {edit.isPending ? t("Salvando…") : t("Salvar")}
      </Button>
    </div>
  );

  /* Redesign (onda 7, v49): os campos (utm_* e afins) ficam recolhidos sob
     "Campos do funil". O editor continua MONTADO dentro do <details>: fechar
     não perde o que já foi digitado. */
  if (rd("campos-do-funil")) {
    return (
      <details data-rd-chat={rd("campos-do-funil")} className="group rounded-md border border-border">
        <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-2 px-3 text-xs font-semibold text-text">
          {t("Campos do funil")}
          <CaretRight size={14} aria-hidden className="text-muted-foreground transition-transform group-open:rotate-90" />
        </summary>
        <div className="px-3 pt-1 pb-3">{editor}</div>
      </details>
    );
  }
  return editor;
}

/**
 * O CONTROLE DE RECOLHER O PAINEL INTEIRO (issue #3004).
 *
 * Mesmo ícone e mesmo vocabulário do recolher do menu da esquerda
 * (`BotaoDeRecolher` em `components/shell/Sidebar.tsx`): `CaretDoubleLeft` para
 * recolher, `CaretDoubleRight` para expandir, o verbo "Recolher"/"Expandir" no
 * rótulo. O que muda é o ALVO na frase: aqui há dois recolhedores na mesma tela,
 * e um leitor de tela que ouvisse "Recolher" nos dois não saberia qual. O
 * alvo explícito ("painel do contato") é o que os distingue — o vocabulário
 * continua o mesmo.
 *
 * É `Link`/botão próprio e não o `Button` do design system porque o recolher da
 * esquerda também não é: é um controle de casca, discreto (`text-muted-foreground`
 * até o hover), que não compete com as ações do contato.
 */
function BotaoDeRecolherDoPainel({
  recolhido,
  onAlternar,
}: {
  recolhido: boolean;
  onAlternar: () => void;
}) {
  const t = useT();
  const rd = useMarcaDoChat();
  // Um rótulo só para `aria-label` e `title`: os dois nomeiam a MESMA ação.
  const rotulo = recolhido ? t("Expandir painel do contato") : t("Recolher painel do contato");
  if (rd("ficha-seta")) {
    // Redesign (onda 7, v49): só a seta, 36px — › recolhe, ‹ expande.
    return (
      <button
        type="button"
        onClick={onAlternar}
        className="inline-flex h-11 w-11 items-center lg:h-9 lg:w-9 justify-center rounded-md text-muted-foreground hover:text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={rotulo}
        aria-expanded={!recolhido}
        title={rotulo}
        data-testid="inbox-recolher-painel"
        data-rd-chat={rd("ficha-seta")}
      >
        {recolhido ? <CaretLeft size={18} aria-hidden /> : <CaretRight size={18} aria-hidden />}
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onAlternar}
      // Vocabulário e ícone iguais aos do menu da esquerda (`BotaoDeRecolher`).
      className={cn(
        "flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground",
        recolhido && "justify-center",
      )}
      aria-label={rotulo}
      aria-expanded={!recolhido}
      title={rotulo}
      data-testid="inbox-recolher-painel"
    >
      {recolhido ? (
        <CaretDoubleRight size={14} aria-hidden />
      ) : (
        <CaretDoubleLeft size={14} aria-hidden />
      )}
      {!recolhido && <span>{t("Recolher")}</span>}
    </button>
  );
}

/**
 * A SEÇÃO "CONTATO" DA FICHA (redesign, onda 7, v49): e-mail e origem do
 * contato, e as tags dele.
 *
 * Componente próprio, montado SÓ com a chave ligada: a leitura da ficha
 * (`GET /api/v1/contacts/[id]`) não acontece na tela de sempre. A chave do
 * cache é a MESMA do `useContact` (`["contact", id]`) e o formato também
 * (`{ data, meta }`), para a ficha do contato reaproveitar sem se corromper.
 * Sem toast de erro: falhou, a linha some — o painel não é a ficha.
 */
/**
 * O rótulo de `contacts.source`, o MESMO de `ORIGENS_DE_CONTATO`
 * (`lib/contacts/origens.ts`), em tabela por valor para o `t()` alcançar cada
 * frase pelo literal.
 */
const ROTULO_DA_ORIGEM: Record<string, string> = {
  manual: "Manual",
  whatsapp: "WhatsApp",
  site: "Site (landing page)",
  nuvemshop: "Nuvemshop",
  import_csv: "Importado (CSV)",
  meta_ads: "Anúncio da Meta",
  google_ads: "Anúncio do Google",
};

function SecaoDadosDoContato({
  contactId,
  anonimizado,
  tags,
}: {
  contactId: string;
  anonimizado: boolean;
  /** As tags do contato e o "+ Tag", ou `null` quando o módulo de tags está oculto. */
  tags: ReactNode;
}) {
  const t = useT();
  const rd = useMarcaDoChat();
  const ficha = useQuery({
    queryKey: ["contact", contactId],
    enabled: !anonimizado,
    queryFn: () =>
      apiClient.get<{ data: Contact; meta?: { cpf_available?: boolean } }>(`/api/v1/contacts/${contactId}`),
  });
  const contato = anonimizado ? null : (ficha.data?.data ?? null);
  const email = contato?.email || null;
  const fonte = contato?.source ?? "";
  // Valor conhecido sai traduzido; desconhecido, como está (não esconde dado).
  const origem = ROTULO_DA_ORIGEM[fonte] ? t(ROTULO_DA_ORIGEM[fonte]) : fonte;
  if (!email && !origem && !tags) return null;
  return (
    <section data-rd-chat={rd("contato-dados")} className="space-y-2.5">
      <h3 className="text-xs font-semibold text-text">{t("Contato")}</h3>
      {email && (
        <div data-rd-chat={rd("contato-par")} className="flex justify-between gap-3 text-xs">
          <span className="text-muted-foreground">{t("E-mail")}</span>
          <span className="min-w-0 text-right wrap-anywhere">{email}</span>
        </div>
      )}
      {origem && (
        <div data-rd-chat={rd("contato-par")} className="flex justify-between gap-3 text-xs">
          <span className="text-muted-foreground">{t("Entrou por")}</span>
          <span className="min-w-0 text-right wrap-anywhere">{origem}</span>
        </div>
      )}
      {tags}
    </section>
  );
}

export function CRMSidePanel({
  conversation,
  bloqueio,
  recolhido = false,
  onAlternarRecolhido,
  modulosIniciais,
}: Props) {
  const { user, activeOrg } = useAuth();
  const readonly = user.support?.access_mode === "support_readonly";
  // Criar tarefa é `agent`+ (a rota cobra `requireRole("agent")`): a MESMA régua
  // da tela de Tarefas (`app/app/tasks/page.tsx`). `readonly` sozinho deixava o
  // `viewer` ver "Nova tarefa", preencher e levar 403 ao salvar (#2842).
  const podeCriarTarefa = (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent");
  // A MESMA régua do Kanban para "Levar para outro funil": `negocios.mover` é a
  // chave que `KanbanCardActions` consulta e que
  // `POST /api/v1/leads/[id]/mover-para-outro-funil` confere no servidor. Resolvida pelo
  // `papelPode` direto, com a mesma regra de `usePermission` (super-admin fora do
  // suporte passa; senão o papel e o mapa da organização), porque os dublês de
  // `useAuth` dos testes deste painel não expõem `usePermission`.
  const podeLevarParaOutroFunil =
    (user.is_platform_admin && !user.support) ||
    papelPode(activeOrg?.role, "negocios.mover", activeOrg?.permissoes);
  // O MESMO piso da ficha do contato para o bloco da carteira (#2591): `agent`+
  // é quem LÊ a carteira (o GET da rota cobra `requireRole("agent")`), e o
  // `viewer` receberia 403. Escrever é outra régua — e ela NÃO é decidida aqui:
  // quem responde "posso mudar a carteira DESTE cliente?" é o servidor, no
  // `pode_alterar` do GET, e o `CartaoDaCarteira` lê essa resposta (#3746).
  const podeVerCarteira = (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent");
  const localeDaData = useLocaleDeData();
  const t = useT();
  const rd = useMarcaDoChat();
  const contact = conversation?.contacts ?? null;
  const contactId = contact?.id ?? null;
  const [desfechoDraft, setDesfechoDraft] = useState<DesfechoDraft | null>(null);
  // A saída do filtro produz null enquanto o detalhe carrega. O rascunho não
  // some nessa lacuna; outra conversa/contato real o descarta, sem expô-lo.
  useEffect(() => {
    if (conversation && desfechoDraft && (conversation.id !== desfechoDraft.conversationId || contactId !== desfechoDraft.contactId)) setDesfechoDraft(null);
  }, [conversation, contactId, desfechoDraft]);


  const [enrichment, setEnrichment] = useState<DadoDaEmpresaNaTela | null>(null);
  const [statusDoEnriquecimento, setStatusDoEnriquecimento] = useState<StatusDoEnriquecimento | null>(null);
  const [enrichmentError, setEnrichmentError] = useState(false);
  const [personalizacao, setPersonalizacao] =
    useState<PersonalizacaoProspeccao | null>(null);
  const [leads, setLeads] = useState<LeadRow[] | null>(null);
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [activities, setActivities] = useState<ActivityRow[] | null>(null);
  const [demandas, setDemandas] = useState<DemandaRow[] | null>(null);
  const [fatos, setFatos] = useState<Array<{ id: string; headline: string; body: string }>>([]);
  const [historico, setHistorico] = useState<Array<{ id: string; desfecho: string; fechada_em: string }>>([]);
  const [anuncios, setAnuncios] = useState<{ origem: AnuncioDeOrigem | null; recente: AnuncioMaisRecente | null }>({ origem: null, recente: null });
  const [summaryContactId, setSummaryContactId] = useState<string | null>(null);
  /**
   * O TERCEIRO ESTADO. Antes existiam dois — carregando e "tem N itens" — e a
   * falha era traduzida para lista vazia, virando "Sem leads.": uma afirmação
   * sobre o NEGÓCIO feita em cima de um erro de leitura. Distinguir "não tem"
   * de "não consegui ler" é a diferença entre informar e mentir.
   */
  const [erro, setErro] = useState(false);
  /**
   * A RELEITURA QUE FALHA NÃO APAGA A LEITURA QUE DEU CERTO (oficial #5691).
   *
   * O efeito abaixo relê o resumo por motivos que NÃO trocam de contato (dono
   * mudou, pausa, "Tentar de novo"). Com a REST lenta, essa releitura estourava
   * e o `catch` zerava todas as seções. `desatualizado` diz a verdade oposta: o
   * painel segue com a última leitura DESTE contato e avisa que ela é velha.
   * `erro` segue sendo o outro caso: falhou e não há leitura deste contato.
   */
  const [desatualizado, setDesatualizado] = useState(false);
  /**
   * De QUEM é a última leitura que deu certo. `useRef`, e não estado: é lida no
   * `catch` do efeito, e virar dependência faria o efeito rodar de novo só
   * porque a leitura terminou.
   */
  const contatoLido = useRef<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  /**
   * Os ids de negócio da ÚLTIMA leitura — a régua para achar o negócio NOVO de
   * uma troca de funil (ver `load`). `procurarNovoNegocio` só liga quando o
   * diálogo "Levar para outro funil" fecha, para o diff não mexer na seleção
   * fora de uma troca.
   */
  const idsDeNegocioVistos = useRef<Set<string>>(new Set());
  const procurarNovoNegocio = useRef(false);

  /**
   * A LATERAL DESTA PESSOA (#3008) — semeada pelo servidor, trocada pelo
   * diálogo. Estado local e não `useState` por prop pura porque o "Salvar" já
   * devolve a lista GRAVADA no metadata: redesenhar pelo retorno é o que faz o
   * clique ter efeito imediato sem esperar a próxima carga do Inbox.
   */
  const [modulos, setModulos] = useState<ModuloDaLateral[]>(() => modulosIniciais ?? modulosPadrao());
  // "Ver contato" abre a ficha num painel dentro da conversa (patch 2.10.x).
  // O estado guarda EM QUE conversa/contato o painel foi aberto: trocar de
  // conversa (ou o contato dela mudar) fecha o painel sozinho, sem efeito e
  // sem um quadro com a ficha da pessoa anterior.
  const chaveDoPainelDoContato = conversation ? `${conversation.id}:${contactId ?? ""}` : null;
  const [painelDoContatoEm, setPainelDoContatoEm] = useState<string | null>(null);
  // Trocou para OUTRA conversa/contato real: zera, senão voltar à anterior
  // (A → B → A) reabriria a ficha sem clique. Ajuste durante o render (padrão
  // do React para estado que segue prop); a lacuna de `conversation` nulo não zera.
  if (painelDoContatoEm !== null && chaveDoPainelDoContato !== null && painelDoContatoEm !== chaveDoPainelDoContato) {
    setPainelDoContatoEm(null);
  }
  const painelDoContatoAberto = painelDoContatoEm !== null && painelDoContatoEm === chaveDoPainelDoContato;
  const qc = useQueryClient();

  const [tagEditorOpen, setTagEditorOpen] = useState(false);
  const [leadDialogOpen, setLeadDialogOpen] = useState(false);
  const [leadAtivoId, setLeadAtivoId] = useState<string | null>(null);
  const podeRegistrarEvento = usePermission("negocios.registrar");
  const defaultPipeline = useDefaultPipeline(leadDialogOpen);

  useEffect(() => {
    if (leadDialogOpen && defaultPipeline.isError) {
      toast.error(t("Nenhum funil configurado nesta organização."));
      setLeadDialogOpen(false);
    }
  }, [leadDialogOpen, defaultPipeline.isError, t]);

  // A escolha de negócio é do contato: outra conversa começa sem escolha.
  useEffect(() => {
    setLeadAtivoId(null);
  }, [contactId]);

  useEffect(() => {
    if (!contactId) {
      setLeads(null);
      setOrders(null);
      setActivities(null);
      setDemandas(null);
      setFatos([]); setHistorico([]);
      setAnuncios({ origem: null, recente: null });
      setLeadAtivoId(null);
      idsDeNegocioVistos.current.clear();
      procurarNovoNegocio.current = false;
      // Sem contato não há leitura anterior a preservar.
      contatoLido.current = null;
      setDesatualizado(false);
      return;
    }
    let cancelled = false;

    setErro(false);
    setDesatualizado(false);

    // Pela ROTA, não pelo cliente de navegador: o cookie de sessão é httpOnly,
    // então o supabase-js do browser não vê a sessão e consultava como `anon`
    // (medido: role=anon com gerente logado). Ver o cabeçalho da rota.
    async function load() {
      try {
        const r = await apiClient.get<{
          data: {
            enrichment?: DadoDaEmpresaNaTela | null;
            enrichment_error?: boolean;
            enriquecimento_status?: StatusDoEnriquecimento | null;
            personalizacao?: PersonalizacaoProspeccao | null;
            leads: LeadRow[];
            orders: OrderRow[];
            activities: ActivityRow[];
            demandas: DemandaRow[];
            fatos?: Array<{ id: string; headline: string; body: string }>;
            historico?: Array<{ id: string; desfecho: string; fechada_em: string }>;
            anuncio_de_origem?: AnuncioDeOrigem | null;
            anuncio_mais_recente?: AnuncioMaisRecente | null;
          };
        }>(`/api/v1/contacts/${contactId}/crm-summary`);
        if (cancelled) return;
        contatoLido.current = contactId;
        setSummaryContactId(contactId);
        setEnrichment(r.data.enrichment ?? null);
        setEnrichmentError(r.data.enrichment_error ?? false);
        setStatusDoEnriquecimento(r.data.enriquecimento_status ?? null);
        setPersonalizacao(r.data.personalizacao ?? null);
        setLeads(r.data.leads);
        // A TROCA DE FUNIL cria um negócio que ESTE painel nunca viu, e o
        // diálogo reusado do Kanban não devolve o id dele. O negócio novo é o
        // que não estava na leitura anterior — e é ele que passa a ser o ATIVO,
        // como a issue pede. Um cancelamento (nada novo no resumo) não mexe na
        // seleção: o diff simplesmente não acha id novo.
        const idsAgora = new Set(r.data.leads.map((l) => l.id));
        if (procurarNovoNegocio.current) {
          const novo = r.data.leads.find((l) => !idsDeNegocioVistos.current.has(l.id));
          procurarNovoNegocio.current = false;
          if (novo) setLeadAtivoId(novo.id);
        }
        idsDeNegocioVistos.current = idsAgora;
        setOrders(r.data.orders);
        setActivities(r.data.activities);
        // `?? []` e não `?? null`: aqui a leitura DEU CERTO. Cair em `null`
        // faria a lista vazia se disfarçar do terceiro estado e o painel
        // mostraria esqueleto para sempre num contato sem demanda aberta —
        // que é o caso saudável.
        setDemandas(r.data.demandas ?? []);
        setFatos(r.data.fatos ?? []); setHistorico(r.data.historico ?? []);
        setAnuncios({ origem: r.data.anuncio_de_origem ?? null, recente: r.data.anuncio_mais_recente ?? null });
      } catch {
        if (cancelled) return;
        // Releitura do MESMO contato que falhou: mantém o que está na tela e
        // avisa (oficial #5691). Apagar aqui trocaria um solavanco da REST por
        // perda de dados na mão de quem atende.
        if (contatoLido.current === contactId) {
          setDesatualizado(true);
          return;
        }
        // Falha NÃO vira lista vazia. Os dados ficam `null` e o painel diz que
        // não conseguiu ler — nunca que não há. Sem leitura anterior deste
        // contato não há o que preservar: apagar impede o CRM de um cliente
        // aparecer na conversa de outro.
        contatoLido.current = null;
        setErro(true);
        setLeads(null);
        setOrders(null);
        setActivities(null);
        setDemandas(null);
        setFatos([]); setHistorico([]);
        setAnuncios({ origem: null, recente: null });
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
    // AS DUAS DEPS NOVAS SÃO O REFETCH DA TROCA DE COMANDO.
    //
    // Este painel não usa react-query: ele busca num `useEffect` e guarda em
    // `useState`, então `invalidateQueries` não o alcança — e os hooks de
    // claim/transfer/release/pausar invalidam só as chaves de conversa. Resultado
    // medido: as quatro atividades novas ("Assumiu a conversa" e irmãs) nasciam no
    // banco e a seção "Atividade" ao lado NUNCA as mostrava, porque `contactId` não
    // muda quando o dono muda e o painel fica montado o tempo todo.
    //
    // Depender do DADO que muda é mais honesto que um contador de invalidação:
    // `assigned_to_user_id` cobre assumir/transferir/liberar e `bot_silenced_until`
    // cobre pausar e devolver — que são exatamente os quatro gestos que geram linha.
  }, [contactId, contact?.is_anonymized, tentativa, conversation?.assigned_to_user_id, conversation?.bot_silenced_until, conversation?.service_revision, conversation?.current_demanda_id]);

  // Recarrega o resumo pelo MESMO caminho do "Tentar de novo": o efeito depende
  // de `tentativa`, então a demanda recém-marcada volta do servidor em vez de
  // ser apagada da lista no cliente. Sumir no otimismo esconderia uma escrita
  // que falhou depois — e escrita que parece ter dado certo é o defeito que
  // esta tela inteira combate.
  const recarregar = useCallback(() => setTentativa((n) => n + 1), []);
  const busca = useBuscarDadosDaEmpresa({
    contactId,
    onSucesso: recarregar,
    onReler: recarregar,
    temDado: enrichment !== null,
  });

  /**
   * A troca de funil recarrega pelo MESMO caminho do "Tentar de novo" — este
   * painel não usa react-query, então `invalidateQueries` não o alcança — e
   * marca que um negócio novo pode ter nascido: `load` o elege como ativo.
   */
  const aoTrocarDeNegocio = useCallback(() => {
    procurarNovoNegocio.current = true;
    setTentativa((n) => n + 1);
  }, []);

  const tags = contact?.tags ?? [];
  const displayName = rotuloParaAEquipe(contact, t);

  // `erro` PRIMEIRO, e não é detalhe: as três listas voltam a `null` quando a
  // leitura falha, e este derivado lê `null` como "ainda não chegou". Sem esta
  // guarda o painel mostraria esqueleto para sempre e o estado de falha nunca
  // apareceria — o mesmo colapso de significados que criou o defeito original,
  // só que trocando "erro→vazio" por "erro→carregando".
  const sectionsLoading = useMemo(
    () =>
      !erro &&
      (summaryContactId !== contactId || (leads === null && orders === null && activities === null && demandas === null)),
    [erro, summaryContactId, contactId, leads, orders, activities, demandas],
  );

  /**
   * O negócio ATIVO do contato, se houver: a tarefa criada no inbox também o
   * aponta (#2818). `leadAtivoId` é o que o editor de leads marcou (o contato
   * pode ter vários negócios); sem escolha, o primeiro da lista, que é o que
   * `InboxLeadEditor` mostra como ativo.
   */
  // Só vale um negócio que é DESTE contato: o painel fica montado ao trocar de conversa, e
  // `leadAtivoId`/`leads` do contato anterior ainda podem estar aqui até o resumo novo chegar.
  // Sem isto, "Registrar evento" e a tarefa gravavam no negócio da conversa anterior.
  const resumoEhDesteContato = !!contactId && summaryContactId === contactId;
  const negocioAtivoId = !resumoEhDesteContato
    ? null
    : leadAtivoId && leads?.some((l) => l.id === leadAtivoId)
      ? leadAtivoId
      : (leads?.[0]?.id ?? null);
  /**
   * O negócio ATIVO, a LINHA (não só o id): os atalhos do card (#3487) precisam
   * do `custom_fields` dele para `{{erp_id}}` e afins. Mesma escolha do
   * `InboxLeadEditor`, para os dois não apontarem para negócios diferentes na
   * mesma tela.
   */
  const negocioAtivo = (leads ?? []).find((l) => l.id === negocioAtivoId) ?? leads?.[0] ?? null;

  /**
   * RECOLHIDO (issue #3004): só o trilho, com o botão de expandir. Sem o
   * controle — o caso do `Sheet` do celular — o trilho não teria porta de volta,
   * então nesse caso o painel desenha inteiro, como sempre desenhou.
   */
  if (recolhido && onAlternarRecolhido) {
    return (
      <aside
        className="flex h-full flex-col items-center border-l border-border bg-background py-2"
        data-testid="inbox-painel-recolhido"
      >
        <BotaoDeRecolherDoPainel recolhido onAlternar={onAlternarRecolhido} />
      </aside>
    );
  }

  if (!conversation) {
    return (
      <aside className="relative flex h-full items-center justify-center border-l border-border p-4 text-center text-xs text-muted-foreground">
        {onAlternarRecolhido && (
          <div className="absolute top-2 right-2">
            <BotaoDeRecolherDoPainel recolhido={false} onAlternar={onAlternarRecolhido} />
          </div>
        )}
        {t("Selecione uma conversa para ver detalhes do contato.")}
      </aside>
    );
  }

  /**
   * O CONTEÚDO DE CADA MÓDULO DA LATERAL (#3008) — o mapa que a ordem e a
   * visibilidade escolhidas pela pessoa percorrem.
   *
   * Cada entrada leva o PRÓPRIO divisor: desligar "atividade" não pode deixar
   * um traço em pé separando o nada do nada. E a condição de DADO (sem contato,
   * sem permissão de carteira, contato anonimizado) continua dentro do módulo —
   * preferência decide o que a pessoa quer ver; dado decide o que existe.
   *
   * O `NewLeadDialog` fica FORA do mapa, montado sempre, porque o botão que o
   * abre mora no módulo Contato: se ele morasse junto do enriquecimento,
   * esconder "Sobre a empresa" faria o "Novo negócio" parar de abrir qualquer
   * coisa — defeito que só apareceria na lateral de quem configurou.
   */
  const visivel = (id: IdModuloDaLateral) => modulos.some((m) => m.id === id && m.visivel);
  const leadsVisiveis = visivel("leads");
  const contatoVisivel = visivel("contato");
  const tagsVisiveis = visivel("tags-do-contato");

  const botaoNovoNegocio = (
    <Button
      size="sm"
      variant="outline"
      className="h-11 px-2 text-xs lg:h-7"
      disabled={readonly || !contactId || (leadDialogOpen && defaultPipeline.isLoading)}
      onClick={() => setLeadDialogOpen(true)}
    >
      <Users size={12} className="mr-1" weight="regular" aria-hidden />
      {leadDialogOpen && defaultPipeline.isLoading ? t("Carregando…") : t("Novo negócio")}
    </Button>
  );

  /* Redesign (onda 7, v49): as tags do contato como etiquetas, com o "+ Tag"
     tracejado que abre o MESMO editor (`ContactTagsEditor`). */
  const etiquetasDoContato = (
    <div data-rd-chat={rd("contato-tags")} className="space-y-2">
      <div className="flex flex-wrap items-center gap-1">
        {tags.map((tag) => (
          <ChipDeEtiqueta key={tag} tag={tag} className="h-5 px-2 text-xs" />
        ))}
        <button
          type="button"
          data-rd-chat={rd("tag-nova")}
          className="inline-flex h-5 items-center rounded-full border border-dashed border-border-strong px-2 text-xs font-semibold text-muted-foreground hover:text-text disabled:opacity-50"
          disabled={readonly || !contactId}
          aria-pressed={tagEditorOpen}
          // A tag daqui é da PESSOA (01/12/2026): o título diz isso sem mudar
          // o "+ Tag" do v49.
          title={t("Valem para a pessoa em todas as conversas e disparam as automações.")}
          onClick={() => setTagEditorOpen((v) => !v)}
        >
          {t("+ Tag")}
        </button>
      </div>
      {tagEditorOpen && contactId && (
        <ContactTagsEditor entityId={contactId} orgId={conversation.organization_id} tags={tags} />
      )}
    </div>
  );

  /**
   * A IDENTIDADE DO CONTATO, no topo fixo (oficial #5472, item 7).
   *
   * Avatar de iniciais, nome, selo de fornecedor e telefone saíram do módulo
   * "Contato" e moram aqui, UMA vez só na tela: o oficial repete a identidade
   * no topo e no módulo; aqui o módulo ficou com o que sobra (atalhos do
   * negócio e as ações). O painel não tem foto de contato, então o avatar é o
   * círculo com as iniciais (`iniciaisDoNome`, a do fork); é decoração
   * (`aria-hidden`), e o nome ao lado é o texto que o leitor de tela lê.
   *
   * No v2 as marcas `contato-cartao`, `contato-avatar` e `contato-nome` vêm
   * junto, nos mesmos elementos de antes, e o telefone continua filho direto do
   * cartão (o CSS do v2 dimensiona `contato-cartao > .text-xs`).
   */
  const nomeDoContato = (
    <div className="flex min-w-0 flex-wrap items-center gap-2" data-rd-chat={rd("contato-nome")}>
      <div className="min-w-0 truncate font-medium" title={displayName}>
        {displayName}
      </div>
      {/*
        O TIPO DO CONTATO (issue 3005, fatia 1): lido da COLUNA
        (`contacts.contact_type`, migration 0763), nunca da etiqueta
        `fornecedor` — mesma régua do selo "Pessoal" da ficha: remover a
        tag não pode apagar o que o banco diz. Só o fornecedor ganha selo
        porque cliente é o padrão; um selo em toda conversa não informa nada.
      */}
      {contact?.contact_type === "fornecedor" && <Badge variant="secondary">{t("Fornecedor")}</Badge>}
    </div>
  );
  const telefoneDoContato = contact?.phone_number ? (
    <div className="truncate text-xs text-muted-foreground">{phoneForDisplay(contact.phone_number)}</div>
  ) : null;
  const identidade = rd("contato-cartao") ? (
    <div data-testid="inbox-identidade-do-contato" data-rd-chat={rd("contato-cartao")}>
      <span
        data-testid="inbox-avatar-do-contato"
        data-rd-chat={rd("contato-avatar")}
        data-rd-cor={corDoAvatar(contactId ?? conversation.id)}
        aria-hidden
      >
        {iniciaisDoNome(displayName) ?? "?"}
      </span>
      {nomeDoContato}
      {telefoneDoContato}
    </div>
  ) : (
    <div data-testid="inbox-identidade-do-contato" className="flex items-center gap-2">
      <span
        data-testid="inbox-avatar-do-contato"
        aria-hidden
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
      >
        {iniciaisDoNome(displayName) ?? "?"}
      </span>
      <div className="min-w-0 flex-1">
        {nomeDoContato}
        {telefoneDoContato}
      </div>
    </div>
  );

  const conteudo: Record<IdModuloDaLateral, ReactNode> = {
    contato: (
      <>
      <section data-testid="inbox-contato" data-rd-chat={rd("contato")}>
        {/* Ligada, o título "Contato" é o da seção de dados logo abaixo. */}
        {!rd("contato-dados") && (
        <h3 className="text-xs font-semibold text-text">
          {t("Contato")}
        </h3>
        )}
        {/* O cartão do módulo ficou com os atalhos e as ações: a identidade (avatar,
            nome, telefone) mora no topo fixo (`identidade`, logo acima). */}
        <Card className="mt-2 space-y-2 p-3 text-sm" data-rd-chat={rd("contato-cartao-acoes")}>
          {/*
            OS ATALHOS DO CARD (#3487), logo abaixo do telefone — que é o dado
            que eles usam. `tel:` aqui é o caso (a) da issue: um clique disca no
            softphone do PABX, em vez de copiar o número e colar. Sem atalho
            configurado no funil, nada aparece; o espaçamento da `Card` não muda.
          */}
          <AtalhosDoNegocio
            atalhos={negocioAtivo?.atalhos}
            lead={negocioAtivo}
            contactId={contactId}
          />
          {rd("contato-acoes") ? (
            /* Redesign (onda 7, v49): "Ver contato" e "Marcar compromisso",
               dois botões contornados de 32px. "Novo negócio" mora no topo de
               "Negócios recentes" — e volta para cá quando essa seção está
               oculta no "Personalizar lateral". */
            <div className="flex flex-wrap justify-center gap-1.5 pt-1" data-rd-chat={rd("contato-acoes")}>
              {contactId && (
                <Button size="sm" variant="outline" className="h-11 px-3 text-xs lg:h-8" data-testid="ver-contato" onClick={() => setPainelDoContatoEm(chaveDoPainelDoContato)}>
                  {t("Ver contato")}
                </Button>
              )}
              {contactId && conversation ? (
                <Button asChild size="sm" variant="outline" className="h-11 px-3 text-xs lg:h-8">
                  <Link href={`/app/agenda?contato=${contactId}&conversa=${conversation.id}`}>{t("Marcar compromisso")}</Link>
                </Button>
              ) : null}
              {!leadsVisiveis && botaoNovoNegocio}
            </div>
          ) : (
          <div className="flex flex-wrap gap-2 pt-1" data-rd-chat={rd("contato-acoes")}>
            {contactId&&conversation?<Link className="underline" href={`/app/agenda?contato=${contactId}&conversa=${conversation.id}`}>{t("Marcar compromisso")}</Link>:null}
            {botaoNovoNegocio}
            {contactId && (
              <Button size="sm" variant="ghost" className="h-11 px-2 text-xs lg:h-7" data-testid="ver-contato" onClick={() => setPainelDoContatoEm(chaveDoPainelDoContato)}>
                {t("Ver contato")}
                <ArrowRight size={12} className="ml-1" weight="regular" aria-hidden />
              </Button>
            )}
          </div>
          )}
        </Card>
      </section>
      {/* Redesign (onda 7, v49): a seção CONTATO logo abaixo da identidade. */}
      {rd("contato-dados") && contactId ? (
        <SecaoDadosDoContato
          contactId={contactId}
          anonimizado={Boolean(contact?.is_anonymized)}
          tags={tagsVisiveis ? etiquetasDoContato : null}
        />
      ) : null}
      </>
    ),

    /* O bloco de notas da equipe sobre o CLIENTE (uma anotação por contato,
       `lib/contacts/anotacao-do-cliente.ts`) — não as notas da conversa. */
    anotacoes: contactId && !contact?.is_anonymized ? (
      // O separador mora dentro do bloco: ele traz a própria linha.
      <AnotacoesDoCliente
        key={contactId}
        contactId={contactId}
        podeEditar={!readonly && ((user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent"))}
      />
    ) : null,

    /*
      TAGS DO CONTATO (#3008): bloco próprio, e não mais dentro do cartão do
      contato. A issue lista as tags do contato como um dos módulos que a
      pessoa escolhe mostrar — e um pedaço DENTRO de outro bloco não tem como
      ser desligado sozinho nem ordenado. As etiquetas e o botão que abre o
      editor continuam os mesmos (`ChipDeEtiqueta`, `ContactTagsEditor`), na
      mesma posição do fluxo: logo abaixo do contato.
    */
    "tags-do-contato": rd("contato-tags") && contatoVisivel ? (
      /* Redesign (onda 7): as tags moram na seção CONTATO; o bloco fica vazio
         (o CSS o esconde) para a ordem do "Personalizar lateral" continuar. */
      <section data-testid="inbox-tags-do-contato" />
    ) : (
      <section data-testid="inbox-tags-do-contato" className="space-y-2">
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {tags.map((tag) => (
              <ChipDeEtiqueta key={tag} tag={tag} className="h-5 px-1.5 text-xs" />
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-11 px-2 text-xs lg:h-7"
            disabled={readonly || !contactId}
            aria-pressed={tagEditorOpen}
            onClick={() => setTagEditorOpen((v) => !v)}
          >
            <Tag size={12} className="mr-1" weight="regular" aria-hidden /> {t("Tags do contato")}
          </Button>
        </div>
        {/* A caixa PRINCIPAL de etiquetas do chat (01/12/2026): diz que a tag é
            da pessoa e é a que as automações ouvem (`contact.tag_added`). */}
        <p className="text-xs text-muted-foreground">
          {t("Valem para a pessoa em todas as conversas e disparam as automações.")}
        </p>
        {tagEditorOpen && contactId && (
          // Contexto de PESSOA: a etiqueta vai para `contacts.tags` (#2979).
          <ContactTagsEditor entityId={contactId} orgId={conversation.organization_id} tags={tags} />
        )}
      </section>
    ),

    /* O BLOCO CARTEIRA NO PAINEL DO INBOX (#3026) — de quem é este cliente,
       respondido onde quem atende está. O componente é o MESMO da ficha
       (`CartaoDaCarteira`) e a gravação sai pela MESMA porta
       (`PATCH /api/v1/contacts/[id]/carteira` -> `fn_definir_carteira_do_cliente`).
       O piso do BLOCO é `agent`+ (`podeVerCarteira`), o mesmo da ficha: `viewer`
       não vê o bloco em vez de levar 403. */
    carteira: contactId && podeVerCarteira ? (
      /* No topo fixo (oficial #5472, item 7): a variante `topo` é o mesmo
         componente, a mesma rota de gravação, numa linha só — sem título e sem
         a frase explicativa. Sem divisor: quem fecha o topo é a barra de abas. */
      <section data-testid="inbox-bloco-carteira">
        <CartaoDaCarteira contactId={contactId} variante="topo" />
      </section>
    ) : null,

    anuncio:
      contactId && summaryContactId === contactId && !erro ? (
        <AnuncioDoContato contactId={contactId} origem={anuncios.origem} recente={anuncios.recente} />
      ) : null,

    // O bloco aparece sempre que o contato não está anonimizado: com dado, com
    // erro, ou sem nada, com o botão "Buscar dados da empresa". NÃO aparece
    // enquanto o resumo carrega (o esqueleto surgia e sumia em toda conversa).
    "perfil-enriquecido":
      contact?.is_anonymized || !contactId || (!erro && summaryContactId !== contactId) ? null : (
      <>
        <LeadEnrichment
          data={summaryContactId === contactId && !erro ? enrichment : null}
          loading={false}
          error={erro || (summaryContactId === contactId && enrichmentError)}
          onRetry={recarregar}
          sobrescritaVocabulario={personalizacao?.vocabulario ?? null}
          status={summaryContactId === contactId ? statusDoEnriquecimento : null}
          buscando={busca.buscando}
          erroDaBusca={busca.erroDaBusca}
          onBuscar={readonly || !podeCriarTarefa ? undefined : () => void busca.buscar()}
          onAtualizar={readonly || !podeCriarTarefa ? undefined : () =>
            // Forçar antes dos 7 dias é só de gerente; os outros pedem a busca comum.
            void busca.buscar(roleAtLeast(activeOrg?.role, "manager") ? { atualizar: true } : undefined)}
          podeConfigurarChave={roleAtLeast(activeOrg?.role, "manager")}
          onPreencherEmpresa={() => setPainelDoContatoEm(chaveDoPainelDoContato)}
          onde="lateral"
        />
        <Separator />
      </>
    ),

    /* ANTES dos negócios de propósito (doutrina cap. 5): lead é o negócio,
       conversa é o canal, demanda é o que precisa acabar. Quem abre esta
       conversa está atendendo alguém que pediu alguma coisa — a primeira
       pergunta a responder é o que ainda está pendente, não quanto vale. */
    demandas: (
      <>
      <section data-testid="inbox-demandas">
        <h3 className="text-xs font-semibold text-text">
          {t("Demandas abertas")}
        </h3>
        {sectionsLoading ? (
          <Skeleton className="mt-2 h-14 w-full" />
        ) : demandas && demandas.length > 0 ? (
          <ul className="mt-2 space-y-1.5">
            {demandas.map((d) => {
              const semPasso = !d.proximo_passo;
              return (
                <li
                  key={d.id}
                  data-testid={semPasso ? "demanda-sem-proximo-passo" : "demanda-com-proximo-passo"}
                  className={cn(
                    "rounded-md border p-2 text-xs",
                    semPasso ? "border-warning-border bg-warning-bg/40" : "border-border",
                  )}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium">
                      {t(ESTADO_LEGIVEL[d.estado] ?? d.estado)}
                    </span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {t("há {tempo}").replace("{tempo}", `${horasDesde(d.aberta_em)}h`)}
                    </span>
                  </div>
                  {/* O invariante 4 na frase, não só na cor: quem enxerga mal
                      cor precisa ler a mesma informação. */}
                  <div className={cn("mt-0.5", semPasso ? "font-medium" : "text-muted-foreground")}>
                    {d.proximo_passo === PROXIMO_PASSO_DA_MENSAGEM_NOVA
                      ? t("Responder à nova mensagem do cliente")
                      : (d.proximo_passo ?? t("Sem próximo passo definido"))}
                  </div>
                  {/* A SAÍDA. Sem ela esta seção só denunciava: o atendente via o
                      vazamento e tinha de sair da tela para resolver — peça que
                      só recebe é ilha pelo invariante 1. */}
                  {d.id === conversation.current_demanda_id && <Badge variant="outline">{t("Demanda vigente neste canal")}</Badge>}
                  {!readonly && <EncerrarDemanda
                    draft={desfechoDraft?.conversationId === conversation.id && desfechoDraft.contactId === contactId && desfechoDraft.demandaId === d.id ? desfechoDraft : null}
                    onAbrir={() => { if (contactId) setDesfechoDraft({ conversationId: conversation.id, contactId, demandaId: d.id, revision: d.revision, desfecho: "resolvida", salvando: false }); }}
                    onAlterar={(patch) => setDesfechoDraft((current) => current?.conversationId === conversation.id && current.contactId === contactId && current.demandaId === d.id ? { ...current, ...patch } : current)}
                    onFechar={() => setDesfechoDraft((current) => current?.conversationId === conversation.id && current.contactId === contactId && current.demandaId === d.id ? null : current)}
                    onPronto={recarregar}
                  />}
                  {semPasso && !readonly ? <MarcarProximoPasso demandaId={d.id} onPronto={recarregar} /> : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <SemLista
            vazio="Nenhuma demanda aberta."
            erro={erro}
            onTentarDeNovo={() => setTentativa((n) => n + 1)}
          />
        )}
      </section>
      <Separator />
      </>
    ),

    /* A TAREFA DO ATENDIMENTO (#2818): fica logo DEPOIS da demanda porque é
       dela que a tarefa pende — a seção só se desenha com demanda vigente no
       canal, e traz o PRÓPRIO divisor. Só a demanda vigente AINDA ABERTA
       (`current_demanda_id` continua apontando depois de "Encerrar demanda"). */
    tarefas: (
      <TarefasDaDemanda
        demandaId={demandas?.find((d) => d.id === conversation.current_demanda_id)?.id ?? null}
        contactId={contactId}
        leadId={negocioAtivoId}
        podeEditar={podeCriarTarefa}
      />
    ),

    /* O FOLLOW-UP NA CONVERSA (#3178): a seção se AUTO-OCULTA quando não há
       enrollment vivo nem fluxo ativo.

       INICIAR (#3746): o Atendente inscreve o cliente que ele atende. O piso e
       o escopo de posse são do SERVIDOR (`lib/carteira/posse.ts`), e a seção lê
       o resultado no `meta.pode_inscrever` do próprio GET — não há comparação de
       papel aqui.

       PARAR: o `POST .../[id]/cancel` continua `manager`+ — fora do recorte do
       #3746 —, e é a única régua de papel que sobra neste bloco. Ela é dita como
       tal, e não esconde a leitura de quem não pode parar. */
    followup: contactId && !contact?.is_anonymized ? (
      <>
        <FollowupDoContato
          key={contactId}
          contactId={contactId}
          conversationId={conversation?.id ?? null}
          somenteLeitura={Boolean(user.support)}
          podeParar={
            !readonly && ((user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "manager"))
          }
        />
        <Separator />
      </>
    ) : null,

    memoria: (
      <>
        <section data-testid="inbox-memoria">
          <h3 className="text-xs font-semibold">{t("Memória do contato")}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{t("Fatos duráveis registrados nas notas. Pendências pertencem à demanda vigente.")}</p>
          {!sectionsLoading && fatos.map((f) => <details key={f.id} className="mt-2 text-xs"><summary className="wrap-anywhere">{f.headline}</summary><p className="mt-1 whitespace-pre-wrap wrap-anywhere">{f.body}</p></details>)}
          {!sectionsLoading && fatos.length === 0 && <p className="mt-2 text-xs text-muted-foreground">{t("Nenhum fato durável registrado.")}</p>}
          {!sectionsLoading && historico.length > 0 && <div className="mt-3 text-xs"><h4>{t("Histórico encerrado — sem tarefas pendentes")}</h4>{historico.map((h) => <p key={h.id}>{t(DESFECHO_LEGIVEL[h.desfecho] ?? h.desfecho)}{h.fechada_em ? ` · ${shortDate(h.fechada_em, localeDaData)}` : ""}</p>)}</div>}
        </section>
        <Separator />
      </>
    ),

    /* O que os roteiros de atendimento coletaram (módulo opcional; desligado
       ou sem roteiro, não desenha nada). */
    roteiros: contactId && !contact?.is_anonymized ? (
      <RoteirosDoContato contactId={contactId} variante="painel" />
    ) : null,

    leads: (
      <>
      <section data-testid="inbox-campos-lead">
        {rd("secao-topo") ? (
          <div data-rd-chat={rd("secao-topo")} className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-text">{t("Negócios recentes")}</h3>
            {botaoNovoNegocio}
          </div>
        ) : (
        <h3 className="text-xs font-semibold text-text">
          {t("Negócios recentes")}
        </h3>
        )}
        {sectionsLoading ? (
          <Skeleton className="mt-2 h-14 w-full" />
        ) : leads && leads.length > 0 ? (
          <fieldset disabled={readonly}><InboxLeadEditor
            leads={leads}
            selecionadoId={leadAtivoId}
            onSelecionar={setLeadAtivoId}
            onSalvo={recarregar}
            podeLevarParaOutroFunil={podeLevarParaOutroFunil}
            onTrocouDeNegocio={aoTrocarDeNegocio}
          /></fieldset>
        ) : (
          <SemLista
            vazio={t("Sem negócios.")}
            erro={erro}
            onTentarDeNovo={() => setTentativa((n) => n + 1)}
          />
        )}
      </section>
      <Separator />
      </>
    ),

    /* AS ÚLTIMAS COMPRAS (issue #3179): o que este cliente JÁ comprou —
       negócios ganhos em TODOS os funis. Em agência de viagens é a pergunta
       mais comum do atendimento ("para onde esse cliente já foi?"). */
    compras: contactId && !contact?.is_anonymized ? (
      <>
        <UltimasComprasDoContato contactId={contactId} />
        <Separator />
      </>
    ) : null,

    pedidos: (
      <>
        <section data-testid="inbox-pedidos">
          <h3 className="text-xs font-semibold text-text">
            {t("Pedidos recentes")}
          </h3>
          {sectionsLoading ? (
            <Skeleton className="mt-2 h-14 w-full" />
          ) : orders && orders.length > 0 ? (
            <ul className="mt-2 space-y-1.5">
              {orders.map((o) => (
                <li
                  key={o.id}
                  className="flex items-center justify-between rounded-md border border-border p-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 truncate font-medium">
                      <Receipt size={11} weight="regular" aria-hidden />
                      {o.external_id ?? o.id.slice(0, 8)}
                    </div>
                    <div className="text-muted-foreground">
                      {o.status ?? "—"} · {formatMoney(o.total_cents, o.currency)}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <SemLista vazio="Sem pedidos." erro={erro} onTentarDeNovo={() => setTentativa((n) => n + 1)} />
          )}
        </section>
        <Separator />
      </>
    ),

    atividade: (
      <>
        <section data-testid="inbox-atividade">
          {/* "Histórico": o MESMO nome da seção no negócio do Pipeline, que mostra
              as mesmas linhas — dois nomes para a mesma coisa confundiam o cliente
              (pedido do Filipe, 04/12). O "Registrar evento" também é o mesmo, e
              grava no negócio ativo da conversa. */}
          <h3 className="text-xs font-semibold text-text">
            {t("Histórico")}
          </h3>
          {podeRegistrarEvento && !readonly && negocioAtivoId && (
            <div className="mt-2">
              <RegistrarEvento key={negocioAtivoId} leadId={negocioAtivoId} onRegistrado={() => setTentativa((n) => n + 1)} />
            </div>
          )}
          {sectionsLoading ? (
            <Skeleton className="mt-2 h-14 w-full" />
          ) : activities && activities.length > 0 ? (
            <ul className="mt-2 space-y-1.5">
              {activities.map((a) => (
                <li key={a.id} className="rounded-md border border-border p-2 text-xs">
                  {/* Rótulo do vocabulário único (activity-vocabulary), nunca o
                      tipo cru: a tela e o banco divergiram justamente por manter
                      duas listas. Marcador por ator, forma e não cor (§5). */}
                  <div className="flex items-center gap-1.5 font-medium">
                    <span
                      className={cn(
                        "h-2 w-2 shrink-0",
                        actorShape(a.actor_kind) === "filled" && "rounded-full bg-accent",
                        actorShape(a.actor_kind) === "ring" &&
                          "rounded-full border border-accent bg-surface",
                        actorShape(a.actor_kind) === "dashed" &&
                          "rounded-full border border-dashed border-border-strong",
                      )}
                      aria-hidden
                    />
                    {t(activityLabel(a.type))}
                  </div>
                  {a.reason && <div className="mt-0.5 truncate text-muted-foreground">{t(a.reason)}</div>}
                  <div className="text-muted-foreground">
                    <SeloDeIA
                      actorKind={a.actor_kind}
                      agentId={a.actor_agent_id ?? null}
                      agentName={a.actor_agent_name ?? null}
                    />
                    {a.performed_by_name ?? t(actorLabel(a.actor_kind))} · {shortDate(a.performed_at, localeDaData)}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <SemLista vazio="Sem atividade." erro={erro} onTentarDeNovo={() => setTentativa((n) => n + 1)} />
          )}
        </section>
        <Separator />
      </>
    ),

    /* Perguntar ao acervo — a MESMA busca que a IA faz, com a origem de cada
       trecho. Colocada DEPOIS das seções de trabalho: é consulta, não é o que o
       atendente abre a conversa para fazer. */
    acervo: (
      <section data-testid="inbox-bloco-acervo">
        <h3 className="text-xs font-semibold">{t("Acervo")}</h3>
        <p className="mt-1 mb-2 text-xs text-muted-foreground">
          {t("Pergunte como a IA perguntaria — a resposta vem com a origem de cada trecho.")}
        </p>
        <AcervoSearch />
      </section>
    ),
  };

  return (
    <aside data-rd-chat={rd("ficha")} className="flex h-full min-w-0 flex-col gap-4 overflow-x-hidden overflow-y-auto border-l border-border bg-background p-4">
      {/*
        A CASCA (oficial #5472, itens 7 a 10): topo fixo + quatro abas. Daqui
        para baixo nada mudou de conteúdo — o `conteudo` é o MESMO mapa de
        módulos do #3008, e a casca só decide em que aba cada um aparece. Ver
        `components/inbox/painel-do-contato-abas.tsx` e o mapa em
        `lib/inbox/abas-do-contato.ts`.

        A FAIXA DO ALTO (#3004/#3008): o recolher do painel, no mesmo lugar do
        recolher do menu da esquerda, e o botão que abre a personalização da
        lateral. Ela existe MESMO sem `onAlternarRecolhido` (o `Sheet` do
        celular, que já tem o próprio gesto de fechar): é por ela que o painel do
        celular chega à personalização. Sem o controle de recolher, o espaço
        dele fica com um vazio — o botão de módulos não muda de lugar.
      */}
      <PainelDoContatoAbas
        topo={
          <div
            className="flex items-center justify-between gap-2 border-b border-border py-1"
            data-testid="inbox-cabecalho-do-painel"
            data-rd-chat={rd("ficha-topo")}
          >
            {rd("ficha-titulo") ? (
              <span data-rd-chat={rd("ficha-titulo")} className="text-sm font-semibold text-text">
                {t("Ficha do contato")}
              </span>
            ) : (
              <DialogoDosModulos modulos={modulos} onSalvos={setModulos} />
            )}
            {onAlternarRecolhido ? (
              <BotaoDeRecolherDoPainel recolhido={false} onAlternar={onAlternarRecolhido} />
            ) : (
              <span aria-hidden />
            )}
          </div>
        }
        identidade={identidade}
        aviso={
          // O AVISO DA RELEITURA QUE FALHOU (oficial #5691): `role="status"`,
          // não `alert` — ele convive com o conteúdo, não substitui a tela.
          desatualizado ? (
            <div
              data-testid="painel-desatualizado"
              role="status"
              aria-live="polite"
              className="flex shrink-0 flex-col gap-1 rounded-md border border-border bg-warning-bg p-2 text-xs"
            >
              <p className="text-foreground">
                {t("A última leitura deste contato falhou. Os dados abaixo são da leitura anterior.")}
              </p>
              <Button size="sm" variant="outline" className="mt-1 self-start" onClick={recarregar}>
                {t("Tentar de novo")}
              </Button>
            </div>
          ) : undefined
        }
        modulos={modulos}
        conteudo={conteudo}
        destaques={{
          resumo:
            resumoEhDesteContato && negocioAtivo ? (
              <NegocioEmDestaque lead={negocioAtivo} onMovido={recarregar} />
            ) : null,
        }}
      />

      {contactId && (
        <PainelDoContato
          contactId={contactId}
          nome={displayName}
          aberto={painelDoContatoAberto}
          onAbertoChange={(aberto) => {
            setPainelDoContatoEm(aberto ? chaveDoPainelDoContato : null);
            // O que se editou na ficha volta para a lateral ao fechar — e para o
            // cabeçalho da conversa (`conversation.contacts`: nome e telefone,
            // que mudam ao anonimizar ou apagar o contato pela ficha).
            if (!aberto) {
              recarregar();
              agendarRecargaDasConversas(qc);
            }
          }}
        />
      )}

      {/* Montado sempre, fora da ordem: o botão que o abre mora no módulo
          Contato, e ele não pode depender de outro módulo estar visível. */}
      {contactId && defaultPipeline.data && (
        <NewLeadDialog
          open={leadDialogOpen}
          onOpenChange={setLeadDialogOpen}
          pipelineId={defaultPipeline.data.pipeline.id}
          stages={defaultPipeline.data.stages}
          // #3038: mesmo recorte do funil — os campos exigidos pela etapa vão
          // no `settings` do funil padrão que este painel já carregou.
          settings={defaultPipeline.data.pipeline.settings}
          contactId={contactId}
          bloqueio={bloqueio}
          onCreated={() => {
            setLeadAtivoId(null);
            recarregar();
          }}
        />
      )}

      {/* Redesign (onda 7): a personalização da lateral no fim da ficha. */}
      {rd("ficha-rodape") ? (
        <div data-rd-chat={rd("ficha-rodape")}>
          <DialogoDosModulos modulos={modulos} onSalvos={setModulos} comRotulo />
        </div>
      ) : null}
    </aside>
  );
}
