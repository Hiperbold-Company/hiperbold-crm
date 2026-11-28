"use client";
import { useState } from "react";
import { useAdminAuditLog, type AdminAuditFilters } from "@/hooks/useAdminAuditLog";
import { useAdminAuditResumo } from "@/hooks/useAdminAuditResumo";
import { useAdminTenants } from "@/hooks/useAdminTenants";
import { AuditFiltersAdmin } from "@/components/admin/audit/AuditFiltersAdmin";
import {
  AuditTable,
  AuditTableSkeleton,
} from "@/components/admin/audit/AuditTable";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { PlataformaBusca, PlataformaTela } from "@/components/redesign/PlataformaTela";

export function AuditClient() {
  const t = useT();
  const ligado = useRedesign();
  const [filters, setFilters] = useState<AdminAuditFilters>({});
  const [busca, setBusca] = useState("");
  const [familia, setFamilia] = useState("todos");

  // Load tenants for the multi-select (up to 200)
  const { data: tenantsData } = useAdminTenants({});
  const tenants = (tenantsData?.pages ?? []).flatMap((p) => p.data ?? []).map((t) => ({
    id: t.id,
    slug: t.slug,
    display_name: t.display_name,
  }));

  const { data, isLoading, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useAdminAuditLog(filters);

  const { data: resumo, isError: resumoFalhou } = useAdminAuditResumo();

  const rows = data?.pages.flatMap((p) => p.data ?? []) ?? [];
  const total = rows.length;

  // Padrão v49: busca e chips recortam o que já foi carregado; os filtros reais
  // (empresas, ações, ator, datas) seguem pedindo ao servidor.
  const prefixo = (acao: string) => acao.split(".")[0] ?? acao;
  const contagemPorFamilia = new Map<string, number>();
  for (const r of rows) contagemPorFamilia.set(prefixo(r.action), (contagemPorFamilia.get(prefixo(r.action)) ?? 0) + 1);
  const familias = [...contagemPorFamilia.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const visiveis = rows.filter((r) => {
    if (familia !== "todos" && prefixo(r.action) !== familia) return false;
    const q = busca.trim().toLowerCase();
    if (!q) return true;
    return [r.action, r.organizations?.slug, r.actor_user_id, r.actor_name, r.resource_type]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(q));
  });

  if (ligado) {
    return (
      <PlataformaTela
        titulo={t("Auditoria")}
        subtitulo={t("O registro de tudo o que aconteceu na plataforma, com quem fez e quando.")}
        kpis={[
          { rotulo: t("Eventos carregados"), valor: isLoading ? "…" : `${total}${hasNextPage ? "+" : ""}` },
          { rotulo: t("Ações na semana"), valor: resumo ? String(resumo.acoes_na_semana) : resumoFalhou ? "—" : "…" },
        ]}
        barra={
          <>
            <PlataformaBusca
              placeholder={t("Buscar por ação, empresa ou ator")}
              valor={busca}
              onChange={setBusca}
              chips={[
                { id: "todos", rotulo: t("Todos"), contagem: total },
                ...familias.map(([id, n]) => ({ id, rotulo: id, contagem: n })),
              ]}
              ativo={familia}
              onChip={setFamilia}
              contador={`${visiveis.length} ${t("de")} ${total} ${t("eventos")}`}
            />
            <AuditFiltersAdmin filters={filters} onChange={setFilters} tenants={tenants} />
          </>
        }
      >
        {isLoading ? (
          <AuditTableSkeleton />
        ) : (
          <AuditTable
            data={visiveis}
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            onLoadMore={() => void fetchNextPage()}
          />
        )}
      </PlataformaTela>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Audit Log")}</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {isLoading
            ? t("Carregando...")
            : `${total} ${total !== 1 ? t("eventos") : t("evento")}${hasNextPage ? "+" : ""}`}
        </p>
      </div>

      {/* Filters */}
      <AuditFiltersAdmin filters={filters} onChange={setFilters} tenants={tenants} />

      {/* Table */}
      {isLoading ? (
        <AuditTableSkeleton />
      ) : (
        <AuditTable
          data={rows}
          hasNextPage={hasNextPage}
          isFetchingNextPage={isFetchingNextPage}
          onLoadMore={() => void fetchNextPage()}
        />
      )}
    </div>
  );
}
