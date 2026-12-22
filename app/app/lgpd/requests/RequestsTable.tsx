"use client";
import { Fragment, useState, type ReactNode } from "react";
import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { useRedesign } from "@/lib/redesign/contexto";
import { CaretRight, UserCircle } from "@/lib/ui/icons";
import { distanciaDoPrazo } from "@/lib/lgpd/contagem-do-prazo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paginacao } from "@/components/ui/paginacao";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Warning } from "@/lib/ui/icons";
import {
  useLgpdRequests,
  type LgpdRequestStatus,
  type LgpdRequestType,
  type SlaBucket,
} from "@/hooks/useLgpdRequests";
import { STATUS_ENCERRADOS_SET } from "@/lib/lgpd/status-encerrados";
import { SlaBanner } from "./SlaBanner";

// ── Label helpers ─────────────────────────────────────────────────────────────

const TYPE_LABELS: Record<LgpdRequestType, string> = {
  redact: "Anonimização cliente",
  data_request: "Solicitação dados",
  store_redact: "Anonimização tenant",
};

const STATUS_LABELS: Record<LgpdRequestStatus, string> = {
  received: "Recebido",
  processing: "Processando",
  completed: "Concluído",
  failed: "Falhou",
  pending_review: "Revisão pendente",
  refused: "Recusado",
};

const STATUS_VARIANT: Record<
  LgpdRequestStatus,
  "default" | "secondary" | "destructive" | "outline"
> = {
  received: "secondary",
  processing: "secondary",
  completed: "default",
  failed: "destructive",
  pending_review: "outline",
  refused: "outline",
};

const SLA_VARIANT: Record<
  SlaBucket,
  "default" | "secondary" | "destructive" | "outline"
> = {
  overdue: "destructive",
  critical: "destructive",
  warning: "outline",
  ok: "default",
};

const SLA_LABELS: Record<SlaBucket, string> = {
  overdue: "Vencido",
  critical: "Crítico",
  warning: "Alerta",
  ok: "OK",
};

// ── Date helpers ──────────────────────────────────────────────────────────────

function fmtRelative(iso: string, t: (texto: string) => string): string {
  try {
    const now = Date.now();
    const then = new Date(iso).getTime();
    const diffMs = now - then;
    const diffMin = Math.floor(diffMs / 60_000);
    if (diffMin < 1) return t("agora");
    if (diffMin < 60) return `${diffMin}${t("min atrás")}`;
    const diffH = Math.floor(diffMin / 60);
    if (diffH < 24) return `${diffH}${t("h atrás")}`;
    const diffD = Math.floor(diffH / 24);
    return `${diffD}${t("d atrás")}`;
  } catch {
    return iso;
  }
}

// O rótulo da coluna "Vence em" e o sinal de urgência que pinta a linha vêm de
// `distanciaDoPrazo`, em `lib/lgpd/contagem-do-prazo.ts`.
//
// Aqui ficava `fmtDistance`, e ela media a distância até o INÍCIO do dia do
// prazo: medido, 23 horas dizendo "atrasado hoje" com o prazo ainda por vencer.
// A conta mora em `lib/` para que o teste meça a conta que a TELA faz — um teste
// que reescreve a fórmula no próprio arquivo de teste mede a si mesmo, e foi
// assim que uma regressão de um dia passou verde no #2170.

// ── Select options ────────────────────────────────────────────────────────────

const ALL = "__ALL__";

type Aba = "abertos" | "encerrados" | "all";

// ── Component ─────────────────────────────────────────────────────────────────

