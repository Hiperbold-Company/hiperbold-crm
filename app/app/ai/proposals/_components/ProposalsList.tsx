"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import type { Locale } from "date-fns";
import { useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useProposals,
  useDecidirProposta,
  type DecisaoPassada,
  type PropostaPendente,
} from "@/hooks/leads/useProposals";
import { Check, X } from "@/lib/ui/icons";
import {
  useDecidirSugestaoDeEtiqueta,
  useSugestoesDeEtiqueta,
  type SugestaoDeEtiqueta,
} from "@/hooks/tags/useSugestoesDeEtiqueta";
import { useT } from "@/hooks/i18n/useT";
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { SeloDeStatus } from "@/components/redesign/SeloDeStatus";
import { useRedesign } from "@/lib/redesign/contexto";

/** Linha do padrão lista: uma sugestão ainda nova ou já decidida. */
interface LinhaDeSugestao {
  id: string;
  situacao: "nova" | "approve" | "dismiss";
  titulo: string;
  negocio: string;
  quando: string;
  decididaPor: string | null;
  agente: string | null;
  pendente?: PropostaPendente;
  /** Segunda fonte (C20, 1046): etiqueta que a IA quis pôr e espera a equipe. */
  etiqueta?: SugestaoDeEtiqueta;
}

function quando(iso: string, locale: Locale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return formatDistanceToNowStrict(d, { addSuffix: true, locale: locale });
}

