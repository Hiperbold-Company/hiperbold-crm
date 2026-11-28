"use client";
/**
 * `/admin/marca` no redesign: de onde vem cada peça da marca (Item / Valor /
 * Origem). As linhas vêm prontas de `resumoDaMarca` (a decisão é do resolvedor).
 */
import { useT } from "@/hooks/i18n/useT";
import type { LinhaDoResumoDaMarca, OrigemDaPeca } from "@/lib/branding/resumo-da-marca";

const ROTULO_DA_ORIGEM: Record<OrigemDaPeca, string> = {
  banco: "Banco (platform_branding)",
  env: "Arquivo .env (APP_*)",
  padrao: "Padrão do produto",
};

export function ResumoDaMarca({ linhas }: { linhas: LinhaDoResumoDaMarca[] }) {
  const t = useT();
  return (
    <section className="space-y-3" aria-labelledby="bloco-resumo-da-marca" data-rd-plataforma="resumo-da-marca">
      <h2 id="bloco-resumo-da-marca" className="text-lg font-semibold">
        {t("De onde vem cada peça da marca")}
      </h2>
      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
              <th scope="col" className="px-4 py-2 font-medium">{t("Item")}</th>
              <th scope="col" className="px-4 py-2 font-medium">{t("Valor")}</th>
              <th scope="col" className="px-4 py-2 font-medium">{t("Origem")}</th>
            </tr>
          </thead>
          <tbody>
            {linhas.map((l) => (
              <tr key={l.item} className="border-b last:border-0">
                <th scope="row" className="px-4 py-2 text-left font-medium">{t(l.item)}</th>
                <td className="px-4 py-2">{l.valor ? (l.valorTraduzivel ? t(l.valor) : l.valor) : t("Desenho do produto")}</td>
                <td className="px-4 py-2 text-muted-foreground">{t(ROTULO_DA_ORIGEM[l.origem])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
