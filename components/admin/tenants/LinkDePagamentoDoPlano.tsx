"use client";

import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { CopiarLinkDePagamento } from "@/components/admin/cobranca/CopiarLinkDePagamento";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { emailDeCobranca as esquemaDoEmail } from "@/lib/billing/link-de-pagamento/email";
import {
  gerarLinkDePagamentoDaEmpresa,
  revogarLinkDePagamentoDaEmpresa,
  salvarEmailDeCobrancaDoLink,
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
  /** A empresa não tem admin com e-mail: sem e-mail de cobrança no link, o "Pagar" não segue. */
  semAdmin?: boolean;
  /** O e-mail de cobrança do link vivo (1319). */
  emailDeCobranca?: string | null;
  /** Administradores com acesso e convidados, sem os donos da plataforma. */
  sugestoesDeEmail?: string[];
}

function dataCurta(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * O link fixo de pagamento da empresa (migration 1266), na aba Plano do admin da plataforma. O código só
 * aparece uma vez, na volta do "Gerar" (com o botão de copiar); depois a tela diz só "link ativo desde
 * DD/MM", com "Gerar novo" (o anterior deixa de valer) e "Revogar". O e-mail de cobrança (1319) é obrigatório
 * para gerar e troca no link vivo sem gerar outro.
 */
export function LinkDePagamentoDoPlano({
  organizationId,
  ativoDesde,
  leituraFalhou,
  provedor,
  podeEscrever,
  semAdmin = false,
  emailDeCobranca = null,
  sugestoesDeEmail = [],
}: LinkDePagamentoDoPlanoProps) {
  const t = useT();
  const [pendente, iniciar] = useTransition();
  const [linkNovo, setLinkNovo] = useState<string | null>(null);
  const [desde, setDesde] = useState<string | null>(ativoDesde);
  const [emailSalvo, setEmailSalvo] = useState<string | null>(emailDeCobranca);
  // Com link vivo, o e-mail dele. Sem link, só preenche quando não há dúvida: com várias sugestões a pessoa escolhe.
  const [email, setEmail] = useState(emailDeCobranca ?? (!ativoDesde && sugestoesDeEmail.length === 1 ? sugestoesDeEmail[0]! : ""));
  const [emailInvalido, setEmailInvalido] = useState(false);
  const [stripeFalhou, setStripeFalhou] = useState(false);
  const campoDoEmail = useRef<HTMLInputElement>(null);

  function mudarEmail(valor: string) {
    setEmail(valor);
    setEmailInvalido(false);
  }

  function emailConferido(): string | null {
    const lido = esquemaDoEmail.safeParse(email);
    if (lido.success) return lido.data;
    setEmailInvalido(true);
    campoDoEmail.current?.focus();
    return null;
  }

  function gerar() {
    const conferido = emailConferido();
    if (!conferido) return;
    iniciar(async () => {
      const r = await gerarLinkDePagamentoDaEmpresa({ organizationId, email: conferido });
      if (!r.ok) {
        toast.error(t(r.error));
        return;
      }
      setLinkNovo(r.link);
      setDesde(r.criadoEm);
      setEmail(conferido);
      setEmailSalvo(conferido);
      setStripeFalhou(false);
    });
  }

  function salvarEmail() {
    const conferido = emailConferido();
    if (!conferido) return;
    iniciar(async () => {
      const r = await salvarEmailDeCobrancaDoLink({ organizationId, email: conferido });
      if (!r.ok) {
        toast.error(t(r.error));
        return;
      }
      setEmail(r.email);
      setEmailSalvo(r.email);
      setStripeFalhou(r.stripeFalhou);
      if (r.stripeFalhou) return;
      toast.success(t("E-mail de cobrança salvo. O link continua o mesmo."));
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
      setEmailSalvo(null);
      setStripeFalhou(false);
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
        {semAdmin && !emailSalvo && !leituraFalhou && provedor !== "asaas" && (
          <p role="alert" className="text-warning-fg" data-testid="link-sem-admin">
            {t("Esta empresa ainda não tem um administrador com acesso. Informe o e-mail de cobrança para o cliente conseguir pagar pelo link sem aceitar o convite.")}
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
            {!podeEscrever && emailSalvo && (
              <p className="break-words" data-testid="email-de-cobranca-salvo">
                {t("E-mail de cobrança")}: <span className="font-medium">{emailSalvo}</span>
              </p>
            )}
            {podeEscrever && (
              <div className="space-y-1.5">
                <Label htmlFor="email-de-cobranca-do-link">{t("E-mail de cobrança")}</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    ref={campoDoEmail}
                    id="email-de-cobranca-do-link"
                    type="email"
                    autoComplete="off"
                    className="max-w-md"
                    required
                    maxLength={254}
                    value={email}
                    disabled={pendente}
                    onChange={(e) => mudarEmail(e.currentTarget.value)}
                    aria-invalid={emailInvalido}
                    aria-describedby={emailInvalido ? "email-de-cobranca-erro email-de-cobranca-ajuda" : "email-de-cobranca-ajuda"}
                  />
                  {desde && (
                    <Button
                      size="sm"
                      variant="outline"
                      // Clicável mesmo sem mudança: salvar de novo repete a Stripe que falhou antes, inclusive após recarregar.
                      disabled={pendente}
                      onClick={salvarEmail}
                      data-testid="salvar-email-de-cobranca"
                    >
                      {t("Salvar e-mail")}
                    </Button>
                  )}
                </div>
                {stripeFalhou && (
                  <p role="alert" className="text-xs text-warning-fg" data-testid="email-sem-stripe">
                    {t('O e-mail foi salvo no link, mas a Stripe não foi atualizada. Clique em "Salvar e-mail" de novo.')}
                  </p>
                )}
                {emailInvalido && (
                  <p id="email-de-cobranca-erro" role="alert" className="text-xs text-destructive">
                    {t("Informe um e-mail válido.")}
                  </p>
                )}
                {sugestoesDeEmail.length > 0 && (
                  <div role="group" aria-label={t("Sugestões de e-mail")} className="flex flex-wrap items-center gap-1" data-testid="sugestoes-de-email">
                    <span className="text-xs text-text-muted">{t("Usar:")}</span>
                    {sugestoesDeEmail.map((s) => (
                      <Button
                        key={s}
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="max-w-full font-normal"
                        disabled={pendente}
                        onClick={() => mudarEmail(s)}
                      >
                        <span className="truncate">{s}</span>
                      </Button>
                    ))}
                  </div>
                )}
                <p id="email-de-cobranca-ajuda" className="text-xs text-text-muted">
                  {t("É o e-mail do cadastro do cliente na Stripe. O cliente não precisa ter aceitado o convite.")}
                </p>
              </div>
            )}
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
