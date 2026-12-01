"use client";

import { ErroComRetry } from "@/components/empty/ErroComRetry";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useImportacoesDeContatos } from "@/hooks/contacts/useImportacoesDeContatos";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { UploadSimple } from "@/lib/ui/icons";

const ROTULO_DO_STATUS: Record<string, string> = {
  pending: "Na fila",
  processing: "Importando",
  completed: "Concluída",
  failed: "Falhou",
};

function dataCurta(iso: string, tag: string): string {
  return new Date(iso).toLocaleString(tag, { dateStyle: "short", timeStyle: "short" });
}

/**
 * Aba "Importações" de Contatos (novo visual): o histórico das planilhas de
 * contatos importadas — arquivo, linhas, criadas, com falha ou conflito,
 * situação, data e quem importou. Quem decide se a aba existe é a tela de
 * Contatos (permissão `contatos.importar`); a rota recusa quem não tem.
 */
export function AbaImportacoesDeContatos() {
  const t = useT();
  const tag = useTagDeIdioma();
  const q = useImportacoesDeContatos({ enabled: true });

  if (q.isLoading) {
    return (
      <div className="space-y-2" data-testid="importacoes-carregando">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }
  if (q.isError || !q.data) {
    return (
      <Card>
        <ErroComRetry
          titulo={t("Não foi possível carregar as importações")}
          onRetry={() => q.refetch()}
          tentando={q.isFetching}
        />
      </Card>
    );
  }
  if (q.data.length === 0) {
    return (
      <Card className="flex flex-col items-center gap-2 p-10 text-center" data-testid="importacoes-vazio">
        <UploadSimple size={28} className="text-muted-foreground" aria-hidden />
        <p className="font-medium">{t("Nenhuma importação ainda")}</p>
        <p className="max-w-md text-sm text-muted-foreground">
          {t("Quando você importar uma planilha de contatos, ela aparece aqui com o resultado de cada arquivo.")}
        </p>
      </Card>
    );
  }

  return (
    <Card className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-muted-foreground">
            <th className="px-3 py-2 font-medium">{t("Arquivo")}</th>
            <th className="px-3 py-2 text-right font-medium">{t("Linhas")}</th>
            <th className="px-3 py-2 text-right font-medium">{t("Criadas")}</th>
            <th className="px-3 py-2 text-right font-medium">{t("Com falha")}</th>
            <th className="px-3 py-2 text-right font-medium">{t("Já existiam")}</th>
            <th className="px-3 py-2 font-medium">{t("Situação")}</th>
            <th className="px-3 py-2 font-medium">{t("Data")}</th>
            <th className="px-3 py-2 font-medium">{t("Importado por")}</th>
          </tr>
        </thead>
        <tbody>
          {q.data.map((l) => (
            <tr key={l.id} className="border-b border-border last:border-0" data-testid="importacao-linha">
              <td className="max-w-[16rem] truncate px-3 py-2 font-medium" title={l.filename}>
                {l.filename}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{l.total_rows}</td>
              <td className="px-3 py-2 text-right tabular-nums">{l.successful_rows}</td>
              <td className="px-3 py-2 text-right tabular-nums">{l.failed_rows}</td>
              <td className="px-3 py-2 text-right tabular-nums">{l.conflict_rows}</td>
              <td className="px-3 py-2">{t(ROTULO_DO_STATUS[l.status] ?? l.status)}</td>
              <td className="whitespace-nowrap px-3 py-2">{dataCurta(l.created_at, tag)}</td>
              <td className="px-3 py-2">{l.created_by_name ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
