"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { useT } from "@/hooks/i18n/useT";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EtiquetaDaConexao } from "@/components/connections/EtiquetaDaConexao";
import { corDoAvatar } from "@/components/inbox/redesign/marca";
import { useAssignableMembers, type AssignableMember } from "@/hooks/inbox/useAssignableMembers";
import { useClaimConversation } from "@/hooks/inbox/useClaimConversation";
import { useTransferConversation } from "@/hooks/inbox/useTransferConversation";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";
import { useAtRiskLeads, type AtRiskLead } from "@/hooks/leads/useAtRiskLeads";
import { apiClient } from "@/lib/api/client";
import { formatCents } from "@/lib/money";
import { iniciaisDoNome } from "@/lib/ui/iniciais";
import { CheckCircle } from "@/lib/ui/icons";
import { AvisosDoRadar } from "./RiskRadarList";
import { useRecebeAtendimento } from "@/hooks/auth/AuthProvider";
import { quemPodeSerEscolhido } from "@/lib/team/recebe-atendimento";

/**
 * O Radar como o protótipo v49 (Radar.dc.html). Só monta com a chave do
 * redesign LIGADA — a página escolhe entre este e o `RiskRadarList`, e com a
 * chave desligada nenhuma requisição deste arquivo acontece.
 *
 * Os dados são os do radar de sempre (`/api/v1/leads/at-risk`, um item por
 * negócio parado); conexão, última mensagem e atendente vêm da conversa de cada
 * item (`/api/v1/conversations/[id]`, a mesma chave de cache do inbox). Conversa
 * que volta 404 (fora do escopo de quem vê) só esconde essas peças.
 *
 * "Agendar retomada" e "Dispensar" do protótipo ficaram de fora: não há rota.
 */

/** Mais que isto é grave: borda e etiqueta em vermelho (protótipo: `horas > 72`). */
export const HORAS_GRAVE = 72;

/** As opções de "Parado há mais de" (dias). 1 dia é o padrão do radar (24h). */
const OPCOES_DE_DIAS = [1, 3, 7] as const;
type Dias = (typeof OPCOES_DE_DIAS)[number];

type Conversa = ConversationWithContact;

export interface Responsavel {
  /** id do usuário humano; `null` para agente, assistente ou ninguém. */
  userId: string | null;
  nome: string | null;
  /** Mesma distinção do radar de sempre: atendente, agente dono, assistente na conversa ou ninguém. */
  tipo: "humano" | "agente" | "assistente" | "ninguem";
}

/**
 * Quem responde pelo cartão: o atendente da CONVERSA quando há (é quem o
 * "Passar para…" troca); senão o dono do negócio, humano ou agente. Pura.
 */
export function responsavelDoCartao(
  lead: AtRiskLead,
  conversa: Conversa | undefined,
  membros: AssignableMember[],
): Responsavel {
  const nomeDoMembro = (id: string) => membros.find((m) => m.user_id === id)?.full_name ?? null;
  if (conversa?.assigned_to_user_id) {
    const id = conversa.assigned_to_user_id;
    return { userId: id, nome: conversa.assigned_to_user_name ?? nomeDoMembro(id), tipo: "humano" };
  }
  if (lead.owner_user_id) {
    return { userId: lead.owner_user_id, nome: nomeDoMembro(lead.owner_user_id), tipo: "humano" };
  }
  if (lead.owner_kind === "ai") return { userId: null, nome: lead.owner_agent_name, tipo: "agente" };
  // Sem conversa legível (404), o radar ainda sabe que há atendente humano.
  if (lead.assignee_kind === "user") return { userId: null, nome: null, tipo: "humano" };
  // A IA atende a conversa sem ser dona do negócio: não é "sem responsável".
  if ((conversa?.assignee_kind ?? lead.assignee_kind) === "ai") {
    return { userId: null, nome: null, tipo: "assistente" };
  }
  return { userId: null, nome: null, tipo: "ninguem" };
}

