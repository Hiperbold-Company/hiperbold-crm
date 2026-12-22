"use client";

/**
 * O aviso de risco ANTES do QR Code, no lugar onde o QR vai aparecer. Só existe quando a
 * instalação o exige (/admin/sistema) e só para conexão nova: reconectar não passa por aqui.
 * O registro é da rota que cria a conexão; sem ele, ela não cria nada.
 */
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import {
  TEXTO_PADRAO_DO_ACEITE,
  type AceiteRegistrado,
  type ConfiguracaoDoAceite,
} from "@/lib/instalacao/aceite-do-risco-no-qr";
import { useMarcaDosDialogos } from "@/lib/redesign/dialogos";
import { Warning } from "@/lib/ui/icons";

/**
 * `null` = não exige, ou não deu para saber. Nos dois casos a tela segue como sempre; se a
 * instalação exigir mesmo assim, a rota recusa e quem usa chama `reler`.
 *
 * `aoAbrir: false` = só lê quando a rota pedir, para a tela em que quase nenhuma conexão passa pelo QR.
 */
export function useAceiteDoRisco({ aoAbrir = true }: { aoAbrir?: boolean } = {}): { exigido: ConfiguracaoDoAceite | null; reler: () => Promise<void> } {
  const [exigido, setExigido] = useState<ConfiguracaoDoAceite | null>(null);
  const reler = useCallback(async () => {
    try {
      const r = await apiClient.get<{ data: ConfiguracaoDoAceite }>("/api/v1/channels/aceite-do-risco");
      setExigido(r.data.exigir === true ? r.data : null);
    } catch {
      setExigido(null);
    }
  }, []);
  useEffect(() => {
    if (!aoAbrir) return;
    void (async () => {
      await reler();
    })();
  }, [aoAbrir, reler]);
  return { exigido, reler };
}

export function AceiteDoRisco({
  texto,
  ocupado,
  desabilitado = false,
  falhou,
  aoContinuar,
  aoPreferirOficial,
}: {
  texto: string;
  ocupado: boolean;
  desabilitado?: boolean;
  /** O registro não gravou: a frase fica sob o botão e o QR não aparece. */
  falhou: boolean;
  aoContinuar: () => void;
  /** Leva à API oficial; ausente onde a tela não a oferece. */
  aoPreferirOficial?: () => void;
}) {
  const t = useT();
  const rd = useMarcaDosDialogos();
  const [marcou, setMarcou] = useState(false);
  return (
    <div
      data-testid="aceite-do-risco"
      data-rd-dialogos={rd("aviso")}
      className="flex flex-col gap-3 rounded-lg border border-warning bg-warning-bg p-4 text-sm text-warning-fg"
    >
      <div className="flex items-start gap-2">
        <Warning size={20} className="shrink-0" aria-hidden />
        <div className="space-y-1">
          <p className="font-medium">{t("Antes de conectar por QR Code")}</p>
          {/* O texto padrão tem tradução; o escrito pela instalação sai como foi escrito. */}
          <p className="whitespace-pre-line wrap-anywhere">{texto === TEXTO_PADRAO_DO_ACEITE ? t(TEXTO_PADRAO_DO_ACEITE) : texto}</p>
        </div>
      </div>
      <label data-rd-dialogos={rd("aceite")} className="flex cursor-pointer items-center gap-2 max-md:min-h-11">
        <Checkbox checked={marcou} disabled={ocupado} onChange={(e) => setMarcou(e.target.checked)} />
        <span>{t("Li e aceito")}</span>
      </label>
      <div data-rd-dialogos={rd("acoes")} className="flex flex-wrap items-center gap-2 max-md:flex-col max-md:items-stretch">
        <Button
          type="button"
          onClick={aoContinuar}
          disabled={!marcou || ocupado || desabilitado}
          className="max-md:min-h-11"
        >
          {ocupado ? t("Registrando…") : t("Continuar")}
        </Button>
        {aoPreferirOficial ? (
          <Button type="button" variant="ghost" onClick={aoPreferirOficial} disabled={ocupado} className="max-md:min-h-11">
            {t("Prefiro a API oficial")}
          </Button>
        ) : null}
      </div>
      {falhou ? (
        <p role="alert" className="text-xs text-destructive">
          {t("Não foi possível registrar o aceite. Tente de novo.")}
        </p>
      ) : null}
    </div>
  );
}

/** O registro visível, embaixo do QR. */
export function RiscoAceitoPor({ aceite }: { aceite: AceiteRegistrado }) {
  const t = useT();
  const rd = useMarcaDosDialogos();
  const tag = useTagDeIdioma();
  return (
    <p data-testid="risco-aceito-por" data-rd-dialogos={rd("nota")} className="text-xs text-muted-foreground">
      {t("Risco aceito por {nome} em {data}.")
        .replace("{data}", new Date(aceite.em).toLocaleString(tag, { dateStyle: "short", timeStyle: "short" }))
        .replace("{nome}", () => aceite.nome)}
    </p>
  );
}
