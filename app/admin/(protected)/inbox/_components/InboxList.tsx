"use client";

import { padraoDiaEMes } from "@/lib/i18n/datas";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import type { Locale } from "date-fns";
import { useState, useCallback, useMemo, useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { useRouter, useParams } from "next/navigation";
import { useAdminInbox, type AdminConversationRow } from "@/hooks/useAdminInbox";
import { LIMITE_DE_RELATOS_NA_CAIXA, useAdminRelatos, type AdminRelatoRow } from "@/hooks/useAdminRelatos";
import { ROTULO_DO_STATUS_DO_RELATO } from "@/lib/relatos/regras";
import { useAdminInboxRealtime } from "@/hooks/useAdminInboxRealtime";
import { TenantBadge } from "@/components/admin/inbox/TenantBadge";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { CircleNotch, MagnifyingGlass } from "@/lib/ui/icons";
import { ApiError } from "@/lib/api/types";
import { cn } from "@/lib/utils";
import { format, formatDistanceToNowStrict } from "date-fns";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { PlataformaBusca } from "@/components/redesign/PlataformaTela";

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState<T>(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setDebounced(value), delay);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [value, delay]);
  return debounced;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeTime(iso: string | null, locale: Locale): string {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return format(d, "HH:mm");
  const diff = (now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24);
  if (diff < 7) return formatDistanceToNowStrict(d, { addSuffix: false, locale: locale });
  return format(d, padraoDiaEMes(locale));
}

function contactName(row: AdminConversationRow, t: (texto: string) => string): string {
  return row.contacts?.name?.trim() || row.contacts?.phone_number || t("Sem nome");
}

// ---------------------------------------------------------------------------
// Status filter options
// ---------------------------------------------------------------------------

const STATUS_OPTIONS = [
  { value: "all", label: "Todos" },
  { value: "pending", label: "Pendente" },
  { value: "open", label: "Aberto" },
  { value: "resolved", label: "Resolvido" },
] as const;

type FiltroDaCaixa = "all" | "pending" | "open" | "resolved" | "relatos";

/** Item da lista misturada (redesign ligado): conversa ou relato, ordenados pela data. */
type ItemDaCaixa =
  | { tipo: "conversa"; quando: number; row: AdminConversationRow }
  | { tipo: "relato"; quando: number; relato: AdminRelatoRow };