/** "Equipe:" quando a última palavra foi nossa; o primeiro nome do cliente quando foi dele. Pura. */
export function quemFalouPorUltimo(conversa: Conversa): "equipe" | "cliente" {
  const entrada = conversa.last_inbound_at ? Date.parse(conversa.last_inbound_at) : NaN;
  const saida = conversa.last_outbound_at ? Date.parse(conversa.last_outbound_at) : NaN;
  if (Number.isNaN(entrada)) return "equipe";
  if (Number.isNaN(saida)) return "cliente";
  return saida > entrada ? "equipe" : "cliente";
}

/** Soma por moeda, para o cartão "em negócios parados". Pura. */
export function totalPorMoeda(leads: AtRiskLead[]): Array<{ moeda: string; centavos: number }> {
  const soma = new Map<string, number>();
  for (const l of leads) {
    if (!l.value_cents || l.value_cents <= 0) continue;
    const moeda = l.currency || "BRL";
    soma.set(moeda, (soma.get(moeda) ?? 0) + l.value_cents);
  }
  return [...soma.entries()].map(([moeda, centavos]) => ({ moeda, centavos }));
}

function destinoDoCartao(lead: AtRiskLead): string {
  return lead.conversation_id
    ? `/app/inbox?id=${lead.conversation_id}`
    : `/app/pipelines/${lead.pipeline_id}?lead=${lead.id}`;
}

function tempoParado(horas: number, t: (texto: string) => string): string {
  if (horas < 24) return `${t("Parado há")} ${Math.max(0, horas)}h`;
  const dias = Math.floor(horas / 24);
  return `${t("Parado há")} ${dias} ${dias === 1 ? t("dia") : t("dias")}`;
}

function followupWhen(iso: string, t: (texto: string) => string): string {
  const diffMs = new Date(iso).getTime() - Date.now();
  if (diffMs <= 0) return t("agora");
  const hours = Math.round(diffMs / 3_600_000);
  if (hours < 48) return `${t("em")} ${Math.max(1, hours)}h`;
  return `${t("em")} ${Math.round(hours / 24)}d`;
}

const TODOS = "todos";
const SEM = "sem";

