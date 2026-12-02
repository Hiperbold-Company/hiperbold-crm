"use client";

/**
 * UM campo para o período personalizado: "01/11/2026 - 19/11/2026" com o ícone
 * de calendário. Clicar abre o calendário: o primeiro clique marca o início e o
 * segundo o fim (se vier antes do início, os dois trocam de lugar), e o período
 * se aplica. Substitui os dois campos de data ("De" e "Até") do Desempenho.
 *
 * Trazido do oficial (`components/relatorios/SeletorDePeriodo.tsx`), sem a regra
 * de janela de lá: as datas são os dias LOCAIS de quem olha (`AAAA-MM-DD`, `ate`
 * inclusivo), como `lib/metrics/desempenho.ts` sempre leu, e os atalhos
 * continuam no seletor de período ao lado. O calendário calcula em UTC sobre as
 * strings para o fuso do navegador nunca mudar o dia.
 *
 * Teclado: setas andam um dia (esquerda/direita) ou uma semana (cima/baixo),
 * trocando de mês quando preciso; Enter ou espaço marcam o dia; Esc fecha.
 */
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { CalendarBlank, CaretLeft, CaretRight } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

export interface PeriodoEmDias {
  /** `AAAA-MM-DD`, primeiro dia. */
  de: string;
  /** `AAAA-MM-DD`, último dia (inclusivo). */
  ate: string;
}

/** Soma `dias` (pode ser negativo) a um dia `AAAA-MM-DD`. */
export function somarDias(dia: string, dias: number): string {
  const base = Date.parse(`${dia}T00:00:00Z`);
  return new Date(base + dias * 86_400_000).toISOString().slice(0, 10);
}

function somarMeses(mes: string, n: number): string {
  const [ano, m] = mes.split("-").map(Number);
  return new Date(Date.UTC(ano!, m! - 1 + n, 1)).toISOString().slice(0, 7);
}

/** Os dias da grade do mês (`AAAA-MM`), com `null` nas casas antes do dia 1 (semana começa no domingo). */
export function diasDoMes(mes: string): Array<string | null> {
  const [ano, m] = mes.split("-").map(Number);
  const primeiro = new Date(Date.UTC(ano!, m! - 1, 1));
  const total = new Date(Date.UTC(ano!, m!, 0)).getUTCDate();
  const casas: Array<string | null> = Array.from({ length: primeiro.getUTCDay() }, () => null);
  for (let d = 1; d <= total; d++) casas.push(`${mes}-${String(d).padStart(2, "0")}`);
  return casas;
}

/** O par do segundo clique: em ordem, qualquer que seja a ordem dos cliques. */
export function periodoDosCliques(inicio: string, fim: string): PeriodoEmDias {
  return fim < inicio ? { de: fim, ate: inicio } : { de: inicio, ate: fim };
}

const PASSO_DA_TECLA: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -7,
  ArrowDown: 7,
};

