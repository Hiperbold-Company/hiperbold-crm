"use client";

/**
 * Assinar pela Stripe (empresa dos EUA, D-253). Tela funcional com os
 * componentes atuais; o visual v2 é do design. O provedor, a disponibilidade e
 * o preço em USD chegam decididos pelo servidor (`_dados-stripe.ts`).
 *
 * A volta do Checkout (`?checkout=sucesso|cancelado`) só escolhe o aviso:
 * quem confirma a assinatura é o webhook. Na volta com sucesso, a tela
 * consulta o estado por pouco tempo e recarrega quando ele confirma.
 */
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { termosDoPais } from "@/lib/legal/termos-do-pais";
import { randomId } from "@/lib/random-id";
import { useMarcaDosAjustes } from "@/lib/redesign/ajustes";
import { useMarcaDasConfiguracoes } from "@/lib/redesign/configuracoes";
import { CircleNotch, Lock } from "@/lib/ui/icons";

import { AceiteDosTermos } from "./_comuns";
import type { DadosDaAssinaturaPelaStripe, PlanoDaStripeNaTela } from "./_dados-stripe";

type Ciclo = "monthly" | "semiannual" | "yearly";
const CICLOS: Ciclo[] = ["monthly", "semiannual", "yearly"];
const CONSULTAS = 20;
const INTERVALO_MS = 3000;

const ROTULO_DO_CICLO: Record<Ciclo, string> = { monthly: "Mensal", semiannual: "Semestral", yearly: "Anual" };
const POR_CICLO: Record<Ciclo, string> = { monthly: "/mês", semiannual: "/semestre", yearly: "/ano" };

function dolares(centavos: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(centavos / 100);
}

function mensagemDoErro(err: unknown, padrao: string): string {
  return err instanceof ApiError && err.message && err.message !== err.code ? err.message : padrao;
}