export function RadarRedesenhado() {
  const t = useT();
  const [dias, setDias] = useState<Dias>(1);
  const [filtroResp, setFiltroResp] = useState<string>(TODOS);
  const [filtroCon, setFiltroCon] = useState<string>(TODOS);

  // 1 dia é o padrão da rota: sem argumento, o hook usa a MESMA chave do quadro.
  const { data, isLoading } = useAtRiskLeads(dias === 1 ? undefined : dias * 24);
  const membros = useAssignableMembers(true).data ?? [];
  const itens = useMemo(() => data?.items ?? [], [data]);

  const idsDasConversas = useMemo(
    () => [...new Set(itens.map((l) => l.conversation_id).filter((c): c is string => !!c))],
    [itens],
  );
  const consultas = useQueries({
    queries: idsDasConversas.map((id) => ({
      queryKey: ["conversation", id],
      retry: false,
      staleTime: 60_000,
      queryFn: () =>
        apiClient.get<{ data: Conversa }>(`/api/v1/conversations/${id}`).then((r) => r.data),
    })),
  });
  const conversas = new Map<string, Conversa>();
  idsDasConversas.forEach((id, i) => {
    const c = consultas[i]?.data;
    if (c) conversas.set(id, c);
  });

  const conexoes = new Map<string, string>();
  for (const c of conversas.values()) {
    if (!c.channel_session_id || conexoes.has(c.channel_session_id)) continue;
    conexoes.set(
      c.channel_session_id,
      c.channel_sessions?.display_name || c.channel_sessions?.phone_number || t("Conexão"),
    );
  }

  // Conexão escolhida que saiu das opções (outro corte de dias) volta a "Todas",
  // senão o select mostraria "Todas" com o filtro ainda valendo.
  const filtroConAtivo = conexoes.has(filtroCon) ? filtroCon : TODOS;

  const linhas = itens
    .filter((l) => {
      const conversa = l.conversation_id ? conversas.get(l.conversation_id) : undefined;
      if (filtroConAtivo !== TODOS && conversa?.channel_session_id !== filtroConAtivo) return false;
      if (filtroResp === TODOS) return true;
      const r = responsavelDoCartao(l, conversa, membros);
      if (filtroResp === SEM) return r.tipo === "ninguem";
      return r.userId === filtroResp;
    })
    .sort((a, b) => b.hours_since_activity - a.hours_since_activity);

  const graves = linhas.filter((l) => l.hours_since_activity > HORAS_GRAVE).length;
  const totais = totalPorMoeda(linhas);
  const textoTotal =
    totais.length === 0 ? formatCents(0, "BRL") : totais.map((x) => formatCents(x.centavos, x.moeda)).join(" · ");

  function limparFiltros() {
    setDias(1);
    setFiltroResp(TODOS);
    setFiltroCon(TODOS);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5" data-testid="radar-redesenhado">
      <div className="flex flex-wrap items-end gap-3.5 max-md:hidden" data-testid="radar-filtros">
        <label className="flex flex-col gap-1.5 text-xs font-semibold text-text-muted">
          {t("Responsável")}
          <select
            className="h-[38px] min-w-[170px] cursor-pointer rounded-lg border border-border-strong bg-surface px-2.5 text-sm font-normal text-text focus-visible:outline-hidden focus-visible:ring-[3px] focus-visible:ring-accent-soft"
            value={filtroResp}
            onChange={(e) => setFiltroResp(e.target.value)}
          >
            <option value={TODOS}>{t("Todos")}</option>
            {membros.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.full_name ?? t("Sem nome")}
              </option>
            ))}
            <option value={SEM}>{t("Sem responsável")}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-semibold text-text-muted">
          {t("Conexão")}
          <select
            className="h-[38px] min-w-[170px] cursor-pointer rounded-lg border border-border-strong bg-surface px-2.5 text-sm font-normal text-text focus-visible:outline-hidden focus-visible:ring-[3px] focus-visible:ring-accent-soft"
            value={filtroConAtivo}
            onChange={(e) => setFiltroCon(e.target.value)}
          >
            <option value={TODOS}>{t("Todas")}</option>
            {[...conexoes.entries()].map(([id, nome]) => (
              <option key={id} value={id}>
                {nome}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-semibold text-text-muted">
          {t("Parado há mais de")}
          <select
            className="h-[38px] min-w-[170px] cursor-pointer rounded-lg border border-border-strong bg-surface px-2.5 text-sm font-normal text-text focus-visible:outline-hidden focus-visible:ring-[3px] focus-visible:ring-accent-soft"
            value={String(dias)}
            onChange={(e) => setDias(Number(e.target.value) as Dias)}
          >
            {OPCOES_DE_DIAS.map((d) => (
              <option key={d} value={d}>
                {d} {d === 1 ? t("dia") : t("dias")}
              </option>
            ))}
          </select>
        </label>
        <div className="flex-1" />
        <div
          className="flex items-center gap-3.5 pb-[9px] text-xs text-text-muted max-md:hidden"
          data-testid="radar-legenda"
        >
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px] bg-warning" aria-hidden />
            {t("Mais de 1 dia")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px] bg-error" aria-hidden />
            {t("Mais de 3 dias")}
          </span>
        </div>
      </div>

      {/* Celular (RadarCelular.dc.html): só o corte de dias, em pílulas. */}
      <div className="flex flex-col gap-2 md:hidden" data-testid="radar-dias-celular">
        <span className="rd-fs-13 text-text-muted">{t("Parado há mais de")}</span>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {OPCOES_DE_DIAS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={dias === d}
              onClick={() => setDias(d)}
              className={`inline-flex min-h-9 flex-none items-center rounded-full border px-3.5 text-sm whitespace-nowrap ${
                dias === d
                  ? "border-accent bg-accent font-semibold text-accent-foreground"
                  : "border-border bg-surface text-text-muted"
              }`}
            >
              {d} {d === 1 ? t("dia") : t("dias")}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      ) : (
        <>
          <section
            aria-label={t("Resumo")}
            className="grid grid-cols-3 gap-3.5 max-md:gap-2"
            data-testid="radar-resumo"
          >
            <CartaoDeResumo numero={String(linhas.length)} rotulo={t("esfriando")} />
            <CartaoDeResumo
              numero={String(graves)}
              rotulo={t("sem resposta há mais de 3 dias")}
              destaque={graves > 0}
            />
            <CartaoDeResumo numero={textoTotal} rotulo={t("em negócios parados")} />
          </section>

          {linhas.length > 0 ? (
            <p className="rd-fs-13 text-text-muted" data-testid="radar-contagem-texto">
              {linhas.length}{" "}
              {linhas.length === 1
                ? t("conversa, da mais antiga para a mais recente")
                : t("conversas, da mais antiga para a mais recente")}
            </p>
          ) : null}

          <section aria-label={t("Lista do radar")} className="flex flex-col gap-3">
            {linhas.map((lead) => (
              <CartaoDoRadar
                key={lead.id}
                lead={lead}
                conversa={lead.conversation_id ? conversas.get(lead.conversation_id) : undefined}
                membros={membros}
              />
            ))}
            {linhas.length === 0 ? (
              <div
                className="flex flex-col items-center gap-2.5 rounded-[14px] border border-dashed border-border-strong bg-surface px-6 py-14 text-center"
                data-testid="radar-empty"
              >
                <span className="inline-flex size-16 items-center justify-center rounded-full bg-success-bg text-success-fg">
                  <CheckCircle size={30} aria-hidden />
                </span>
                <p className="text-lg font-bold">{t("Ninguém esfriando. Bom trabalho!")}</p>
                <p className="max-w-[420px] text-sm text-text-muted">
                  {t("Nada parado com esses filtros. Quando alguém esfriar, aparece aqui.")}
                </p>
                <Button type="button" variant="outline" onClick={limparFiltros}>
                  {t("Mostrar tudo")}
                </Button>
              </div>
            ) : null}
          </section>

          {/* As três listas paralelas do radar de sempre continuam aqui: o
              protótipo não as desenha, e tirá-las perderia função. */}
          <AvisosDoRadar
            semPasso={data?.sem_proximo_passo ?? []}
            vencidas={data?.propostas_vencidas_sem_retomada ?? []}
            esperandoRevisao={data?.propostas_esperando_revisao ?? []}
          />
        </>
      )}
    </div>
  );
}

