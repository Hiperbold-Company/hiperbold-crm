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
import {
  useConfirmacoesDeFerramenta,
  useDecidirConfirmacao,
  type ConfirmacaoDeFerramenta,
} from "@/hooks/ai/useConfirmacoesDeFerramenta";
import { useT } from "@/hooks/i18n/useT";
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { CamposDoPainel, SecaoDoPainel } from "@/components/redesign/CamposDoPainel";
import { SeloDeStatus, type TomDoSelo } from "@/components/redesign/SeloDeStatus";
import { useRedesign } from "@/lib/redesign/contexto";

/** Linha do padrão lista: uma sugestão ainda nova ou já decidida. */
interface LinhaDeSugestao {
  id: string;
  situacao: "nova" | "approve" | "dismiss" | "falhou" | "vencida";
  titulo: string;
  negocio: string;
  quando: string;
  decididaPor: string | null;
  agente: string | null;
  pendente?: PropostaPendente;
  /** Segunda fonte (C20, 1046): etiqueta que a IA quis pôr e espera a equipe. */
  etiqueta?: SugestaoDeEtiqueta;
  /** Terceira fonte (Leva 4, 1049): ação de ferramenta marcada "pede confirmação". */
  confirmacao?: ConfirmacaoDeFerramenta;
}

/**
 * Os argumentos da ferramenta como a equipe deve lê-los antes de aprovar: chave e valor. Id que o
 * servidor resolveu (negócio, etapa, responsável...) aparece pelo NOME; o id fica como detalhe.
 */