export function AssinarPelaStripeClient(
  // O plano do link de cadastro (`/signup?plano=`), já conferido contra os que estão à venda: só destaca o cartão.
  // `pais`: o da empresa, lido no servidor; decide qual texto dos Termos a tela mostra e envia (`termosDoPais`).
  p: DadosDaAssinaturaPelaStripe & { planoInicial?: string | null; pais?: string | null },
) {
  const t = useT();
  const router = useRouter();
  const busca = useSearchParams();
  // A mesma tela serve Configurações › Assinar e o passo de pagamento do onboarding: a limpeza da
  // query fica na página em que a pessoa está, sem destino fixo.
  const caminho = usePathname();
  const volta = busca.get("checkout");
  const [aceito, setAceito] = useState(false);
  const [indo, setIndo] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState(volta === "sucesso");
  const [confirmada, setConfirmada] = useState(false);
  const [cancelado, setCancelado] = useState(volta === "cancelado");
  const montado = useRef(true);

  useEffect(() => {
    montado.current = true;
    if (volta) router.replace(caminho);
    return () => {
      montado.current = false;
    };
    // Lida uma vez: a query sai da URL para o aviso não voltar no recarregar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!confirmando) return;
    let n = 0;
    const id = setInterval(async () => {
      n += 1;
      try {
        const r = await apiClient.get<{ data: { ativa_pela_stripe: boolean } }>("/api/v1/billing/stripe/estado");
        if (r.data.ativa_pela_stripe && montado.current) {
          clearInterval(id);
          setConfirmando(false);
          setConfirmada(true);
          router.refresh();
          return;
        }
      } catch {
        /* a próxima consulta tenta de novo */
      }
      if (n >= CONSULTAS) {
        clearInterval(id);
        if (montado.current) setConfirmando(false);
      }
    }, INTERVALO_MS);
    return () => clearInterval(id);
  }, [confirmando, router]);

  async function assinar(plano: PlanoDaStripeNaTela, ciclo: Ciclo) {
    setIndo(`${plano.code}:${ciclo}`);
    setErro(null);
    try {
      const r = await apiClient.post<{ data: { url: string } }>("/api/v1/billing/stripe/checkout", {
        plan_code: plano.code,
        ciclo,
        termos_versao: termosDoPais(p.pais).versao,
        chave: randomId(),
      });
      window.location.assign(r.data.url);
    } catch (err) {
      setErro(mensagemDoErro(err, t("Não conseguimos iniciar o pagamento. Tente de novo em instantes.")));
      setIndo(null);
    }
  }

  const rd = useMarcaDasConfiguracoes();
  const ra = useMarcaDosAjustes();

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-6">
      <header data-rd-configuracoes={rd("cabecalho")} className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("Assinar")}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">{t("Escolha um plano e pague com segurança pela Stripe.")}</p>
      </header>

      {(confirmando || confirmada) && (
        <div role="status" className="flex items-center gap-2 rounded-md border border-success/30 bg-success-bg p-4 text-sm">
          {confirmando && <CircleNotch className="size-4 animate-spin" aria-hidden />}
          {confirmada
            ? t("Assinatura ativa. Obrigado!")
            : t("Pagamento recebido. Sua assinatura está sendo ativada.")}
        </div>
      )}
      {cancelado && (
        <div role="status" className="flex items-start justify-between gap-2 rounded-md border border-border p-4 text-sm">
          <span>{t("Pagamento cancelado. Nada foi cobrado.")}</span>
          <button type="button" className="text-muted-foreground" aria-label={t("Fechar")} onClick={() => setCancelado(false)}>
            ×
          </button>
        </div>
      )}
      {erro && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
          {erro}
        </div>
      )}

      {!p.stripeDisponivel ? (
        <div role="status" className="rounded-md border border-warning/30 bg-warning-bg p-4 text-sm text-warning-fg">
          {t("O pagamento on-line ainda não está disponível. Fale com o suporte para assinar.")}
        </div>
      ) : p.leituraFalhou ? (
        <p className="text-sm text-destructive">{t("Não foi possível ler os planos agora.")}</p>
      ) : p.assinaturaAtivaPelaStripe ? (
        <p className="text-sm text-muted-foreground">
          {t("Sua empresa já tem uma assinatura ativa. Use Gerenciar pagamento em Meu plano para trocar o cartão ou cancelar.")}
        </p>
      ) : (
        <>
          <AceiteDosTermos id="aceite-stripe" aceito={aceito} onChange={setAceito} pais={p.pais} />
          <div className="grid gap-4 lg:grid-cols-3">
            {p.planos.map((plano) => (
              <Card
                key={plano.code}
                data-rd-ajustes={ra("cartao-do-plano")}
                data-plano-escolhido={plano.code === p.planoInicial ? "sim" : undefined}
                className={plano.code === p.planoInicial ? "outline-2 outline-primary" : undefined}
              >
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    {plano.name}
                    {plano.code === p.planoInicial && plano.code !== p.planoAtualCode && (
                      <span className="text-xs font-normal text-primary">{t("Plano escolhido")}</span>
                    )}
                    {plano.code === p.planoAtualCode && (
                      <span className="text-xs font-normal text-muted-foreground">{t("Plano atual")}</span>
                    )}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {!plano.temPrecoUsd ? (
                    <p className="text-sm text-muted-foreground">{t("Este plano ainda não está disponível em dólar.")}</p>
                  ) : (
                    CICLOS.filter((c) => plano.usd[c] !== null).map((ciclo) => (
                      <div key={ciclo} className="space-y-2">
                        <p>
                          <span className="text-xl font-semibold">{dolares(plano.usd[ciclo]!)}</span>{" "}
                          <span className="text-sm text-muted-foreground">
                            {t(POR_CICLO[ciclo])} · {t(ROTULO_DO_CICLO[ciclo])}
                          </span>
                        </p>
                        <Button
                          className="h-auto min-h-9 w-full py-2 whitespace-normal"
                          disabled={!aceito || indo !== null}
                          onClick={() => void assinar(plano, ciclo)}
                        >
                          {indo === `${plano.code}:${ciclo}` ? (
                            <CircleNotch className="size-4 animate-spin" aria-hidden />
                          ) : (
                            <Lock className="size-4" aria-hidden />
                          )}
                          {indo === `${plano.code}:${ciclo}` ? t("Indo para a Stripe…") : t("Continuar para o pagamento")}
                        </Button>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
          <p className="text-sm font-medium" data-testid="bandeiras-aceitas">
            {t("Aceitamos só cartões Visa e Mastercard, de crédito ou débito.")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("Você termina o pagamento na página segura da Stripe e volta para cá.")}
          </p>
        </>
      )}
    </div>
  );
}
