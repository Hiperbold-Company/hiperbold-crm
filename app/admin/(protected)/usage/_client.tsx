"use client";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminUsage, type UsageRange } from "@/hooks/useAdminUsage";
import { UsageCharts } from "@/components/admin/usage/UsageCharts";
import { UsageTable } from "@/components/admin/usage/UsageTable";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { PlataformaBusca, PlataformaTela } from "@/components/redesign/PlataformaTela";
import { formatCentsUSD } from "@/lib/money";

const RANGE_OPTIONS: { value: UsageRange; label: string }[] = [
  { value: "7d", label: "Últimos 7 dias" },
  { value: "30d", label: "Últimos 30 dias" },
  { value: "90d", label: "Últimos 90 dias" },
];

export function UsageClient() {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const ligado = useRedesign();
  const [range, setRange] = useState<UsageRange>("30d");
  const [busca, setBusca] = useState("");
  const [chip, setChip] = useState("todos");

  const { data, isLoading, isError } = useAdminUsage(range);

  const usageData = data;

  if (ligado) {
    const empresas = usageData?.tenants ?? [];
    const comAgente = empresas.filter((e) => e.agent_name).length;
    const q = busca.trim().toLowerCase();
    const visiveis = empresas.filter(
      (e) =>
        (chip === "todos" || (chip === "com" ? !!e.agent_name : !e.agent_name)) &&
        (!q || e.tenant_name.toLowerCase().includes(q) || e.tenant_slug.toLowerCase().includes(q)),
    );
    const soma = (f: (e: (typeof empresas)[number]) => number) => empresas.reduce((a, e) => a + f(e), 0);
    return (
      <PlataformaTela
        titulo={t("Uso")}
        subtitulo={t("Consumo de mensagens, conversas e AI por tenant")}
        kpis={
          usageData
            ? [
                { rotulo: t("Mensagens"), valor: soma((e) => e.messages_count).toLocaleString(tagDoIdioma) },
                { rotulo: t("Conversas"), valor: soma((e) => e.conversations_count).toLocaleString(tagDoIdioma) },
                { rotulo: t("Custo AI"), valor: formatCentsUSD(soma((e) => e.ai_cost_cents), tagDoIdioma) },
              ]
            : []
        }
        acoes={
          <Select value={range} onValueChange={(v) => setRange(v as UsageRange)}>
            <SelectTrigger className="w-[180px]">
              <SelectValue placeholder={t("Período")} />
            </SelectTrigger>
            <SelectContent>
              {RANGE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {t(opt.label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
        barra={
          <PlataformaBusca
            placeholder={t("Buscar por empresa")}
            valor={busca}
            onChange={setBusca}
            chips={[
              { id: "todos", rotulo: t("Todos"), contagem: empresas.length },
              { id: "com", rotulo: t("Com agente publicado"), contagem: comAgente },
              { id: "sem", rotulo: t("Nenhum agente publicado"), contagem: empresas.length - comAgente },
            ]}
            ativo={chip}
            onChip={setChip}
            contador={`${visiveis.length} ${t("de")} ${empresas.length} ${t("empresa(s)")}`}
          />
        }
      >
        {isLoading ? (
          <div className="grid gap-4 md:grid-cols-2">
            <Skeleton className="h-56 rounded-lg" />
            <Skeleton className="h-56 rounded-lg" />
            <Skeleton className="h-56 rounded-lg md:col-span-2" />
          </div>
        ) : isError || !usageData ? (
          <div className="flex items-center justify-center rounded-lg border py-12 text-sm text-muted-foreground">
            {t("Erro ao carregar dados de uso. Tente recarregar.")}
          </div>
        ) : (
          <>
            <UsageTable
              tenants={visiveis}
              todos={usageData.tenants}
              range={range}
              semEmpresaMb={usageData.armazenamento_sem_empresa_mb}
            />
            <UsageCharts series={usageData.series} />
          </>
        )}
      </PlataformaTela>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Uso & Custo")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("Consumo de mensagens, conversas e AI por tenant")}
          </p>
        </div>

        {/* Range selector */}
        <Select value={range} onValueChange={(v) => setRange(v as UsageRange)}>
          <SelectTrigger className="w-[180px]">
            <SelectValue placeholder={t("Período")} />
          </SelectTrigger>
          <SelectContent>
            {RANGE_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {t(opt.label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Charts */}
      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-56 rounded-lg" />
          <Skeleton className="h-56 rounded-lg" />
          <Skeleton className="h-56 rounded-lg md:col-span-2" />
        </div>
      ) : isError || !usageData ? (
        <div className="flex items-center justify-center rounded-lg border py-12 text-sm text-muted-foreground">
          {t("Erro ao carregar dados de uso. Tente recarregar.")}
        </div>
      ) : (
        <>
          <UsageCharts series={usageData.series} />
          <UsageTable tenants={usageData.tenants} range={range} />
        </>
      )}
    </div>
  );
}