function CartaoDeResumo({
  numero,
  rotulo,
  destaque = false,
}: {
  numero: string;
  rotulo: string;
  destaque?: boolean;
}) {
  return (
    <div
      className={`flex min-w-0 flex-col gap-1 rounded-xl border bg-surface px-[18px] py-4 max-md:flex-col-reverse max-md:gap-0.5 max-md:border-transparent max-md:bg-surface-elevated max-md:px-3 max-md:py-2.5 ${
        destaque ? "border-[color-mix(in_srgb,var(--color-error)_45%,transparent)]" : "border-border"
      }`}
      data-testid="radar-resumo-cartao"
    >
      <span className="truncate rd-fs-28 font-bold leading-[1.1] max-md:text-lg">{numero}</span>
      <span className="text-sm text-text-muted max-md:text-xs">{rotulo}</span>
    </div>
  );
}

function CartaoDoRadar({
  lead,
  conversa,
  membros,
}: {
  lead: AtRiskLead;
  conversa: Conversa | undefined;
  membros: AssignableMember[];
}) {
  const t = useT();
  const qc = useQueryClient();
  const claim = useClaimConversation();
  const recebeAtendimento = useRecebeAtendimento();
  const transferir = useTransferConversation();

  const grave = lead.hours_since_activity > HORAS_GRAVE;
  const nome = lead.contact_name ?? lead.title;
  const resp = responsavelDoCartao(lead, conversa, membros);
  const ownedByHuman = Boolean(lead.owner_user_id) || lead.assignee_kind === "user";
  const canClaim = recebeAtendimento && Boolean(lead.conversation_id) && !ownedByHuman;
  const temValor = typeof lead.value_cents === "number" && lead.value_cents > 0;
  const tempo = tempoParado(lead.hours_since_activity, t);

  const conexao = conversa
    ? conversa.channel_sessions?.display_name || conversa.channel_sessions?.phone_number || null
    : null;
  const deQuem = conversa
    ? quemFalouPorUltimo(conversa) === "equipe"
      ? t("Equipe:")
      : `${(nome.split(/\s+/)[0] ?? nome).trim()}:`
    : null;

  function handleClaim() {
    if (!lead.conversation_id) return;
    claim.mutate(
      { conversation_id: lead.conversation_id },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: ["leads-at-risk"] });
          toast.success(t("Você assumiu a demanda"));
        },
      },
    );
  }

  function handlePassar(paraId: string) {
    if (!paraId || !lead.conversation_id) return;
    transferir.mutate(
      { conversation_id: lead.conversation_id, to_user_id: paraId },
      { onSuccess: () => qc.invalidateQueries({ queryKey: ["leads-at-risk"] }) },
    );
  }

  const selo = lead.agenda?.appointment_id
    ? t(
        lead.agenda.motivo === "presenca_vencida"
          ? "Presença não confirmada · revise o compromisso"
          : lead.agenda.motivo === "presenca_pendente"
            ? "Confirme a presença · cobrança aguardando"
            : "Compromisso agendado · cobrança aguardando",
      )
    : lead.in_flight && lead.next_followup_at
      ? `${t("Assistente retorna")} ${followupWhen(lead.next_followup_at, t)}`
      : null;

  return (
    <article
      className={`rounded-xl border border-border border-l-4 bg-surface px-4 py-3.5 ${
        grave ? "border-l-error" : "border-l-warning"
      }`}
      aria-label={`${nome}, ${tempo.toLowerCase()}`}
      data-testid="radar-item"
      data-risk={lead.risk}
      data-grave={grave ? "sim" : "nao"}
    >
      {/* Computador: uma linha de cinco colunas (Radar.dc.html). Abaixo de lg:
          avatar, nome e negócio, tempo; a mensagem embaixo, inteira
          (RadarCelular.dc.html). A ordem do DOM é a mesma nos dois. */}
      <div className="grid grid-cols-[44px_minmax(0,1fr)_190px_150px_170px] grid-rows-[auto_auto] items-center gap-x-4 gap-y-[5px] max-lg:grid-cols-[40px_minmax(0,1fr)_auto] max-lg:gap-x-2.5 max-lg:gap-y-2">
        <span
          className="row-span-2 inline-flex size-11 flex-none items-center justify-center rounded-full bg-[var(--rd-chat-avatar,var(--color-accent))] text-base font-semibold text-[var(--rd-chat-avatar-texto,var(--color-accent-fg))] max-lg:size-10 max-lg:text-sm"
          data-rd-cor={corDoAvatar(lead.contact_id ?? lead.id)}
          aria-hidden
        >
          {iniciaisDoNome(nome) ?? "?"}
        </span>
        <div className="col-start-2 row-start-1 flex min-w-0 items-center gap-2 self-end max-lg:self-auto">
          <span className="truncate rd-fs-15 font-semibold max-md:text-base">{nome}</span>
          {conexao ? (
            <EtiquetaDaConexao
              texto={conexao}
              cor={conversa?.channel_sessions?.label_color}
              title={t("Conexão usada nesta conversa")}
              className="h-5 flex-none px-2 rd-fs-11 font-medium max-md:hidden"
            />
          ) : null}
        </div>
        {conversa?.last_message_preview ? (
          <div className="col-start-2 row-start-2 flex min-w-0 gap-1.5 self-start rd-fs-13 max-lg:col-span-3 max-lg:col-start-1 max-lg:row-start-3 max-md:text-sm">
            <span className="flex-none font-semibold text-text-muted">{deQuem}</span>
            <span className="min-w-0 truncate max-lg:whitespace-normal max-lg:text-text-muted">
              {conversa.last_message_preview}
            </span>
          </div>
        ) : null}
        <div className="col-start-3 row-span-2 row-start-1 flex min-w-0 flex-col gap-0.5 max-lg:col-start-2 max-lg:row-span-1 max-lg:row-start-2">
          {temValor ? (
            <span className="rd-fs-15 font-semibold max-lg:rd-fs-13">
              {formatCents(lead.value_cents as number, lead.currency || "BRL")}
            </span>
          ) : null}
          <span className={`truncate ${temValor ? "text-xs" : "rd-fs-13"} text-text-muted`}>{lead.title}</span>
        </div>
        <div className="col-start-4 row-span-2 row-start-1 max-lg:col-start-3 max-lg:row-span-1">
          <span
            className={`inline-flex h-[26px] items-center whitespace-nowrap rounded-full px-2.5 text-xs font-semibold ${
              grave ? "bg-error-bg text-error" : "bg-warning-bg text-warning-fg"
            }`}
          >
            {tempo}
          </span>
        </div>
        <div
          className="col-start-5 row-span-2 row-start-1 flex min-w-0 items-center gap-2 max-lg:col-span-3 max-lg:col-start-1 max-lg:row-span-1 max-lg:row-start-4 max-md:hidden"
          data-testid="radar-assignee"
        >
          {resp.nome ? (
            <span
              className="inline-flex size-7 flex-none items-center justify-center rounded-full bg-[var(--rd-chat-avatar,var(--color-accent))] rd-fs-10 font-semibold text-[var(--rd-chat-avatar-texto,var(--color-accent-fg))]"
              data-rd-cor={corDoAvatar(resp.userId ?? lead.owner_agent_id ?? resp.nome)}
              aria-hidden
            >
              {iniciaisDoNome(resp.nome) ?? "?"}
            </span>
          ) : (
            <span
              className="inline-flex size-7 flex-none items-center justify-center rounded-full border border-dashed border-border-strong text-xs text-text-muted"
              aria-hidden
            >
              ?
            </span>
          )}
          <span className="min-w-0 truncate rd-fs-13">
            {resp.nome ??
              (resp.tipo === "agente"
                ? t("sem nome")
                : resp.tipo === "assistente"
                  ? t("Assistente na conversa")
                  : resp.tipo === "humano"
                    ? t("Com atendente")
                    : t("Sem responsável"))}
          </span>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <Button asChild size="sm" className="max-md:min-h-11 max-md:flex-1">
          <Link href={destinoDoCartao(lead)}>{t("Responder")}</Link>
        </Button>
        {lead.conversation_id ? (
          <select
            className="h-[34px] w-[150px] cursor-pointer max-md:h-11 max-md:w-auto max-md:min-w-0 max-md:flex-1 rounded-lg border border-border-strong bg-surface px-2.5 rd-fs-13 font-semibold text-text focus-visible:outline-hidden focus-visible:ring-[3px] focus-visible:ring-accent-soft disabled:opacity-50"
            aria-label={`${t("Passar para…")} ${nome}`}
            value=""
            disabled={transferir.isPending}
            onChange={(e) => handlePassar(e.target.value)}
            data-testid="radar-passar"
          >
            <option value="">{t("Passar para…")}</option>
            {quemPodeSerEscolhido(membros)
              .filter((m) => m.user_id !== resp.userId)
              .map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.full_name ?? t("Sem nome")}
                </option>
              ))}
          </select>
        ) : null}
        {canClaim ? (
          <Button
            size="sm"
            variant="outline"
            disabled={claim.isPending}
            onClick={handleClaim}
            data-testid="radar-claim"
            className="max-md:min-h-11 max-md:flex-1"
          >
            {t("Assumir")}
          </Button>
        ) : null}
        {selo ? (
          <span className="inline-flex h-6 items-center rounded-full bg-accent-soft px-2 rd-fs-11 font-semibold text-accent">
            {selo}
          </span>
        ) : null}
        {lead.agenda?.appointment_id ? (
          <Link
            className="text-xs underline"
            href={`/app/agenda?compromisso=${lead.agenda.appointment_id}`}
          >
            {t("Ver compromisso")}
          </Link>
        ) : null}
      </div>
    </article>
  );
}