const ROTULO_STATUS_CONVERSA: Record<string, string> = {
  pending: "Pendente",
  open: "Aberto",
  resolved: "Resolvido",
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function InboxList({ filhos }: { filhos?: ReactNode } = {}) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const ligado = useRedesign();
  const router = useRouter();
  const params = useParams();
  const selectedId = params?.conversationId as string | undefined;

  const [rawSearch, setRawSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<FiltroDaCaixa>("all");
  const [tenantFilter] = useState<string | undefined>(undefined);

  const debouncedSearch = useDebounced(rawSearch, 300);

  // Realtime: invalidates ["admin", "inbox"] on message INSERT
  useAdminInboxRealtime();

  const filters = useMemo(
    () => ({
      q: debouncedSearch || undefined,
      status: statusFilter === "all" || statusFilter === "relatos" ? undefined : statusFilter,
      tenant_id: tenantFilter,
    }),
    [debouncedSearch, statusFilter, tenantFilter],
  );

  const { data, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading, isError, error } =
    useAdminInbox(filters);

  const pedeAcompanhamento =
    isError && error instanceof ApiError && error.code === "support_session_required";

  const rows = useMemo(
    () => data?.pages.flatMap((p) => p.data) ?? [],
    [data],
  );

  // Relatos: só com o redesign ligado, e não dependem de acompanhamento.
  const {
    data: relatosBrutos,
    isLoading: relatosCarregando,
    isError: relatosFalharam,
  } = useAdminRelatos(ligado);
  // Chip "Relatos": a lista é só de relatos, então carregamento, erro, "carregar mais" e o "+" do
  // contador das conversas não valem aqui.
  const soRelatos = ligado && statusFilter === "relatos";

  const itens = useMemo<ItemDaCaixa[]>(() => {
    if (!ligado) return [];
    const termo = debouncedSearch.trim().toLowerCase();
    const conversas: ItemDaCaixa[] =
      statusFilter === "relatos"
        ? []
        : rows.map((row) => ({
            tipo: "conversa",
            quando: new Date(row.last_message_at ?? row.created_at).getTime(),
            row,
          }));
    const relatos: ItemDaCaixa[] =
      statusFilter === "all" || statusFilter === "relatos"
        ? (relatosBrutos ?? [])
            .filter(
              (r) =>
                !termo ||
                r.description.toLowerCase().includes(termo) ||
                (r.empresa ?? "").toLowerCase().includes(termo),
            )
            .map((relato) => ({ tipo: "relato", quando: new Date(relato.created_at).getTime(), relato }))
        : [];
    return [...conversas, ...relatos].sort((a, b) => b.quando - a.quando);
  }, [ligado, rows, relatosBrutos, statusFilter, debouncedSearch]);

  const handleSelect = useCallback(
    (id: string) => {
      router.push(`/admin/inbox/${id}`);
    },
    [router],
  );

  const cabecalho = (
    <div data-rd-plataforma="inbox-cabecalho">
      <div>
        <h1>{t("Caixa de entrada")}</h1>
        <p>{t("Conversas de todas as empresas, só para leitura.")}</p>
      </div>
      <PlataformaBusca
        placeholder={t("Buscar mensagem...")}
        valor={rawSearch}
        onChange={setRawSearch}
        chips={[
          ...STATUS_OPTIONS.map((o) => ({ id: o.value, rotulo: t(o.label) })),
          { id: "relatos", rotulo: t("Relatos") },
        ]}
        ativo={statusFilter}
        onChip={(id) => setStatusFilter(id as FiltroDaCaixa)}
        contador={
          soRelatos
            ? relatosCarregando
              ? undefined
              : `${itens.length} ${t("itens")}`
            : isLoading
              ? undefined
              : `${itens.length}${hasNextPage ? "+" : ""} ${t("itens")}`
        }
      />
    </div>
  );

  const renderConversa = (row: AdminConversationRow, comSelo: boolean) => {
    const isSelected = selectedId === row.id;
    const name = contactName(row, t);
    const org = row.organizations;
    const unread = row.unread_count_for_assignee ?? 0;
    const preview = row.last_message_preview?.trim() || t("Sem mensagens");
    const time = relativeTime(row.last_message_at, localeDaData);

    return (
      <button
        key={row.id}
        type="button"
        onClick={() => handleSelect(row.id)}
        className={cn(
          "group flex w-full flex-col gap-1 border-b border-border px-3 py-2.5 text-left transition-colors hover:bg-accent/40",
          isSelected && "bg-accent/60",
        )}
        aria-current={isSelected ? "true" : undefined}
      >
        <div className="flex items-center justify-between gap-2">
          {comSelo ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <Badge variant="outline" className="shrink-0 text-2xs">{t("Conversa")}</Badge>
              <span className="truncate text-sm font-medium">{name}</span>
            </span>
          ) : (
            <span className="truncate text-sm font-medium">{name}</span>
          )}
          <span className="shrink-0 text-2xs text-muted-foreground">{time}</span>
        </div>

        {org && (
          <div className="flex items-center gap-1">
            <TenantBadge name={org.display_name} slug={org.slug} size="sm" />
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {preview.length > 55 ? `${preview.slice(0, 55)}…` : preview}
          </p>
          {comSelo ? (
            <span className="flex shrink-0 items-center gap-1">
              {ROTULO_STATUS_CONVERSA[row.status] && (
                <Badge variant="secondary" className="text-2xs">
                  {t(ROTULO_STATUS_CONVERSA[row.status] as string)}
                </Badge>
              )}
              {unread > 0 && <Badge className="h-4 min-w-4 px-1.5 text-2xs">{unread}</Badge>}
            </span>
          ) : (
            unread > 0 && <Badge className="h-4 min-w-4 shrink-0 px-1.5 text-2xs">{unread}</Badge>
          )}
        </div>
      </button>
    );
  };

  const corpo = (
      <div className="flex-1 overflow-y-auto">
        {(soRelatos ? relatosCarregando : isLoading) && (
          <div className="flex items-center justify-center py-8 text-muted-foreground">
            <CircleNotch size={20} className="animate-spin" aria-label={t("Carregando")} />
          </div>
        )}

        {pedeAcompanhamento && !soRelatos && (
          <div className="p-4 text-center" data-testid="caixa-pede-acompanhamento">
            <p className="text-sm font-medium">{t("Abra um acompanhamento para ver as conversas")}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "Por segurança, as conversas de uma empresa só aparecem enquanto um acompanhamento dela estiver aberto. Abra o acompanhamento na página da empresa e volte aqui.",
              )}
            </p>
            <Link
              href="/admin/tenants"
              className="mt-3 inline-block text-xs font-medium underline underline-offset-2"
            >
              {t("Ir para as empresas")}
            </Link>
          </div>
        )}

        {isError && !pedeAcompanhamento && !soRelatos && (
          <p className="p-4 text-center text-xs text-destructive">
            {t("Falha ao carregar conversas.")}
          </p>
        )}

        {soRelatos && relatosFalharam && (
          <p className="p-4 text-center text-xs text-destructive" data-testid="caixa-relatos-erro">
            {t("Falha ao carregar relatos.")}
          </p>
        )}

        {!isLoading && !pedeAcompanhamento && !ligado && rows.length === 0 && (
          <p className="p-4 text-center text-xs text-muted-foreground">
            {t("Nenhuma conversa encontrada.")}
          </p>
        )}

        {(soRelatos
          ? !relatosCarregando && !relatosFalharam && itens.length === 0
          : ligado && !isLoading && itens.length === 0 && !pedeAcompanhamento && !isError) && (
          <p className="p-4 text-center text-xs text-muted-foreground">
            {t("Nada encontrado")}
          </p>
        )}

        {ligado &&
          itens.map((item) =>
            item.tipo === "relato" ? (
              <button
                key={`relato-${item.relato.id}`}
                type="button"
                data-testid="caixa-item-relato"
                onClick={() =>
                  router.push(
                    `/admin/relatos?status=${encodeURIComponent(item.relato.status)}&id=${encodeURIComponent(item.relato.id)}`,
                  )
                }
                className="group flex w-full flex-col gap-1 border-b border-border px-3 py-2.5 text-left transition-colors hover:bg-accent/40"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <Badge variant="outline" className="text-2xs">{t("Relato")}</Badge>
                    <Badge variant="secondary" className="text-2xs">
                      {t(ROTULO_DO_STATUS_DO_RELATO[item.relato.status] ?? item.relato.status)}
                    </Badge>
                  </span>
                  <span className="shrink-0 text-2xs text-muted-foreground">
                    {relativeTime(item.relato.created_at, localeDaData)}
                  </span>
                </div>
                {item.relato.empresa && (
                  <span className="truncate text-xs font-medium">{item.relato.empresa}</span>
                )}
                <p className="truncate text-xs text-muted-foreground">
                  {item.relato.description.length > 55
                    ? `${item.relato.description.slice(0, 55)}…`
                    : item.relato.description}
                </p>
              </button>
            ) : (
              renderConversa(item.row, true)
            ),
          )}

        {soRelatos && (relatosBrutos?.length ?? 0) > 0 && (
          <p className="p-3 text-center text-2xs text-muted-foreground" data-testid="caixa-relatos-limite">
            {t("Mostrando os {n} relatos mais recentes.").replace("{n}", String(LIMITE_DE_RELATOS_NA_CAIXA))}{" "}
            <Link href="/admin/relatos" className="font-medium underline underline-offset-2">
              {t("Ver todos em Relatos.")}
            </Link>
          </p>
        )}

        {!ligado && rows.map((row) => renderConversa(row, false))}

        {hasNextPage && !soRelatos && (
          <div className="flex justify-center p-3">
            <button
              type="button"
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
              className="text-xs text-muted-foreground underline-offset-2 hover:underline disabled:opacity-50"
            >
              {isFetchingNextPage ? t("Carregando…") : t("Carregar mais")}
            </button>
          </div>
        )}
      </div>
  );

  if (ligado) {
    return (
      <div className="flex h-full w-full flex-col overflow-hidden" data-rd-plataforma="inbox-tela">
        {cabecalho}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside className="flex h-full w-[360px] shrink-0 flex-col border-r border-border">
            <div className="flex h-full flex-col">{corpo}</div>
          </aside>
          <div className="flex min-w-0 flex-1 overflow-hidden">{filhos}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* ── Filters ── */}
      <div className="flex flex-col gap-2 border-b border-border p-3">
        <div className="relative">
          <MagnifyingGlass
            size={14}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={rawSearch}
            onChange={(e) => setRawSearch(e.target.value)}
            placeholder={t("Buscar mensagem...")}
            className="h-8 pl-8 text-xs"
          />
        </div>
        <Select
          value={statusFilter}
          onValueChange={(v) =>
            setStatusFilter(v as "all" | "pending" | "open" | "resolved")
          }
        >
          <SelectTrigger className="h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value} className="text-xs">
                {t(opt.label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* ── List ── */}
      {corpo}
    </div>
  );
}
