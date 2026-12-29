import type { Metadata } from "next";
import { headers } from "next/headers";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ROTULO_DO_CICLO, idiomaDaEmpresa, idiomaDoNavegador, valorFormatado } from "@/lib/billing/link-de-pagamento/apresentacao";
import { dependenciasDoLink } from "@/lib/billing/link-de-pagamento/dependencias";
import { estadoDoLink, type EstadoDoLink } from "@/lib/billing/link-de-pagamento/link";
import { marcaDaSaida } from "@/lib/branding/saida";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { traduzir } from "@/lib/i18n/dicionario";
import { termosDoPais } from "@/lib/legal/termos-do-pais";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

// O código do link está na URL: nada desta página vai no Referer (nem ao Checkout da Stripe) e nada fica em
// índice de busca.
export const metadata: Metadata = { title: "Pagamento", referrer: "no-referrer", robots: { index: false, follow: false } };

/**
 * `/pagar/<código>`: o link fixo de pagamento da empresa (migration 1266), público no proxy
 * (`lib/auth/public-paths.ts`). Quem abre não precisa de login: vê empresa, plano e valor, aceita os Termos e
 * o "Pagar" cria o Checkout da Stripe na hora (`app/pagar/[token]/checkout/route.ts`). Código malformado,
 * desconhecido ou revogado mostra a mesma tela; o limite por IP vem antes de qualquer leitura.
 */
export default async function PagarPeloLinkPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await params;
  const consulta = await searchParams;
  const erro = typeof consulta.erro === "string" ? consulta.erro : null;
  const hdrs = await headers();
  // Sem IP confiável: `null`, e `estadoDoLink` usa o balde `sem-ip` de teto alto.
  const ip = ipDoCliente(hdrs);

  let estado: EstadoDoLink | null;
  try {
    estado = await estadoDoLink(dependenciasDoLink(createAdminClient()), { codigo: token, ip });
  } catch (e) {
    logger.error("pagar_link_leitura_falhou", { erro: (e instanceof Error ? e.message : "desconhecido").slice(0, 120) });
    estado = null;
  }

  const comEmpresa = estado && "empresa" in estado ? estado : null;
  const idioma = comEmpresa ? idiomaDaEmpresa(comEmpresa.pais) : idiomaDoNavegador(hdrs.get("accept-language"));
  const t = (texto: string) => traduzir(texto, idioma);
  const marca = await marcaDaSaida(null);

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/40 p-6" lang={idioma}>
      <Card className="w-full max-w-lg space-y-4 p-8 text-sm leading-relaxed" data-testid="pagar-pelo-link">
        <p className="text-xs uppercase tracking-wider text-muted-foreground">{marca.nome}</p>
        {estado === null && (
          <>
            <h1 className="text-2xl font-semibold tracking-tight">{t("Não conseguimos abrir o pagamento")}</h1>
            <p>{t("Tente de novo em instantes.")}</p>
          </>
        )}
        {estado?.tipo === "limitado" && (
          <>
            <h1 className="text-2xl font-semibold tracking-tight">{t("Muitas tentativas")}</h1>
            <p>{t("Aguarde um minuto e abra o link de novo.")}</p>
          </>
        )}
        {estado?.tipo === "invalido" && (
          <>
            <h1 className="text-2xl font-semibold tracking-tight" data-testid="link-invalido">
              {t("Este link de pagamento não é válido")}
            </h1>
            <p>{t("Peça um link novo a quem enviou este.")}</p>
          </>
        )}
        {comEmpresa && <p className="text-base font-medium" data-testid="empresa-do-link">{comEmpresa.empresa}</p>}
        {estado?.tipo === "em_dia" && (
          <>
            <h1 className="text-2xl font-semibold tracking-tight" data-testid="assinatura-em-dia">
              {t("Assinatura em dia")}
            </h1>
            <p>{t("Não há nada a pagar agora.")}</p>
          </>
        )}
        {estado?.tipo === "indisponivel" && (
          <>
            <h1 className="text-2xl font-semibold tracking-tight" data-testid="pagamento-indisponivel">
              {t("Pagamento indisponível por este link")}
            </h1>
            <p>
              {estado.motivo === "provedor_diferente"
                ? t("A assinatura desta empresa é feita em Meu plano, pelo administrador.")
                : t("Fale com o suporte para assinar.")}
            </p>
          </>
        )}
        {estado?.tipo === "pagavel" && (
          <form method="post" action={`/pagar/${token}/checkout`} className="space-y-4">
            <h1 className="text-2xl font-semibold tracking-tight">{t("Assinatura")}</h1>
            <p data-testid="plano-do-link">
              {estado.plano.nome} · <span className="font-semibold tabular-nums">{valorFormatado(estado.precoCents, idioma)}</span>{" "}
              {t(ROTULO_DO_CICLO[estado.ciclo])}
            </p>
            {erro === "termos" && <p className="text-destructive">{t("Aceite os Termos de Uso para continuar.")}</p>}
            {erro === "falhou" && (
              <p className="text-destructive">{t("Não conseguimos iniciar o pagamento. Tente de novo em instantes.")}</p>
            )}
            {erro === "sem_admin" && (
              <p className="text-destructive">{t("O pagamento ainda não está liberado para esta empresa. Avise quem enviou este link.")}</p>
            )}
            {erro === "limitado" && <p className="text-destructive">{t("Muitas tentativas seguidas. Aguarde um minuto e tente de novo.")}</p>}
            <label className="flex items-start gap-2">
              <input type="checkbox" name="termos" value={termosDoPais(estado.pais).versao} required className="mt-1" />
              <span>
                {t("Li e aceito os")}{" "}
                <a className="underline underline-offset-2" href={termosDoPais(estado.pais).linkDosTermos} target="_blank" rel="noreferrer noopener">
                  {t("Termos de Uso")}
                </a>
              </span>
            </label>
            <p className="font-medium" data-testid="bandeiras-aceitas">
              {t("Aceitamos só cartões Visa e Mastercard, de crédito ou débito.")}
            </p>
            <Button type="submit" className="w-full" data-testid="pagar">
              {t("Pagar")}
            </Button>
            <p className="text-xs text-muted-foreground">{t("O pagamento é feito na página segura da Stripe.")}</p>
          </form>
        )}
      </Card>
    </main>
  );
}
