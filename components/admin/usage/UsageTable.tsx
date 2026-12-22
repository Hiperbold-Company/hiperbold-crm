"use client";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ChartBar } from "@/lib/ui/icons";
import type { UsageTenantRow } from "@/app/api/v1/admin/usage/route";
import type { UsageRange } from "@/hooks/useAdminUsage";
import { formatCentsUSD } from "@/lib/money";
import { formatarMb } from "@/lib/admin/armazenamento";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { iniciaisDe, PlataformaVazio } from "@/components/redesign/PlataformaTela";

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

// DÓLAR: o número é `llm_calls.cost_cents`, e `pricing.ts` cota o provedor em USD.
const fmtUSD = formatCentsUSD;

function fmtNum(n: number, tag: string): string {
  return n.toLocaleString(tag);
}

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------

function exportCSV(tenants: UsageTenantRow[], range: UsageRange): void {
  const headers = [
    "organization_id",
    "tenant",
    "slug",
    "agente",
    "mensagens",
    "conversas",
    "invocacoes_ai",
    "tokens",
    "custo_reais",
  ];

  const rows = tenants.map((t) => [
    t.organization_id,
    `"${t.tenant_name.replace(/"/g, '""')}"`,
    t.tenant_slug,
    t.agent_name ? `"${t.agent_name.replace(/"/g, '""')}"` : "",
    t.messages_count,
    t.conversations_count,
    t.ai_invocations_count,
    t.ai_tokens_total,
    (t.ai_cost_cents / 100).toFixed(2),
  ]);

  const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `usage-${range}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface UsageTableProps {
  tenants: UsageTenantRow[];
  range: UsageRange;
  /** Tudo o que o período trouxe: o CSV exporta isto, mesmo com a lista recortada pela busca. */
  todos?: UsageTenantRow[];
  /** Storage fora de qualquer empresa (MB); `undefined`/`null` = sem leitura. Só no novo visual. */
  semEmpresaMb?: number | null;
}

function Armazenamento({ row }: { row: UsageTenantRow }) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  if (row.armazenamento_mb == null) return <span className="text-muted-foreground">—</span>;
  return (
    <span data-testid="armazenamento">
      {formatarMb(row.armazenamento_mb, tagDoIdioma)}
      {row.armazenamento_limite_mb != null && row.armazenamento_pct != null ? (
        <span className="block text-xs font-normal text-muted-foreground">
          {fmtPct(row.armazenamento_pct, tagDoIdioma)} {t("do limite")} ({formatarMb(row.armazenamento_limite_mb, tagDoIdioma)})
        </span>
      ) : null}
    </span>
  );
}

function fmtPct(p: number, tag: string): string {
  return `${p.toLocaleString(tag, { maximumFractionDigits: 1 })}%`;
}

export function UsageTable({ tenants, range, todos, semEmpresaMb }: UsageTableProps) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const ligado = useRedesign();
  if (tenants.length === 0) {
    if (ligado) {
      return (
        <div data-rd-plataforma="tabela">
          <PlataformaVazio>
            {t("Nenhum tenant encontrado")} — {t("Não há dados de uso no período selecionado.")}
          </PlataformaVazio>
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-md border py-16 text-center text-muted-foreground">
        <ChartBar size={36} weight="duotone" className="opacity-40" aria-hidden />
        <p className="text-sm font-medium">{t("Nenhum tenant encontrado")}</p>
        <p className="max-w-xs text-xs opacity-70">
          {t("Não há dados de uso no período selecionado.")}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium text-muted-foreground">{t("Uso por tenant")}</h2>
        <Button
          variant="outline"
          size="sm"
          onClick={() => exportCSV(todos ?? tenants, range)}
          className="gap-1.5 text-xs"
        >
          {t("Exportar CSV")}
        </Button>
      </div>

      <div className={ligado ? undefined : "rounded-md border"} data-rd-plataforma={ligado ? "tabela" : undefined}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{ligado ? t("Empresa") : "Tenant"}</TableHead>
              <TableHead>{t("Agente")}</TableHead>
              <TableHead className="text-right">{t("Mensagens")}</TableHead>
              <TableHead className="text-right">{t("Conversas")}</TableHead>
              <TableHead className="text-right">{t("Invoc. AI")}</TableHead>
              <TableHead className="text-right">Tokens</TableHead>
              <TableHead className="text-right">{t("Custo AI")}</TableHead>
              {ligado ? <TableHead className="text-right">{t("Armazenamento")}</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {tenants.map((row) => (
              <TableRow key={row.organization_id}>
                <TableCell>
                  {ligado ? (
                    <span data-rd-plataforma="nome">
                      <span data-rd-plataforma="avatar" aria-hidden="true">
                        {iniciaisDe(row.tenant_name)}
                      </span>
                      <span className="flex flex-col gap-0.5">
                        <span className="text-sm font-medium">{row.tenant_name}</span>
                        <span className="text-xs font-normal text-muted-foreground">{row.tenant_slug}</span>
                      </span>
                    </span>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      <span className="text-sm font-medium">{row.tenant_name}</span>
                      <Badge variant="secondary" className="w-fit px-1.5 py-0 text-2xs">
                        {row.tenant_slug}
                      </Badge>
                    </div>
                  )}
                </TableCell>
                <TableCell className="text-sm">
                  {row.agent_name ?? (
                    <span className="text-muted-foreground">{t("Nenhum agente publicado")}</span>
                  )}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {fmtNum(row.messages_count, tagDoIdioma)}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {fmtNum(row.conversations_count, tagDoIdioma)}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {fmtNum(row.ai_invocations_count, tagDoIdioma)}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {fmtNum(row.ai_tokens_total, tagDoIdioma)}
                </TableCell>
                <TableCell className="text-right text-sm font-medium tabular-nums">
                  {fmtUSD(row.ai_cost_cents, tagDoIdioma)}
                </TableCell>
                {ligado ? (
                  <TableCell className="text-right text-sm tabular-nums">
                    <Armazenamento row={row} />
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
            {ligado && semEmpresaMb != null && semEmpresaMb > 0 ? (
              <TableRow data-testid="armazenamento-sem-empresa">
                <TableCell className="text-sm text-muted-foreground">{t("Sem empresa")}</TableCell>
                <TableCell colSpan={5} />
                <TableCell className="text-right text-sm tabular-nums text-muted-foreground">
                  {formatarMb(semEmpresaMb, tagDoIdioma)}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
