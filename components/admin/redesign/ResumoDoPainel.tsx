"use client";
/**
 * Fase 2a/2c do Painel da Plataforma no redesign: saudação, KPIs de incidentes
 * abertos e conversas de hoje, e o gráfico de empresas novas por semana.
 * Só dado agregado de `GET /api/v1/admin/dashboard/resumo` (super-admin).
 */
import { useSyncExternalStore } from "react";

import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useAdminDashboardResumo } from "@/hooks/useAdminDashboardResumo";
import { primeiroNome, saudacaoDaHora } from "@/lib/admin/saudacao";
import type { SemanaDeEmpresas } from "@/lib/admin/resumo-do-painel";
import { ChatsCircle, Warning } from "@/lib/ui/icons";

const semAssinatura = () => () => undefined;
const horaDoNavegador = (): number | null => new Date().getHours();
const horaNoServidor = (): number | null => null;

/** "Bom dia, Maria". A hora é lida depois da montagem, no relógio de quem olha. */
export function SaudacaoDoPainel({ nome }: { nome: string | null }) {
  const t = useT();
  // No servidor (e na hidratação) a hora é `null`; no navegador, a do relógio dele.
  const hora = useSyncExternalStore(semAssinatura, horaDoNavegador, horaNoServidor);
  const primeiro = primeiroNome(nome);
  // Antes da montagem fica a saudação neutra, igual no servidor e no cliente.
  const saudacao = hora === null ? t("Olá") : t(saudacaoDaHora(hora));
  return <>{primeiro ? `${saudacao}, ${primeiro}` : saudacao}</>;
}

function Kpi({
  rotulo,
  valor,
  apoio,
  Icone,
  alerta,
}: {
  rotulo: string;
  valor: number | undefined;
  apoio: string;
  Icone: typeof Warning;
  alerta?: boolean;
}) {
  return (
    <Card>
      <CardContent className="pt-6">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{rotulo}</p>
            <p className={`text-3xl font-bold tabular-nums ${alerta ? "text-warning-fg" : "text-foreground"}`}>
              {valor === undefined ? "—" : valor}
            </p>
            <p className="text-xs text-muted-foreground">{apoio}</p>
          </div>
          <Icone aria-hidden className={`mt-0.5 h-5 w-5 shrink-0 ${alerta ? "text-warning" : "text-muted-foreground"}`} />
        </div>
      </CardContent>
    </Card>
  );
}

function GraficoDeSemanas({ semanas }: { semanas: SemanaDeEmpresas[] }) {
  const t = useT();
  const tag = useTagDeIdioma();
  const maior = Math.max(1, ...semanas.map((s) => s.total));
  const total = semanas.reduce((n, s) => n + s.total, 0);
  const curto = (inicio: string) =>
    new Date(`${inicio}T12:00:00Z`).toLocaleDateString(tag, { day: "2-digit", month: "2-digit", timeZone: "UTC" });
  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div>
          <h2 className="text-sm font-semibold">{t("Empresas novas por semana")}</h2>
          <p className="text-xs text-muted-foreground">
            {t("Últimas 12 semanas")} · {total}
          </p>
        </div>
        <ul
          aria-label={t("Empresas novas por semana")}
          data-rd-plataforma="grafico-semanas"
          className="flex h-36 items-end gap-1.5"
        >
          {semanas.map((s) => (
            <li
              key={s.inicio}
              className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
              title={`${curto(s.inicio)}: ${s.total}`}
            >
              <span className="text-[10px] tabular-nums text-muted-foreground">{s.total}</span>
              <span
                aria-hidden
                className="w-full rounded-t bg-primary"
                style={{ height: `${Math.max(s.total > 0 ? 6 : 2, Math.round((s.total / maior) * 100))}%`, opacity: s.total > 0 ? 1 : 0.25 }}
              />
              <span className="text-[10px] tabular-nums text-muted-foreground">{curto(s.inicio)}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

/** KPIs + gráfico. Os cartões antigos (`KPICards`) seguem acima, como estavam. */
export function ResumoDoPainel() {
  const t = useT();
  const { data, isLoading } = useAdminDashboardResumo();
  return (
    <div className="space-y-4" data-rd-plataforma="resumo-do-painel">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Kpi
          rotulo={t("Incidentes abertos")}
          valor={data?.incidentes_abertos}
          apoio={t("aguardando resolução")}
          Icone={Warning}
          alerta={(data?.incidentes_abertos ?? 0) > 0}
        />
        <Kpi
          rotulo={t("Conversas hoje")}
          valor={data?.conversas_hoje}
          apoio={t("com atividade hoje, em todas as empresas")}
          Icone={ChatsCircle}
        />
      </div>
      {isLoading || !data || !Array.isArray(data.empresas_por_semana) ? (
        <Skeleton className="h-52 w-full" />
      ) : (
        <GraficoDeSemanas semanas={data.empresas_por_semana} />
      )}
    </div>
  );
}