export function RequestsTable({
  baseDoPedido = "/app/lgpd/requests/",
}: {
  /**
   * Prefixo do "Ver". O hub de `/account-suspended` passa o próprio endereço:
   * o detalhe em `/app/lgpd/requests/[id]` mora sob o layout de `/app`, que
   * devolve a empresa suspensa ao hub. String e não função, porque o hub é
   * Server Component e função não atravessa para o cliente.
   */
  baseDoPedido?: string;
} = {}) {
  const t = useT();
  const ligado = useRedesign();
  const tag = tagDeIdioma(useIdioma());
  const [aba, setAba] = useState<Aba>("abertos");
  const [status, setStatus] = useState<LgpdRequestStatus | undefined>();
  const [type, setType] = useState<LgpdRequestType | undefined>();
  const [slaBucket, setSlaBucket] = useState<SlaBucket | undefined>();
  const [page, setPage] = useState(1);

  const q = useLgpdRequests({ status, type, sla_bucket: slaBucket, page, limit: 25 });
  const todas = q.data?.data ?? [];
  const meta = q.data?.meta;
  // Redesign: as abas filtram a página carregada (a rota só filtra por um status).
  const rows = !ligado || aba === "all" ? todas : todas.filter((r) => STATUS_ENCERRADOS_SET.has(r.status) === (aba === "encerrados"));
  // O número só vale quando a página é a lista inteira.
  const listaCompleta = !!meta && !meta.has_more && meta.page === 1;
  const nAbertos = todas.filter((r) => !STATUS_ENCERRADOS_SET.has(r.status)).length;
  const colunas = ligado ? 6 : 8;

  const Casca = ligado ? "section" : Fragment;
  const cascaProps = ligado ? { "data-rd-ajustes": "cartao-cfg", "aria-labelledby": "lgpd-pedidos" } : {};
  const embrulhar = (filtros: ReactNode) =>
    ligado ? (
      <details data-rd-ajustes="lista-cfg">
        <summary>{t("Mais filtros")}</summary>
        {filtros}
      </details>
    ) : (
      filtros
    );

  return (
    <div className="flex flex-col gap-4">
      {/* SLA Banner — shown based on full current page data */}
      {!q.isLoading && todas.length > 0 && <SlaBanner requests={todas} />}

      <Casca {...cascaProps}>
      {ligado && (
        <div data-rd-ajustes="linha-pedido">
          <div>
            <h2 id="lgpd-pedidos">{t("Pedidos de titulares")}</h2>
            <p>
              {t(
                "Pedidos para ver, corrigir ou apagar dados. Ver e corrigir: responder em até 7 dias. Apagar: em até 15 dias.",
              )}
            </p>
          </div>
          <div role="group" aria-label={t("Filtrar pedidos")} data-rd-ajustes="pilula">
            {(
              [
                ["abertos", listaCompleta ? `${t("Abertos")} (${nAbertos})` : t("Abertos")],
                ["encerrados", t("Encerrados")],
                ["all", t("Todos")],
              ] as const
            ).map(([valor, rotulo]) => (
              <button key={valor} type="button" aria-pressed={aba === valor} onClick={() => setAba(valor)}>
                {rotulo}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Toolbar */}
      {embrulhar(
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2">
        <Select
          value={status ?? ALL}
          onValueChange={(v) => {
            setStatus(v === ALL ? undefined : (v as LgpdRequestStatus));
            setPage(1);
          }}
        >
          <SelectTrigger className="h-9 w-[170px]">
            <SelectValue placeholder={t("Status: todos")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("Status: todos")}</SelectItem>
            <SelectItem value="received">{t(STATUS_LABELS.received)}</SelectItem>
            <SelectItem value="processing">{t(STATUS_LABELS.processing)}</SelectItem>
            <SelectItem value="completed">{t(STATUS_LABELS.completed)}</SelectItem>
            <SelectItem value="failed">{t(STATUS_LABELS.failed)}</SelectItem>
            <SelectItem value="pending_review">{t(STATUS_LABELS.pending_review)}</SelectItem>
            <SelectItem value="refused">{t(STATUS_LABELS.refused)}</SelectItem>
          </SelectContent>
        </Select>

        <Select
          value={type ?? ALL}
          onValueChange={(v) => {
            setType(v === ALL ? undefined : (v as LgpdRequestType));
            setPage(1);
          }}
        >
          <SelectTrigger className="h-9 w-[200px]">
            <SelectValue placeholder={t("Tipo: todos")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("Tipo: todos")}</SelectItem>
            <SelectItem value="redact">{t(TYPE_LABELS.redact)}</SelectItem>
            <SelectItem value="data_request">{t(TYPE_LABELS.data_request)}</SelectItem>
            <SelectItem value="store_redact">{t(TYPE_LABELS.store_redact)}</SelectItem>
          </SelectContent>
        </Select>

        <Select
          value={slaBucket ?? ALL}
          onValueChange={(v) => {
            setSlaBucket(v === ALL ? undefined : (v as SlaBucket));
            setPage(1);
          }}
        >
          <SelectTrigger className="h-9 w-[160px]">
            <SelectValue placeholder={t("SLA: todos")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t("SLA: todos")}</SelectItem>
            <SelectItem value="overdue">{t(SLA_LABELS.overdue)}</SelectItem>
            <SelectItem value="critical">{t(SLA_LABELS.critical)}</SelectItem>
            <SelectItem value="warning">{t(SLA_LABELS.warning)}</SelectItem>
            <SelectItem value="ok">{SLA_LABELS.ok}</SelectItem>
          </SelectContent>
        </Select>

        {(status || type || slaBucket) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setStatus(undefined);
              setType(undefined);
              setSlaBucket(undefined);
              setPage(1);
            }}
          >
            {t("Limpar filtros")}
          </Button>
        )}

        {meta && (
          <span className="ml-auto text-xs text-muted-foreground">
            {meta.total} {t(meta.total === 1 ? "solicitação" : "solicitações")}
          </span>
        )}
      </div>,
      )}

      {/* Table */}
      <Card className="overflow-hidden" data-rd-ajustes={ligado ? "lista-cfg" : undefined}>
        <Table className="max-md:block">
          <TableHeader className="max-md:hidden">
            {ligado ? (
              <TableRow>
                <TableHead>{t("Quem pediu")}</TableHead>
                <TableHead>{t("Pedido")}</TableHead>
                <TableHead>{t("Quando")}</TableHead>
                <TableHead>{t("Prazo")}</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead className="w-[60px]" />
              </TableRow>
            ) : (
              <TableRow>
                <TableHead className="w-[90px]">ID</TableHead>
                <TableHead>{t("Tipo")}</TableHead>
                <TableHead>{t("Sujeito")}</TableHead>
                <TableHead>{t("Recebido")}</TableHead>
                <TableHead>{t("Vence")}</TableHead>
                <TableHead>SLA</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead className="w-[60px]" />
              </TableRow>
            )}
          </TableHeader>
          <TableBody className="max-md:block">
            {q.isLoading ? (
              Array.from({ length: 8 }).map((_, i) => (
                <TableRow key={i}>
                  {Array.from({ length: colunas }).map((__, j) => (
                    <TableCell key={j}>
                      <Skeleton className="h-4 w-full" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : q.isError ? (
              <TableRow>
                <TableCell colSpan={colunas} className="text-center">
                  <div className="flex flex-col items-center gap-2 py-8 text-sm text-muted-foreground">
                    <Warning size={24} weight="fill" className="text-error" aria-hidden />
                    <p>{t("Erro ao carregar solicitações.")}</p>
                    <Button size="sm" variant="outline" onClick={() => q.refetch()}>
                      {t("Tentar novamente")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={colunas} className="text-center">
                  <div className="flex flex-col items-center gap-2 py-12 text-sm text-muted-foreground">
                    <Warning size={32} weight="thin" aria-hidden />
                    <p className="font-medium">{t("Nenhuma solicitação LGPD")}</p>
                    <p className="text-xs">
                      {t("Solicitações de dados e anonimizações aparecerão aqui.")}
                    </p>
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              rows.map((r) => {
                const due = distanciaDoPrazo(r.due_at, r.status, t);
                const encerrado = STATUS_ENCERRADOS_SET.has(r.status);
                const subject = ligado && r.contact_name
                  ? r.contact_name
                  : r.external_customer_id
                  ? r.external_customer_id.slice(0, 16)
                  : r.contact_id
                    ? `ctt:${r.contact_id.slice(0, 8)}`
                    : "—";

                if (ligado) {
                  const prazoTom = encerrado ? undefined : r.sla_bucket === "overdue" || r.sla_bucket === "critical" ? "erro" : r.sla_bucket === "warning" ? "atencao" : "ok";
                  return (
                    <TableRow key={r.id} data-rd-ajustes="linha-pedido">
                      <TableCell>
                        <span data-rd-ajustes="icone-q" aria-hidden>
                          <UserCircle size={20} />
                        </span>
                        <span>{subject}</span>
                      </TableCell>
                      <TableCell>
                        <span data-rd-ajustes="pilula">{t(TYPE_LABELS[r.request_type] ?? r.request_type)}</span>
                      </TableCell>
                      <TableCell>
                        <span>{fmtRelative(r.received_at, t)}</span>
                        <small>{new Date(r.received_at).toLocaleDateString(tag)}</small>
                      </TableCell>
                      <TableCell data-tom={prazoTom}>
                        <span>{due.label}</span>
                        {!encerrado && <small data-tom={prazoTom}>{t(SLA_LABELS[r.sla_bucket])}</small>}
                      </TableCell>
                      <TableCell>
                        <span data-rd-ajustes="aviso-info" data-status={r.status}>
                          {t(STATUS_LABELS[r.status] ?? r.status)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Button asChild size="sm" variant="ghost" className="px-2 text-xs">
                          <Link href={`${baseDoPedido}${r.id}`} aria-label={`${t("Ver")}: ${subject}`}>
                            <CaretRight size={16} aria-hidden />
                          </Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                }
                return (
                  <TableRow
                    key={r.id}
                    className="max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:px-4 max-md:py-2"
                  >
                    <TableCell className="font-mono text-xs text-muted-foreground max-md:hidden">
                      {r.id.slice(0, 8)}
                    </TableCell>
                    <TableCell className="max-md:p-0">
                      <Badge variant="secondary" className="whitespace-nowrap text-xs">
                        {t(TYPE_LABELS[r.request_type] ?? r.request_type)}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-[140px] truncate font-mono text-xs max-md:order-first max-md:max-w-none max-md:basis-full max-md:p-0">
                      {subject}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground max-md:hidden">
                      {fmtRelative(r.received_at, t)}
                    </TableCell>
                    <TableCell
                      data-rotulo={t("Vence")}
                      className={`whitespace-nowrap text-xs font-medium max-md:p-0 max-md:before:mr-1.5 max-md:before:text-muted-foreground max-md:before:content-[attr(data-rotulo)] ${due.urgent ? "text-error-fg" : "text-muted-foreground"}`}
                    >
                      {due.label}
                    </TableCell>
                    <TableCell className="max-md:hidden">
                      {encerrado ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : (
                        <Badge variant={SLA_VARIANT[r.sla_bucket]} className="text-xs">
                          {t(SLA_LABELS[r.sla_bucket])}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="max-md:p-0">
                      <Badge
                        variant={STATUS_VARIANT[r.status]}
                        className="whitespace-nowrap text-xs"
                      >
                        {t(STATUS_LABELS[r.status] ?? r.status)}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-md:ml-auto max-md:p-0">
                      <Button asChild size="sm" variant="ghost" className="px-2 text-xs max-md:min-w-11 md:h-7">
                        <Link href={`${baseDoPedido}${r.id}`}>{t("Ver")}</Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </Card>

      {/* Pagination */}
      {meta && (meta.page > 1 || meta.has_more) && (
        <Paginacao pagina={meta.page} temProxima={meta.has_more} carregando={q.isFetching} onIr={setPage} />
      )}
      </Casca>
    </div>
  );
}
