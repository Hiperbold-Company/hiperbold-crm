/**
 * "Pagamento da assinatura atrasado": a faixa no topo do CRM enquanto o contrato está `atrasada` com
 * a cobrança em modo `bloquear`. Não bloqueia nada (decisão do dono do produto, 18/12/2026: só a
 * suspensa trava, com o `AssinaturaInativaModal`). O estado vem da MESMA leitura do modal
 * (`lerAssinaturaInativa`, no layout), sem consulta a mais, e a conta de suporte nunca o recebe.
 *
 * Quem administra (o papel `admin`, o único que a tela de assinar aceita) ganha o link para Meu
 * plano; os demais, o pedido para avisar o administrador. Visual das faixas irmãs
 * (`ExclusaoProgramadaBanner`), em tom de aviso, pelos tokens que valem no v1 e no v2.
 */
"use client";

import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";

export function PagamentoAtrasadoBanner({ atrasada, podePagar }: { atrasada: boolean; podePagar: boolean }) {
  const t = useT();
  if (!atrasada) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="pagamento-atrasado"
      className="sticky top-0 z-40 flex flex-wrap items-center justify-between gap-3 border-b border-warning/40 bg-surface bg-linear-to-b from-warning-bg to-warning-bg px-4 py-2 text-sm text-warning-fg"
    >
      <span>
        {t("Pagamento da assinatura atrasado. Regularize em Meu plano para não ter o acesso suspenso.")}
        {!podePagar && <> {t("Avise o administrador da empresa.")}</>}
      </span>
      {podePagar && (
        <Link
          href="/app/settings/plano"
          className="rounded-md border border-warning/30 bg-surface hover:bg-surface-elevated px-3 py-1 font-medium text-warning-fg"
        >
          {t("Ver meu plano")}
        </Link>
      )}
    </div>
  );
}
