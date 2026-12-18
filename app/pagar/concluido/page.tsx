import type { Metadata } from "next";
import { headers } from "next/headers";

import { Card } from "@/components/ui/card";
import { marcaDaSaida } from "@/lib/branding/saida";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoNavegador } from "@/lib/billing/link-de-pagamento/apresentacao";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Pagamento", referrer: "no-referrer", robots: { index: false, follow: false } };

/**
 * A volta do Checkout da Stripe aberto pelo link de pagamento (`urlsDeVoltaDaStripe`, origem `link`). Pública:
 * quem pagou pode não ter login no CRM. Não lê banco nem confirma nada: quem ativa a assinatura é o webhook,
 * nunca a volta. `?r=` só escolhe entre duas frases fixas.
 */
export default async function PagamentoConcluidoPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { r } = await searchParams;
  const desistiu = r === "cancelado";
  const idioma = idiomaDoNavegador((await headers()).get("accept-language"));
  const marca = await marcaDaSaida(null);
  const t = (texto: string) => traduzir(texto, idioma);
  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/40 p-6" lang={idioma}>
      <Card className="w-full max-w-lg space-y-4 p-8 text-sm leading-relaxed">
        <p className="text-xs uppercase tracking-wider text-muted-foreground">{marca.nome}</p>
        <h1 className="text-2xl font-semibold tracking-tight" data-testid="volta-do-link">
          {desistiu ? t("Pagamento não concluído") : t("Pagamento recebido")}
        </h1>
        <p>
          {desistiu
            ? t("Nada foi cobrado. Abra o link de pagamento de novo quando quiser.")
            : t("A assinatura é ativada assim que a Stripe confirmar o pagamento. Pode fechar esta página.")}
        </p>
      </Card>
    </main>
  );
}