export function ProposalsList({ canDecide }: { canDecide: boolean }) {
  const t = useT();
  const ligado = useRedesign();
  const localeDaData = useLocaleDeData();
  const [tab, setTab] = useState<"pending" | "history">("pending");
  const { data, isLoading } = useProposals();
  const decidir = useDecidirProposta();
  // A fila de etiquetas é acessória: falha na leitura não derruba a lista de próximas ações.
  const { data: etiquetas } = useSugestoesDeEtiqueta();
  const decidirEtiqueta = useDecidirSugestaoDeEtiqueta();

  if (ligado) {
    const rotuloDoAlvo = (e: SugestaoDeEtiqueta) =>
      `${e.alvo === "lead" ? t("Negócio") : e.alvo === "contact" ? t("Contato") : t("Conversa")}: ${e.alvo_rotulo ?? "—"}`;
    const daEtiqueta = (e: SugestaoDeEtiqueta): LinhaDeSugestao => ({
      id: `e-${e.id}`,
      situacao: e.status === "pending" ? "nova" : e.status === "accepted" ? "approve" : "dismiss",
      titulo: `${t("Aplicar a etiqueta")} “${e.tag}”`,
      negocio: rotuloDoAlvo(e),
      quando: e.status === "pending" ? e.proposed_at : (e.decided_at ?? e.proposed_at),
      decididaPor: e.decided_by,
      agente: e.agent_name,
      etiqueta: e,
    });
    const linhas: LinhaDeSugestao[] = [
      ...(data?.pending ?? []).map((p): LinhaDeSugestao => ({
        id: `p-${p.lead_id}-${p.seq}`,
        situacao: "nova",
        titulo: p.next_action,
        negocio: [p.lead_title, p.contact_name].filter(Boolean).join(" · "),
        quando: p.proposed_at,
        decididaPor: null,
        agente: p.agent_name ?? null,
        pendente: p,
      })),
      ...(data?.history ?? []).map((d): LinhaDeSugestao => ({
        id: `h-${d.activity_id}`,
        situacao: d.decision,
        titulo: d.next_action,
        negocio: d.lead_title,
        quando: d.decided_at,
        decididaPor: d.decided_by,
        agente: d.agent_name ?? null,
      })),
      ...(etiquetas?.pending ?? []).map(daEtiqueta),
      ...(etiquetas?.history ?? []).map(daEtiqueta),
    ];
    const n = (s: LinhaDeSugestao["situacao"]) => linhas.filter((l) => l.situacao === s).length;
    const rotuloDaSituacao = (s: LinhaDeSugestao["situacao"]) =>
      s === "nova" ? t("Nova") : s === "approve" ? t("Aprovada") : t("Ignorada");
    return (
      <ListaPadrao<LinhaDeSugestao>
        pontaAPonta
        resumoNoCabecalho
        rotulo={t("Sugestões da IA")}
        descricao={t("Melhorias que a IA propõe para os seus agentes; você aceita ou recusa.")}
        resumo={[
          { rotulo: t("Esperando decisão"), valor: String(n("nova")) },
          { rotulo: t("Já decididas"), valor: String(n("approve") + n("dismiss")) },
          ...(typeof data?.approved_this_month === "number"
            ? [{ rotulo: t("Aceitas no mês"), valor: String(data.approved_this_month) }]
            : []),
        ]}
        contador={(v, total) =>
          t("{n} de {total} sugestões").replace("{n}", String(v)).replace("{total}", String(total))
        }
        busca={{ placeholder: t("Buscar por sugestão") }}
        pilulas={[
          { id: "todos", rotulo: t("Todos"), contagem: linhas.length },
          { id: "nova", rotulo: t("Nova"), contagem: n("nova") },
          { id: "approve", rotulo: t("Aprovada"), contagem: n("approve") },
          { id: "dismiss", rotulo: t("Ignorada"), contagem: n("dismiss") },
        ]}
        colunas={[
          {
            id: "sugestao",
            titulo: t("Sugestão"),
            celula: (l) => (
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="block max-w-[460px] truncate font-semibold">{l.titulo}</span>
                <span className="truncate text-xs text-[var(--color-text-muted)]">{l.negocio}</span>
              </span>
            ),
          },
          { id: "agente", titulo: t("Agente"), celula: (l) => <span>{l.agente ?? "—"}</span> },
          {
            id: "quando",
            titulo: t("Quando"),
            celula: (l) => <span className="whitespace-nowrap">{quando(l.quando, localeDaData)}</span>,
          },
          {
            id: "situacao",
            titulo: t("Situação"),
            celula: (l) => (
              <SeloDeStatus tom={l.situacao === "nova" ? "atencao" : l.situacao === "approve" ? "ok" : "neutro"}>
                {rotuloDaSituacao(l.situacao)}
              </SeloDeStatus>
            ),
          },
        ]}
        linhas={linhas}
        chave={(l) => l.id}
        filtrar={(l, { busca, pilula }) =>
          (pilula === "todos" || l.situacao === pilula) &&
          `${l.titulo} ${l.negocio}`.toLowerCase().includes(busca.trim().toLowerCase())
        }
        tituloDoPainel={(l) => l.titulo}
        painel={(l, fechar) => (
          <div className="space-y-4 text-sm">
            <SeloDeStatus tom={l.situacao === "nova" ? "atencao" : l.situacao === "approve" ? "ok" : "neutro"}>
              {rotuloDaSituacao(l.situacao)}
            </SeloDeStatus>
            <p>{l.titulo}</p>
            <p className="text-xs text-[var(--color-text-muted)]">
              {l.negocio} · {quando(l.quando, localeDaData)}
              {l.decididaPor ? ` · ${t("por")} ${l.decididaPor}` : ""}
            </p>
            {l.pendente ? (
              <div className="flex gap-2">
                <Button
                  type="button"
                  disabled={!canDecide || decidir.isPending}
                  onClick={() => {
                    decidir.mutate({ leadId: l.pendente!.lead_id, decision: "approve", seq: l.pendente!.seq });
                    fechar();
                  }}
                  aria-label={`${t("Aprovar")}: ${l.titulo}`}
                >
                  <Check size={14} aria-hidden />
                  {t("Aprovar")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canDecide || decidir.isPending}
                  onClick={() => {
                    decidir.mutate({ leadId: l.pendente!.lead_id, decision: "dismiss", seq: l.pendente!.seq });
                    fechar();
                  }}
                  aria-label={`${t("Ignorar")}: ${l.titulo}`}
                >
                  <X size={14} aria-hidden />
                  {t("Ignorar")}
                </Button>
              </div>
            ) : null}
            {l.etiqueta && l.etiqueta.status === "pending" ? (
              <div className="flex gap-2">
                <Button
                  type="button"
                  disabled={!canDecide || decidirEtiqueta.isPending}
                  onClick={() => {
                    decidirEtiqueta.mutate({ id: l.etiqueta!.id, decision: "accept" });
                    fechar();
                  }}
                  aria-label={`${t("Aprovar")}: ${l.titulo}`}
                >
                  <Check size={14} aria-hidden />
                  {t("Aprovar")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canDecide || decidirEtiqueta.isPending}
                  onClick={() => {
                    decidirEtiqueta.mutate({ id: l.etiqueta!.id, decision: "dismiss" });
                    fechar();
                  }}
                  aria-label={`${t("Ignorar")}: ${l.titulo}`}
                >
                  <X size={14} aria-hidden />
                  {t("Ignorar")}
                </Button>
              </div>
            ) : null}
          </div>
        )}
        vazio={
          isLoading ? (
            <Skeleton className="mx-auto h-10 w-full" />
          ) : (
            t("Quando o assistente sugerir um próximo passo, ele aparece aqui — e some daqui assim que você decidir.")
          )
        }
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <Tabs value={tab} onValueChange={(v) => setTab(v as "pending" | "history")}>
        <TabsList>
          <TabsTrigger value="pending">
            {t("Aguardando decisão")}{data ? ` (${data.pending.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="history">{t("Já decididas")}</TabsTrigger>
        </TabsList>
      </Tabs>

      {isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : tab === "pending" ? (
        <Pendentes
          itens={data?.pending ?? []}
          canDecide={canDecide}
          pending={decidir.isPending}
          onDecidir={(leadId, decision, seq) => decidir.mutate({ leadId, decision, seq })}
        />
      ) : (
        <Historico itens={data?.history ?? []} />
      )}
    </div>
  );
}

function Pendentes({
  itens,
  canDecide,
  pending,
  onDecidir,
}: {
  itens: PropostaPendente[];
  canDecide: boolean;
  pending: boolean;
  onDecidir: (leadId: string, decision: "approve" | "dismiss", seq: number) => void;
}) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  if (itens.length === 0) {
    return (
      <Vazio
        titulo={t("Nenhuma proposta esperando você")}
        detalhe={t(
          "Quando o assistente sugerir um próximo passo, ele aparece aqui — e some daqui assim que você decidir.",
        )}
      />
    );
  }

  return (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {itens.map((p) => (
        <li key={`${p.lead_id}-${p.seq}`} className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-sm font-medium">{p.lead_title}</span>
            {p.contact_name && (
              <span className="text-xs text-muted-foreground">· {p.contact_name}</span>
            )}
            {p.stage_name && (
              <Badge variant="secondary" className="text-2xs">
                {p.stage_name}
              </Badge>
            )}
            {/* Há quanto tempo espera é a informação que decide a ORDEM de quem
                olha — por isso fica na linha do título, não escondida embaixo. */}
            <span className="text-xs text-muted-foreground">
              {t("proposta")} {quando(p.proposed_at, localeDaData)}
            </span>
          </div>

          <p className="text-sm text-foreground/90">{p.next_action}</p>

          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={!canDecide || pending}
              onClick={() => onDecidir(p.lead_id, "approve", p.seq)}
              aria-label={`${t("Aprovar")}: ${p.next_action}`}
            >
              <Check size={14} aria-hidden />
              {t("Aprovar")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!canDecide || pending}
              onClick={() => onDecidir(p.lead_id, "dismiss", p.seq)}
              aria-label={`${t("Ignorar")}: ${p.next_action}`}
            >
              <X size={14} aria-hidden />
              {t("Ignorar")}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Historico({ itens }: { itens: DecisaoPassada[] }) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  if (itens.length === 0) {
    return (
      <Vazio
        titulo={t("Nenhuma decisão registrada ainda")}
        detalhe={t(
          "Aprovar e ignorar viram registro — os dois. Quando você decidir a primeira, ela fica aqui.",
        )}
      />
    );
  }

  return (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {itens.map((d) => (
        <li key={d.activity_id} className="flex flex-col gap-1.5 p-4">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            {/* IGNORAR NÃO É "NADA ACONTECEU": ganha o mesmo destaque visual de
                aprovar, porque a wave 4 existe exatamente para que a recusa
                seja uma decisão registrada e não uma ausência. */}
            <Badge variant={d.decision === "approve" ? "success" : "secondary"}>
              {d.decision === "approve" ? t("Aprovada") : t("Ignorada")}
            </Badge>
            <span className="text-sm font-medium">{d.lead_title}</span>
            <span className="text-xs text-muted-foreground">
              {t("por")} {d.decided_by ?? "—"} · {quando(d.decided_at, localeDaData)}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">{d.next_action}</p>
        </li>
      ))}
    </ul>
  );
}

function Vazio({ titulo, detalhe }: { titulo: string; detalhe: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center">
      <p className="text-sm font-medium">{titulo}</p>
      <p className="max-w-md text-xs text-muted-foreground">{detalhe}</p>
    </div>
  );
}
