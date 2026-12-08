"use client";
/**
 * E-mails enviados pelo sistema (migration 1033): cartões de enviados e falhas em 7 e 30 dias e a
 * lista paginada por cursor. Só leitura; o destinatário já chega mascarado e o corpo nunca é guardado.
 */
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { SeloDeEstado } from "@/components/admin/redesign/PartesDaLista";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDaPlataforma } from "@/lib/redesign/plataforma";

interface LinhaDeEmail {
  id: string;
  kind: string;
  to_masked: string;
  status: "enviado" | "falhou";
  error_code: string | null;
  provider: string | null;
  created_at: string;
  empresa: string | null;
}

interface Kpis {
  enviados_7d: number | null;
  falhas_7d: number | null;
  enviados_30d: number | null;
  falhas_30d: number | null;
}

interface Resposta {
  data?: LinhaDeEmail[];
  meta?: { has_more?: boolean; cursor?: string | null; kpis?: Kpis };
}

function Kpi({ rotulo, valor }: { rotulo: string; valor: number | null }) {
  return (
    <Card className="p-4">
      <div className="text-xs text-muted-foreground">{rotulo}</div>
      <div className="mt-1 text-2xl font-semibold">{valor === null ? "—" : valor.toLocaleString()}</div>
    </Card>
  );
}

export function LogDeEmails() {
  const t = useT();
  const rd = useMarcaDaPlataforma();
  const [linhas, setLinhas] = useState<LinhaDeEmail[]>([]);
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [temMais, setTemMais] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [falhou, setFalhou] = useState(false);

  const carregar = useCallback(async (proximo: string | null) => {
    setCarregando(true);
    try {
      const url = proximo
        ? `/api/v1/admin/email-log?cursor=${encodeURIComponent(proximo)}`
        : "/api/v1/admin/email-log";
      const r = await fetch(url, { credentials: "same-origin" });
      if (!r.ok) throw new Error(String(r.status));
      const corpo = (await r.json()) as Resposta;
      setLinhas((atuais) => (proximo ? [...atuais, ...(corpo.data ?? [])] : (corpo.data ?? [])));
      if (corpo.meta?.kpis) setKpis(corpo.meta.kpis);
      setCursor(corpo.meta?.cursor ?? null);
      setTemMais(Boolean(corpo.meta?.has_more));
      setFalhou(false);
    } catch {
      setFalhou(true);
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    void carregar(null);
  }, [carregar]);

  return (
    <section
      data-rd-plataforma={rd("registro")}
      className="mx-auto mt-8 w-full max-w-5xl space-y-4 px-6 pb-10"
      aria-label={t("E-mails enviados pelo sistema")}>
      <h2 className="text-lg font-semibold">{t("E-mails enviados pelo sistema")}</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi rotulo={t("Enviados (7 dias)")} valor={kpis?.enviados_7d ?? null} />
        <Kpi rotulo={t("Falhas (7 dias)")} valor={kpis?.falhas_7d ?? null} />
        <Kpi rotulo={t("Enviados (30 dias)")} valor={kpis?.enviados_30d ?? null} />
        <Kpi rotulo={t("Falhas (30 dias)")} valor={kpis?.falhas_30d ?? null} />
      </div>
      <Card data-rd-plataforma={rd("tabela")} className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="p-3 font-medium">{t("Data")}</th>
              <th className="p-3 font-medium">{t("Tipo")}</th>
              <th className="p-3 font-medium">{t("Destinatário")}</th>
              <th className="p-3 font-medium">{t("Empresa")}</th>
              <th className="p-3 font-medium">{t("Status")}</th>
              <th className="p-3 font-medium">{t("Erro")}</th>
            </tr>
          </thead>
          <tbody>
            {linhas.map((l) => (
              <tr key={l.id} className="border-b border-border last:border-0">
                <td className="whitespace-nowrap p-3">{new Date(l.created_at).toLocaleString()}</td>
                <td className="p-3">{l.kind}</td>
                <td className="p-3">{l.to_masked}</td>
                <td className="p-3">{l.empresa ?? t("Instalação")}</td>
                <td className="p-3">
                  {rd("selo") ? (
                    <SeloDeEstado tom={l.status === "enviado" ? "sucesso" : "erro"}>
                      {l.status === "enviado" ? t("Enviado") : t("Falhou")}
                    </SeloDeEstado>
                  ) : l.status === "enviado" ? (
                    t("Enviado")
                  ) : (
                    t("Falhou")
                  )}
                </td>
                <td className="p-3">{l.error_code ?? ""}</td>
              </tr>
            ))}
            {linhas.length === 0 && !carregando ? (
              <tr>
                <td colSpan={6} className="p-6 text-center text-muted-foreground">
                  {falhou ? t("Não foi possível carregar os e-mails.") : t("Nenhum e-mail registrado ainda.")}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Card>
      {temMais ? (
        <Button type="button" variant="outline" disabled={carregando} onClick={() => void carregar(cursor)}>
          {t("Mais antigos")}
        </Button>
      ) : null}
    </section>
  );
}