export function CampoDePeriodo({
  periodo,
  aoMudar,
}: {
  periodo: PeriodoEmDias;
  aoMudar: (p: PeriodoEmDias) => void;
}) {
  const t = useT();
  const idioma = useTagDeIdioma();
  // Redesign (v49): marcas só com a chave ligada; o visual de antes não muda.
  const redesign = useRedesign();
  const [aberto, setAberto] = useState(false);
  const [mes, setMes] = useState(periodo.ate.slice(0, 7));
  // O início escolhido no calendário, esperando o segundo clique.
  const [inicio, setInicio] = useState<string | null>(null);
  // O dia com foco do teclado (tabindex móvel).
  const [foco, setFoco] = useState(periodo.ate);
  const grade = useRef<HTMLDivElement>(null);
  // A seta pediu foco no dia novo: ele só existe depois do render (pode ser outro mês).
  const focarDepois = useRef(false);
  useEffect(() => {
    if (!focarDepois.current) return;
    focarDepois.current = false;
    grade.current?.querySelector<HTMLButtonElement>(`[data-dia="${foco}"]`)?.focus();
  }, [foco, mes]);

  const formatoCurto = useMemo(
    () => new Intl.DateTimeFormat(idioma, { dateStyle: "short", timeZone: "UTC" }),
    [idioma],
  );
  const nomeDoMes = useMemo(
    () => new Intl.DateTimeFormat(idioma, { month: "long", year: "numeric", timeZone: "UTC" }),
    [idioma],
  );
  const nomeDoDia = useMemo(
    () => new Intl.DateTimeFormat(idioma, { dateStyle: "full", timeZone: "UTC" }),
    [idioma],
  );
  const diasDaSemana = useMemo(() => {
    const f = new Intl.DateTimeFormat(idioma, { weekday: "narrow", timeZone: "UTC" });
    // 2026-11-01 é um domingo: sete dias a partir dele.
    return Array.from({ length: 7 }, (_, i) => f.format(new Date(Date.UTC(2026, 10, 1 + i))));
  }, [idioma]);

  const curta = (dia: string) => formatoCurto.format(new Date(`${dia}T00:00:00Z`));

  function abrir(novo: boolean) {
    setAberto(novo);
    if (novo) {
      setMes(periodo.ate.slice(0, 7));
      setFoco(periodo.ate);
      setInicio(null);
    }
  }

  function clicarNoDia(dia: string) {
    setFoco(dia);
    if (inicio === null) {
      setInicio(dia);
      return;
    }
    aoMudar(periodoDosCliques(inicio, dia));
    setInicio(null);
    setAberto(false);
  }

  function andar(e: KeyboardEvent<HTMLButtonElement>, dia: string) {
    const passo = PASSO_DA_TECLA[e.key];
    if (passo === undefined) return;
    e.preventDefault();
    const proximo = somarDias(dia, passo);
    focarDepois.current = true;
    setFoco(proximo);
    setMes(proximo.slice(0, 7));
  }

  const marcado = (dia: string) =>
    inicio !== null ? dia === inicio : dia >= periodo.de && dia <= periodo.ate;
  // Redesign: a faixa se lê — pontas (início/fim) e os dias do meio.
  const faixa = (dia: string): "inicio" | "meio" | "fim" | undefined => {
    if (!redesign || !marcado(dia)) return undefined;
    if (inicio !== null || dia === periodo.de) return "inicio";
    return dia === periodo.ate ? "fim" : "meio";
  };
  const focoNoMes = foco.slice(0, 7) === mes ? foco : `${mes}-01`;

  return (
    <Popover open={aberto} onOpenChange={abrir}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="campo-do-periodo"
          aria-label={t("Escolher o período")}
          data-rd-periodo={redesign ? "campo" : undefined}
          className="flex h-9 w-full min-w-56 items-center justify-between gap-3 rounded-md border bg-background px-3 text-sm tabular-nums hover:bg-muted sm:w-auto"
        >
          <span>
            {curta(periodo.de)} - {curta(periodo.ate)}
          </span>
          <CalendarBlank className="size-4 text-muted-foreground" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto p-3"
        data-rd-periodo={redesign ? "calendario" : undefined}
      >
        <div className="flex flex-col gap-2" data-testid="calendario-do-periodo">
          <div className="flex items-center justify-between">
            <button
              type="button"
              aria-label={t("Mês anterior")}
              onClick={() => setMes((m) => somarMeses(m, -1))}
              className="rounded-md p-1 hover:bg-muted"
            >
              <CaretLeft className="size-4" aria-hidden />
            </button>
            <span className="inline-block text-sm font-medium first-letter:uppercase" aria-live="polite">
              {nomeDoMes.format(new Date(`${mes}-01T00:00:00Z`))}
            </span>
            <button
              type="button"
              aria-label={t("Próximo mês")}
              onClick={() => setMes((m) => somarMeses(m, 1))}
              className="rounded-md p-1 hover:bg-muted"
            >
              <CaretRight className="size-4" aria-hidden />
            </button>
          </div>
          <div ref={grade} className="grid grid-cols-7 gap-0.5 text-center text-xs">
            {diasDaSemana.map((d, i) => (
              <span key={i} className="py-1 text-muted-foreground" aria-hidden>
                {d}
              </span>
            ))}
            {diasDoMes(mes).map((dia, i) =>
              dia === null ? (
                <span key={`v${i}`} />
              ) : (
                <button
                  key={dia}
                  type="button"
                  data-dia={dia}
                  aria-label={nomeDoDia.format(new Date(`${dia}T00:00:00Z`))}
                  aria-pressed={marcado(dia)}
                  data-faixa={faixa(dia)}
                  tabIndex={dia === focoNoMes ? 0 : -1}
                  onClick={() => clicarNoDia(dia)}
                  onKeyDown={(e) => andar(e, dia)}
                  className={cn(
                    "size-8 rounded-md tabular-nums transition-colors",
                    marcado(dia) ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                  )}
                >
                  {Number(dia.slice(8))}
                </button>
              ),
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {inicio === null ? t("Clique no dia inicial e depois no final.") : t("Agora clique no dia final.")}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}