function ArgumentosDaFerramenta({
  args,
  rotulos,
}: {
  args: Record<string, unknown> | null | undefined;
  rotulos?: Record<string, string> | null;
}) {
  const entradas = Object.entries(args ?? {});
  if (entradas.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border border-[var(--color-border)] p-2.5 text-xs">
      {entradas.map(([chave, valor]) => {
        const texto = typeof valor === "string" ? valor : JSON.stringify(valor);
        const rotulo = rotulos?.[chave];
        return (
          <div key={chave} className="contents">
            <dt className="font-mono text-[var(--color-text-muted)]">{chave}</dt>
            <dd className="break-words">
              {rotulo ? (
                <>
                  <span>{rotulo}</span>{" "}
                  <span className="font-mono text-xs text-[var(--color-text-muted)]">{texto}</span>
                </>
              ) : (
                texto
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

const ESTILO_RECUSAR =
  "border-[var(--color-error)] text-[var(--color-error)] hover:bg-[var(--color-error-bg)]";

/** Rótulo legível de cada argumento conhecido das ferramentas; chave desconhecida mostra a própria chave. */
function rotuloDoArgumento(chave: string, t: (s: string) => string): string {
  switch (chave) {
    case "lead_id":
      return t("Negócio");
    case "stage_id":
      return t("Etapa");
    case "to_stage_id":
      return t("Etapa de destino");
    case "from_stage_id":
      return t("Etapa de origem");
    case "pipeline_id":
      return t("Funil");
    case "contact_id":
      return t("Contato");
    case "owner_user_id":
      return t("Responsável");
    case "user_id":
    case "to_user_id":
    case "target_user_id":
    case "assigned_to_user_id":
      return t("Pessoa");
    case "agent_id":
      return t("Agente");
    case "reason":
      return t("Motivo");
    case "note":
      return t("Observação");
    case "outcome":
      return t("Desfecho");
    case "tags":
      return t("Marcadores");
    case "title":
      return t("Título");
    default:
      return chave;
  }
}

/** Argumentos no padrão v49 (redesign): rótulo legível, nome resolvido e o valor bruto sempre visível. */
function ArgumentosLegiveis({
  args,
  rotulos,
}: {
  args: Record<string, unknown> | null | undefined;
  rotulos?: Record<string, string> | null;
}) {
  const t = useT();
  const entradas = Object.entries(args ?? {});
  if (entradas.length === 0) return null;
  return (
    <dl className="m-0 flex flex-col gap-2 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-elevated)] p-3 text-sm">
      {entradas.map(([chave, valor]) => {
        const bruto = typeof valor === "string" ? valor : JSON.stringify(valor);
        const nomeado =
          chave === "outcome" && valor === "won"
            ? t("Ganho")
            : chave === "outcome" && valor === "lost"
              ? t("Perdido")
              : rotulos?.[chave];
        return (
          <div key={chave} className="flex flex-col gap-0.5">
            <dt title={chave} className="text-xs text-[var(--color-text-muted)]">
              {rotuloDoArgumento(chave, t)}
            </dt>
            <dd className="m-0 break-words">
              {nomeado ? <span>{nomeado}</span> : null}
              {nomeado ? (
                <span className="block font-mono text-xs text-[var(--color-text-muted)]">{bruto}</span>
              ) : (
                <span>{bruto}</span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/** O que a tela diz quando a ação aprovada não foi feita. */
function motivoDaFalha(codigo: string | null, t: (s: string) => string): string {
  if (codigo === "vencida") return t("Vencida: pedida há mais de 7 dias, a ação não foi feita.");
  if (codigo === "ferramenta_desligada") return t("A ação não foi feita: esta ferramenta foi desligada em IA › Ações.");
  if (codigo === "argumentos_mudaram") {
    return t("Os dados mudaram desde o pedido (o negócio ou o escopo não são mais os mesmos), e a ação não foi feita.");
  }
  return t("Aprovada, mas não foi possível fazer a ação. Motivo técnico: {codigo}").replace("{codigo}", codigo ?? "—");
}

/** Aprovar ou recusar (com motivo opcional) uma ação de ferramenta pendente. */
function DecisaoDaConfirmacao({
  c,
  podeDecidir,
  aoDecidir,
}: {
  c: ConfirmacaoDeFerramenta;
  podeDecidir: boolean;
  aoDecidir: () => void;
}) {
  const t = useT();
  const decidir = useDecidirConfirmacao();
  const [recusando, setRecusando] = useState(false);
  const [motivo, setMotivo] = useState("");
  const botaoRecusa = (
    <Button
      type="button"
      variant="outline"
      className={ESTILO_RECUSAR}
      disabled={!podeDecidir || decidir.isPending}
      onClick={() => setRecusando(true)}
      aria-label={`${t("Recusar")}: ${c.rotulo}`}
    >
      <X size={14} aria-hidden />
      {t("Recusar")}
    </Button>
  );
  return (
    <div className="flex w-full flex-col gap-2">
      {!podeDecidir ? (
        <p className="text-xs text-muted-foreground">{t("Só gerentes e administradores aprovam ações da IA.")}</p>
      ) : null}
      {recusando ? (
        <div
          role="alertdialog"
          aria-label={t("Recusar esta ação?")}
          className="flex w-full flex-col gap-1.5 rounded-[10px] bg-[var(--color-error-bg)] px-3.5 py-3 text-sm"
        >
          <strong className="text-sm">{t("Recusar esta ação?")}</strong>
          <span>{t("A IA não faz a ação e o pedido fica como recusado.")}</span>
          <label className="flex flex-col gap-1 text-xs">
            {t("Motivo (opcional)")}
            <textarea
              className="min-h-[60px] rounded-md border border-border bg-transparent p-2 text-sm"
              maxLength={300}
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
            />
          </label>
          <div className="flex gap-2">
            <Button
              type="button"
              className="bg-[var(--color-error)] text-white hover:brightness-95"
              disabled={!podeDecidir || decidir.isPending}
              onClick={() => {
                decidir.mutate({ id: c.id, decision: "dismiss", revisao: c.revisao, motivo: motivo.trim() || undefined });
                aoDecidir();
              }}
            >
              <X size={14} aria-hidden />
              {t("Confirmar recusa")}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setRecusando(false)}>
              {t("Cancelar")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button
            type="button"
            disabled={!podeDecidir || decidir.isPending}
            onClick={() => {
              decidir.mutate({ id: c.id, decision: "approve", revisao: c.revisao });
              aoDecidir();
            }}
            aria-label={`${t("Aceitar")}: ${c.rotulo}`}
          >
            <Check size={14} aria-hidden />
            {t("Aceitar")}
          </Button>
          {botaoRecusa}
        </div>
      )}
    </div>
  );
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
  // Terceira fonte, também acessória: falha na leitura não derruba as outras.
  const { data: confirmacoes } = useConfirmacoesDeFerramenta();
  const podeDecidirConfirmacao = confirmacoes?.pode_decidir === true;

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
    const daConfirmacao = (c: ConfirmacaoDeFerramenta): LinhaDeSugestao => ({
      id: `f-${c.id}`,
      situacao:
        c.vencida || (c.status === "failed" && c.resultado_codigo === "vencida")
          ? "vencida"
          : c.status === "pending"
            ? "nova"
            : c.status === "approved"
              ? "approve"
              : c.status === "failed"
                ? "falhou"
                : "dismiss",
      titulo: c.rotulo,
      negocio: c.contato ? `${t("Contato")}: ${c.contato}` : t("Ação da IA que pede confirmação"),
      quando: c.status === "pending" ? c.proposed_at : (c.decided_at ?? c.proposed_at),
      decididaPor: c.decided_by,
      agente: c.agent_name,
      confirmacao: c,
    });
    const linhas: LinhaDeSugestao[] = [
      ...(confirmacoes?.pending ?? []).map(daConfirmacao),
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
      ...(confirmacoes?.history ?? []).map(daConfirmacao),
    ];
    const n = (s: LinhaDeSugestao["situacao"]) => linhas.filter((l) => l.situacao === s).length;
    const rotuloDaSituacao = (s: LinhaDeSugestao["situacao"]) =>
      s === "nova"
        ? t("Nova")
        : s === "approve"
          ? t("Aceita")
          : s === "falhou"
            ? t("Não executada")
            : s === "vencida"
              ? t("Vencida")
              : t("Recusada");
    const tomDaSituacao = (s: LinhaDeSugestao["situacao"]): TomDoSelo =>
      s === "nova" ? "atencao" : s === "approve" ? "ok" : s === "falhou" ? "erro" : "neutro";
    return (
      <ListaPadrao<LinhaDeSugestao>
        pontaAPonta
        resumoNoCabecalho
        rotulo={t("Sugestões da IA")}
        descricao={t("Melhorias que a IA propõe para os seus agentes; você aceita ou recusa.")}
        resumo={[
          { rotulo: t("Esperando decisão"), valor: String(n("nova")) },
          { rotulo: t("Já decididas"), valor: String(n("approve") + n("dismiss") + n("falhou") + n("vencida")) },
          // As aceitas das ações de ferramenta (terceira fonte) entram na soma; contagem delas que falhou
          // (`null`) tira o KPI em vez de mostrar um total menor que o real.
          ...(typeof data?.approved_this_month === "number" && confirmacoes?.aprovadas_no_mes !== null
            ? [
                {
                  rotulo: t("Aceitas no mês"),
                  valor: String(data.approved_this_month + (confirmacoes?.aprovadas_no_mes ?? 0)),
                },
              ]
            : []),
        ]}
        contador={(v, total) =>
          t("{n} de {total} sugestões").replace("{n}", String(v)).replace("{total}", String(total))
        }
        busca={{ placeholder: t("Buscar por sugestão") }}
        pilulas={[
          { id: "todos", rotulo: t("Todos"), contagem: linhas.length },
          { id: "nova", rotulo: t("Nova"), contagem: n("nova") },
          { id: "approve", rotulo: t("Aceita"), contagem: n("approve") },
          { id: "dismiss", rotulo: t("Recusada"), contagem: n("dismiss") },
          { id: "vencida", rotulo: t("Vencida"), contagem: n("vencida") },
          { id: "falhou", rotulo: t("Não executada"), contagem: n("falhou") },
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
          { id: "agente", titulo: t("Agente"), ocultarComPainel: true, celula: (l) => <span>{l.agente ?? "—"}</span> },
          {
            id: "quando",
            titulo: t("Quando"),
            ocultarComPainel: true,
            celula: (l) => <span className="whitespace-nowrap">{quando(l.quando, localeDaData)}</span>,
          },
          {
            id: "situacao",
            titulo: t("Situação"),
            celula: (l) => (
              <SeloDeStatus tom={tomDaSituacao(l.situacao)}>{rotuloDaSituacao(l.situacao)}</SeloDeStatus>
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
        seloDoPainel={(l) => (
          <span className="self-start">
            <SeloDeStatus tom={tomDaSituacao(l.situacao)}>{rotuloDaSituacao(l.situacao)}</SeloDeStatus>
          </span>
        )}
        painel={(l) => (
          <div className="flex flex-col gap-5 text-sm">
            <CamposDoPainel
              campos={[
                { rotulo: t("Agente"), valor: l.agente ?? "—" },
                {
                  rotulo: t("Tipo"),
                  valor: l.confirmacao ? t("Ação da IA") : l.etiqueta ? t("Etiqueta") : t("Próximo passo"),
                },
                { rotulo: t("Sobre"), valor: l.negocio },
                { rotulo: t("Quando"), valor: quando(l.quando, localeDaData) },
                { rotulo: t("Situação"), valor: rotuloDaSituacao(l.situacao) },
                l.decididaPor ? { rotulo: t("Decidida por"), valor: l.decididaPor } : null,
              ]}
            />
            {l.confirmacao ? (
              <SecaoDoPainel titulo={t("Dados que a IA enviou")}>
                <p className="m-0 text-xs text-[var(--color-text-muted)]">
                  {l.confirmacao.status === "pending" && l.confirmacao.vencida
                    ? t("Pedida há mais de 7 dias: aprovar não faz mais a ação. Dados que a IA enviou:")
                    : l.confirmacao.status === "pending"
                      ? t("A IA quis fazer esta ação e ela pede confirmação. Ao aprovar, ela é feita agora, com estes dados:")
                      : l.confirmacao.status === "failed"
                        ? motivoDaFalha(l.confirmacao.resultado_codigo, t)
                        : t("Dados que a IA enviou:")}
                </p>
                <ArgumentosLegiveis args={l.confirmacao.args} rotulos={l.confirmacao.rotulos} />
              </SecaoDoPainel>
            ) : null}
          </div>
        )}
        rodapeDoPainel={(l, fechar) => {
          if (l.pendente) {
            return (
              <>
                <Button
                  type="button"
                  disabled={!canDecide || decidir.isPending}
                  onClick={() => {
                    decidir.mutate({ leadId: l.pendente!.lead_id, decision: "approve", seq: l.pendente!.seq });
                    fechar();
                  }}
                  aria-label={`${t("Aceitar")}: ${l.titulo}`}
                >
                  <Check size={14} aria-hidden />
                  {t("Aceitar")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className={ESTILO_RECUSAR}
                  disabled={!canDecide || decidir.isPending}
                  onClick={() => {
                    decidir.mutate({ leadId: l.pendente!.lead_id, decision: "dismiss", seq: l.pendente!.seq });
                    fechar();
                  }}
                  aria-label={`${t("Recusar")}: ${l.titulo}`}
                >
                  <X size={14} aria-hidden />
                  {t("Recusar")}
                </Button>
              </>
            );
          }
          if (l.confirmacao && l.confirmacao.status === "pending") {
            return <DecisaoDaConfirmacao c={l.confirmacao} podeDecidir={podeDecidirConfirmacao} aoDecidir={fechar} />;
          }
          if (l.etiqueta && l.etiqueta.status === "pending") {
            return (
              <>
                <Button
                  type="button"
                  disabled={!canDecide || decidirEtiqueta.isPending}
                  onClick={() => {
                    decidirEtiqueta.mutate({ id: l.etiqueta!.id, decision: "accept" });
                    fechar();
                  }}
                  aria-label={`${t("Aceitar")}: ${l.titulo}`}
                >
                  <Check size={14} aria-hidden />
                  {t("Aceitar")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className={ESTILO_RECUSAR}
                  disabled={!canDecide || decidirEtiqueta.isPending}
                  onClick={() => {
                    decidirEtiqueta.mutate({ id: l.etiqueta!.id, decision: "dismiss" });
                    fechar();
                  }}
                  aria-label={`${t("Recusar")}: ${l.titulo}`}
                >
                  <X size={14} aria-hidden />
                  {t("Recusar")}
                </Button>
              </>
            );
          }
          return null;
        }}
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

      {(confirmacoes?.pending.length ?? 0) > 0 ? (
        <section className="flex flex-col gap-2 rounded-lg border border-border p-4">
          <h2 className="text-sm font-medium">{t("Ações da IA esperando confirmação")}</h2>
          <ul className="flex flex-col gap-4">
            {(confirmacoes?.pending ?? []).map((c) => (
              <li key={c.id} className="flex flex-col gap-2">
                <span className="text-sm font-medium">
                  {c.rotulo}
                  {c.contato ? <span className="text-xs text-muted-foreground"> · {c.contato}</span> : null}
                  {c.agent_name ? <span className="text-xs text-muted-foreground"> · {c.agent_name}</span> : null}
                </span>
                <ArgumentosDaFerramenta args={c.args} rotulos={c.rotulos} />
                <DecisaoDaConfirmacao c={c} podeDecidir={podeDecidirConfirmacao} aoDecidir={() => {}} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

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
