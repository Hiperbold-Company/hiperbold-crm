"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { CopiarLinkDePagamento } from "@/components/admin/cobranca/CopiarLinkDePagamento";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import {
  gerarLinkDePagamentoDaEmpresa,
  revogarLinkDePagamentoDaEmpresa,
} from "@/app/actions/admin/linkDePagamento";

export interface LinkDePagamentoDoPlanoProps {
  organizationId: string;
  /** O link vivo (só a data: o código não é recuperável). `null` = nenhum. */
  ativoDesde: string | null;
  /** Leitura do link vivo falhou: a tela não oferece gerar nem revogar por cima do que não leu. */
  leituraFalhou: boolean;
  /** Quem cobra a empresa (o mesmo provedor do "Assinar"). Só a Stripe tem página de pagamento por link. */
  provedor: "stripe" | "asaas" | null;
  podeEscrever: boolean;
  /** A empresa não tem admin com e-mail: o "Pagar" do link não segue. Só o booleano, nunca o e-mail. */
  semAdmin?: boolean;
}

function dataCurta(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * O link fixo de pagamento da empresa (migration 1266), na aba Plano do admin da plataforma. O código só
 * aparece uma vez, na volta do "Gerar" (com o botão de copiar); depois a tela diz só "link ativo desde
 * DD/MM", com "Gerar novo" (o anterior deixa de valer) e "Revogar".
 */
export function LinkDePagamentoDoPlano({ organizationId, ativoDesde, leituraFalhou, provedor, podeEscrever, semAdmin = false }: LinkDePagamentoDoPlanoProps) {
  const t = useT();
  const [pendente, iniciar] = useTransition();
  const [linkNovo, setLinkNovo] = useState<string | null>(null);
  const [desde, setDesde] = useState<string | null>(ativoDesde);

  function gerar() {
    iniciar(async () => {
      const r = await gerarLinkDePagamentoDaEmpresa({ organizationId });
      if (!r.ok) {
        toast.error(t(r.error));
        return;
      }
      setLinkNovo(r.link);
      setDesde(r.criadoEm);
    });
  }

  function revogar() {
    iniciar(async () => {
      const r = await revogarLinkDePagamentoDaEmpresa({ organizationId });
      if (!r.ok) {
        toast.error(t(r.error));
        return;
      }
      setLinkNovo(null);
      setDesde(null);
      toast.success(t("Link revogado. Quem tiver o endereço antigo não consegue mais pagar por ele."));
    });
  }

  return (
    <Card data-testid="link-de-pagamento-do-plano">
      <CardHeader>
        <CardTitle>{t("Link de pagamento")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-text-muted">
          {t("Endereço fixo do CRM para a empresa pagar sem login: quem abre vai ao pagamento do plano desta empresa.")}
        </p>
        {semAdmin && provedor !== "asaas" && (
          <p role="alert" className="text-warning-fg" data-testid="link-sem-admin">
            {t("Esta empresa ainda não tem um administrador com acesso. O pagamento pelo link só funciona depois que alguém da empresa aceitar o convite de administrador.")}
          </p>
        )}
        {provedor === "asaas" ? (
          <p data-testid="link-so-stripe">{t("Por enquanto o link de pagamento é só para empresas cobradas pela Stripe.")}</p>
        ) : leituraFalhou ? (
          <p className="text-destructive">{t("Não foi possível ler o link de pagamento desta empresa.")}</p>
        ) : (
          <>
            {linkNovo && (
              <div className="space-y-1.5" data-testid="link-gerado">
                <Label htmlFor="link-de-pagamento-gerado">{t("Link de pagamento")}</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    id="link-de-pagamento-gerado"
                    className="max-w-md"
                    readOnly
                    value={linkNovo}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <CopiarLinkDePagamento link={linkNovo} />
                </div>
                <p className="text-xs text-text-muted">{t("Copie agora: o link aparece só uma vez. Depois, só gerando outro.")}</p>
              </div>
            )}
            {!linkNovo && desde && (
              <p data-testid="link-ativo-desde">{t("Link ativo desde {data}.").replace("{data}", dataCurta(desde))}</p>
            )}
            {!desde && <p data-testid="sem-link">{t("Nenhum link ativo.")}</p>}
            {podeEscrever && (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={pendente} onClick={gerar} data-testid="gerar-link-de-pagamento">
                  {desde ? t("Gerar novo") : t("Gerar link de pagamento")}
                </Button>
                {desde && (
                  <Button size="sm" variant="outline" disabled={pendente} onClick={revogar} data-testid="revogar-link-de-pagamento">
                    {t("Revogar")}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
