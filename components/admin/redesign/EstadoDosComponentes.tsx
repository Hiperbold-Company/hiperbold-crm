"use client";
/**
 * `/admin/sistema` no redesign: o estado de cada componente da instalação.
 * Só estado (ok, degradado, fora) e latência, de `GET /api/v1/admin/sistema/estado`
 * (super-admin), que reusa o `/api/v1/health`.
 */
import { SeloDeEstado, type TomDoSelo } from "@/components/admin/redesign/PartesDaLista";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/hooks/i18n/useT";
import { useAdminSistemaEstado } from "@/hooks/useAdminSistemaEstado";
import type { EstadoDoComponente, IdDoComponente } from "@/lib/admin/estado-do-sistema";

const ROTULO: Record<IdDoComponente, string> = {
  app: "Aplicativo",
  banco: "Banco de dados",
  redis: "Redis",
  canal_qr: "WhatsApp por QR code",
  worker: "Worker",
};

const TOM: Record<EstadoDoComponente, TomDoSelo> = { ok: "sucesso", degradado: "alerta", fora: "erro" };
const TEXTO: Record<EstadoDoComponente, string> = { ok: "Operando", degradado: "Degradado", fora: "Fora do ar" };

export function EstadoDosComponentes() {
  const t = useT();
  const { data, isLoading, isError } = useAdminSistemaEstado();
  return (
    <section className="space-y-3" aria-labelledby="bloco-estado" data-rd-plataforma="estado-dos-componentes">
      <h2 id="bloco-estado" className="text-lg font-semibold">
        {t("Estado dos componentes")}
      </h2>
      {isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : isError || !data ? (
        <p className="text-sm text-muted-foreground">{t("Não foi possível ler o estado dos componentes.")}</p>
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {data.componentes.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <span className="font-medium">{t(ROTULO[c.id])}</span>
              <span className="flex items-center gap-3">
                {c.latencia_ms !== null ? (
                  <span className="tabular-nums text-xs text-muted-foreground">{c.latencia_ms} ms</span>
                ) : null}
                <SeloDeEstado tom={TOM[c.estado]}>{t(TEXTO[c.estado])}</SeloDeEstado>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
