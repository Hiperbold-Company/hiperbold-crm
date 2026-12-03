"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { formatDistanceStrict, formatDistanceToNowStrict } from "date-fns";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCases, type CaseListItem } from "@/hooks/ai/useCases";
import { STATUS_BADGE_VARIANT, STATUS_LABEL, tipoDeCasoLabel } from "@/lib/ai/case-copy";
import { CaretLeft, Robot } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDaIa } from "@/lib/redesign/ia";
import { useRedesign } from "@/lib/redesign/contexto";
import { ListaPadrao } from "@/components/redesign/ListaPadrao";
import { CaseDetail } from "./CaseDetail";

export function CaseList({ heading }: { heading?: ReactNode } = {}) {
  const t = useT();
  const rd = useMarcaDaIa();
  const ligado = useRedesign();
  const localeDaData = useLocaleDeData();
  const [tab, setTab] = useState<"open" | "resolved">("open");
  // Deep link: o aviso "um atendimento espera decisão" na Central manda para cá
  // com o id do caso. Sem isto ele abriria a LISTA, e quem clicou teria que
  // caçar de qual caso o aviso falava — um aviso que não leva ao seu assunto é
  // meio aviso. Só o valor INICIAL: clicar na lista continua mandando, e a URL
  // não vira estado a sincronizar.
  // `?.` porque o hook devolve null fora de um contexto de navegação (o que
  // acontece em teste e em render estático). Sem a guarda, a tela inteira
  // quebra com "Cannot read properties of null".
  const idDaUrl = useSearchParams()?.get("caso") ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(idDaUrl);
  const { data, isLoading } = useCases(tab);
  const listRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const selectedTrigger = useRef<HTMLButtonElement | null>(null);
  const hasOpenedDetail = useRef(false);

  useEffect(() => {
    if (selectedId !== null) {
      hasOpenedDetail.current = true;
      if (window.matchMedia?.("(max-width: 767px)").matches) backRef.current?.focus({ preventScroll: true });
      return;
    }
    if (!hasOpenedDetail.current) return;
    hasOpenedDetail.current = false;
    const target = selectedTrigger.current?.isConnected ? selectedTrigger.current
      : listRef.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
    target?.focus({ preventScroll: true });
  }, [selectedId]);

  if (ligado) {
    const casos = data?.cases ?? [];
    const statusPresentes = Array.from(new Set(casos.map((c) => c.status)));
    const iniciais = (nome: string | null) =>
      (nome ?? "?")
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0]?.toUpperCase() ?? "")
        .join("") || "?";
    return (
      <ListaPadrao<CaseListItem>
        pontaAPonta
        rotulo={t("Casos")}
        descricao={t(
          "Quando a IA trava em algo que só um humano resolve, ela abre um caso aqui — e continua conversando com o cliente enquanto espera sua resposta.",
        )}
        resumoNoCabecalho
        resumo={
          data
            ? [
                { rotulo: t("Casos abertos"), valor: String(data.open_count) },
                ...(typeof data.cases_this_month === "number"
                  ? [{ rotulo: t("Casos no mês"), valor: String(data.cases_this_month) }]
                  : []),
                ...(typeof data.cases_with_deal_this_month === "number" &&
                typeof data.cases_won_this_month === "number"
                  ? [
                      {
                        rotulo: t("% que viraram venda"),
                        valor:
                          data.cases_with_deal_this_month > 0
                            ? `${Math.round((data.cases_won_this_month / data.cases_with_deal_this_month) * 100)}%`
                            : "—",
                        apoio: t("Vale para os casos do mês com negócio ligado."),
                      },
                    ]
                  : []),
              ]
            : []
        }
        busca={{ placeholder: t("Buscar por contato ou assunto") }}
        pilulas={[
          { id: "todos", rotulo: t("Todos"), contagem: casos.length },
          ...statusPresentes.map((st) => ({
            id: st,
            rotulo: t(STATUS_LABEL[st]),
            contagem: casos.filter((c) => c.status === st).length,
          })),
        ]}
        contador={(n, total) =>
          t("{n} de {total} casos").replace("{n}", String(n)).replace("{total}", String(total))
        }
        filtrosExtras={
          <div role="tablist" aria-label={t("Situação")} className="flex gap-2">
            {(["open", "resolved"] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={tab === v}
                onClick={() => setTab(v)}
                className={`min-h-[30px] rounded-md border px-3 text-sm ${
                  tab === v
                    ? "border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent)]"
                    : "border-[var(--color-border)] text-[var(--color-text-muted)]"
                }`}
              >
                {v === "open" ? `${t("Abertos")}${data ? ` (${data.open_count})` : ""}` : t("Concluídos")}
              </button>
            ))}
          </div>
        }
        colunas={[
          {
            id: "contato",
            titulo: t("Contato"),
            celula: (c) => (
              <span className="flex min-w-0 items-center gap-2.5" data-testid="case-item">
                <span
                  aria-hidden
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-xs font-semibold text-[var(--color-accent)]"
                >
                  {iniciais(c.contact_name)}
                </span>
                <span className="truncate font-semibold">{c.contact_name ?? t("Contato sem nome")}</span>
              </span>
            ),
          },
          {
            id: "assunto",
            titulo: t("Assunto"),
            celula: (c) => (
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate">{c.title}</span>
                <span className="text-xs text-[var(--color-text-muted)]">{t(tipoDeCasoLabel(c.kind))}</span>
              </span>
            ),
          },
          {
            id: "status",
            titulo: t("Status"),
            celula: (c) => <Badge variant={STATUS_BADGE_VARIANT[c.status]}>{t(STATUS_LABEL[c.status])}</Badge>,
          },
          {
            id: "desfecho",
            titulo: t("Desfecho"),
            celula: (c) => (
              <span className="truncate" data-testid="case-desfecho">
                {t(c.desfecho ?? "Em andamento")}
              </span>
            ),
          },
          {
            id: "duracao",
            titulo: t("Duração"),
            celula: (c) => {
              const texto = c.duracao
                ? formatDistanceStrict(0, c.duracao.segundos * 1000, { locale: localeDaData })
                : null;
              return (
                <span className="whitespace-nowrap text-[var(--color-text-muted)]" data-testid="case-duracao">
                  {texto === null ? "—" : c.duracao?.aberto ? t("aberto há {x}").replace("{x}", texto) : texto}
                </span>
              );
            },
          },
          {
            id: "quando",
            titulo: t("Quando"),
            celula: (c) => (
              <span className="whitespace-nowrap text-[var(--color-text-muted)]">
                {formatDistanceToNowStrict(new Date(c.opened_at), { addSuffix: true, locale: localeDaData })}
              </span>
            ),
          },
        ]}
        linhas={casos}
        chave={(c) => c.id}
        filtrar={(c, { busca, pilula }) =>
          (pilula === "todos" || c.status === pilula) &&
          `${c.contact_name ?? ""} ${c.title}`.toLowerCase().includes(busca.trim().toLowerCase())
        }
        abertaInicial={idDaUrl}
        tituloDoPainel={(c) => c.title}
        painel={(c) => (
          <div data-testid="case-detail" role="region" aria-label={t("Detalhes do caso")} className="flex min-h-0 flex-col">
            <CaseDetail caseId={c.id} />
          </div>
        )}
        vazio={
          isLoading ? (
            <Skeleton className="mx-auto h-10 w-full" />
          ) : tab === "open" ? (
            t("Nenhum caso aberto")
          ) : (
            t("Nenhum caso concluído")
          )
        }
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 md:gap-6">
      {heading ? <div className={cn("shrink-0", selectedId !== null && "hidden md:block")}>{heading}</div> : null}
      <div className="flex min-h-0 flex-1 gap-4 md:gap-6">
        <div ref={listRef} data-testid="case-list" className={cn("min-h-0 w-full flex-col gap-4 md:max-w-xs md:shrink-0", selectedId === null ? "flex" : "hidden md:flex")}>

          <Tabs value={tab} onValueChange={(v) => setTab(v as "open" | "resolved")}>
            <TabsList data-rd-ia={rd("pilulas")}>
              <TabsTrigger value="open">{t("Abertos")}{data ? ` (${data.open_count})` : ""}</TabsTrigger>
              <TabsTrigger value="resolved">{t("Concluídos")}</TabsTrigger>
            </TabsList>
          </Tabs>

          {isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : !data || data.cases.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center">
              <Robot size={28} className="text-muted-foreground" aria-hidden />
              <p className="text-sm font-medium">
                {tab === "open" ? t("Nenhum caso aberto") : t("Nenhum caso concluído")}
              </p>
              <p className="text-xs text-muted-foreground">
                {tab === "open"
                  ? t("Quando a IA precisar de você, aparece aqui.")
                  : t("Casos concluídos, cancelados ou repassados ficam aqui.")}
              </p>
            </div>
          ) : (
            <ul className="min-h-0 overflow-y-auto divide-y divide-border rounded-lg border border-border">
              {data.cases.map((c) => (
                <CaseRow
                  key={c.id}
                  item={c}
                  selected={c.id === selectedId}
                  onSelect={(trigger) => { selectedTrigger.current = trigger; setSelectedId(c.id); }}
                />
              ))}
            </ul>
          )}
        </div>

        <div data-testid="case-detail" role="region" aria-label={t("Detalhes do caso")} className={cn("min-h-0 min-w-0 flex-1 flex-col gap-3", selectedId === null ? "hidden md:flex" : "flex")}>
          {selectedId !== null ? (
            <Button ref={backRef} variant="ghost" className="h-11 shrink-0 self-start md:hidden" onClick={() => setSelectedId(null)}>
              <CaretLeft size={18} aria-hidden />
              {t("Voltar aos casos")}
            </Button>
          ) : null}
          <CaseDetail caseId={selectedId} />
        </div>
      </div>
    </div>
  );
}

function CaseRow({
  item,
  selected,
  onSelect,
}: {
  item: CaseListItem;
  selected: boolean;
  onSelect: (trigger: HTMLButtonElement) => void;
}) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const when = formatDistanceToNowStrict(new Date(item.opened_at), { addSuffix: true, locale: localeDaData });
  return (
    <li>
      <button
        type="button"
        onClick={(event) => onSelect(event.currentTarget)}
        aria-current={selected ? "true" : undefined}
        data-testid="case-item"
        className={cn(
          "flex w-full flex-col items-start gap-1 px-4 py-3 text-left transition-colors hover:bg-accent-soft",
          selected && "bg-accent-soft",
        )}
      >
        <div className="flex w-full items-center justify-between gap-2">
          <p className="truncate text-sm font-medium">{item.title}</p>
          <Badge variant={STATUS_BADGE_VARIANT[item.status]} className="shrink-0">
            {t(STATUS_LABEL[item.status])}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {/* O assunto vem ANTES do nome: quem tria a fila decide por ele, e o
              nome só importa depois de escolher o caso. */}
          {t(tipoDeCasoLabel(item.kind))} · {item.contact_name ?? t("Contato sem nome")} · {when}
        </p>
      </button>
    </li>
  );
}
