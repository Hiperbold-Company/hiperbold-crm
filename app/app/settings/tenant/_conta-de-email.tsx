"use client";

/**
 * Configurações › Organização › "Conta de e-mail da empresa (Resend)".
 *
 * Fica aqui, e não em Configurações › Marca, porque a tela de Marca só existe
 * com o módulo `marca_por_organizacao` ligado (desligado por padrão), e a conta
 * de e-mail serve a toda empresa.
 *
 * Com a conta conectada, o e-mail da ação de automação "Enviar e-mail" sai pelo
 * domínio da empresa. Sem conta, sai pelo e-mail do sistema, como sempre. A
 * chave é conferida na Resend (o domínio do endereço tem de estar verificado) e
 * cifrada antes de gravar; a tela só recebe o endereço e os 4 últimos caracteres.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import {
  conectarContaResendDaOrganizacao,
  desconectarContaResendDaOrganizacao,
} from "@/app/actions/settings/conectarContaResendDaOrganizacao";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDosAjustes } from "@/lib/redesign/ajustes";

interface Props {
  /** Só o que a tela pode ver: endereço e 4 últimos da chave. */
  readonly conta: {
    readonly from_email: string | null;
    readonly last4: string | null;
    readonly indisponivel: boolean;
  };
}

/** Recusas por código: a frase é nossa, nunca o texto cru do provedor. */
const ERRO_DA_CONTA: Record<string, string> = {
  validation_failed: "Confira a chave e o endereço de e-mail.",
  unauthenticated: "Sua sessão expirou. Entre de novo para conectar.",
  forbidden_tenant: "Não consegui identificar sua empresa. Recarregue a página.",
  forbidden_role: "Só quem administra esta empresa pode conectar uma conta de e-mail.",
  mfa_required: "Confirme o código do seu aplicativo de duas etapas e tente de novo.",
  chave_recusada: "A Resend não aceitou esta chave. Confira se você copiou a chave da API dela.",
  permissao_insuficiente:
    "Esta chave não permite consultar domínios. Crie uma chave Full Access na Resend e tente de novo.",
  consulta_indisponivel: "Não consegui consultar a Resend agora. Tente de novo em instantes.",
  envio_desabilitado:
    "O envio está desativado para este domínio na Resend. Ative-o no painel da Resend e tente de novo.",
  sem_endereco: "Use um endereço de e-mail como contato@suaempresa.com",
  cifra_indisponivel: "Não consegui guardar esta chave em segurança. Fale com quem instalou o sistema.",
  nao_gravou: "A conta não chegou ao banco: nada foi conectado. Tente de novo.",
  db_error: "Não consegui conectar a conta agora. Tente de novo.",
  rate_limited: "Muitas tentativas seguidas. Espere alguns minutos e tente de novo.",
};

export function ContaDeEmailDaEmpresaForm({ conta }: Props) {
  const rd = useMarcaDosAjustes();
  const t = useT();
  const router = useRouter();
  const [conectada, setConectada] = useState<string | null>(conta.from_email);
  const [chave, setChave] = useState("");
  const [remetente, setRemetente] = useState(conta.from_email ?? "");
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  async function conectar() {
    setErro(null);
    setSalvando(true);
    try {
      const r = await conectarContaResendDaOrganizacao({
        api_key: chave.trim(),
        from_email: remetente.trim(),
      });
      if (r.ok) {
        setConectada(remetente.trim());
        // A chave já está cifrada no banco: não fica viva no navegador.
        setChave("");
        toast.success(t("Conta Resend conectada. Os e-mails das automações saem por ela agora."));
        router.refresh();
        return;
      }
      setErro(
        r.error === "dominio_nao_verificado" && typeof r.details === "string"
          ? t(
              "O domínio {dominio} ainda não está verificado na sua conta Resend. Verifique os registros dele no painel da Resend e tente de novo.",
            ).replace("{dominio}", r.details)
          : t(ERRO_DA_CONTA[r.error] ?? "Não consegui conectar a conta agora."),
      );
    } finally {
      setSalvando(false);
    }
  }

  async function desconectar() {
    setErro(null);
    setSalvando(true);
    try {
      const r = await desconectarContaResendDaOrganizacao();
      if (r.ok) {
        setConectada(null);
        setRemetente("");
        toast.success(t("Conta Resend desconectada. Os e-mails voltam para o remetente do sistema."));
        router.refresh();
        return;
      }
      setErro(t(ERRO_DA_CONTA[r.error] ?? "Não consegui desconectar agora."));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div id="conta-de-email" className="max-w-2xl scroll-mt-6" data-conta-de-email="">
      <Card data-rd-ajustes={rd("secao")} className="space-y-3 p-6">
        <h2 className="text-sm font-medium">{t("Conta Resend da sua empresa (opcional)")}</h2>
        <p className="text-xs text-muted-foreground">
          {t(
            "Se você conectar sua própria conta Resend, os e-mails das automações saem pelo SEU domínio e os registros de entrega ficam na sua conta. Os e-mails do sistema (convites, recuperação de senha, LGPD) continuam pelo remetente do sistema.",
          )}
        </p>

        {conta.indisponivel ? (
          <p className="text-sm text-destructive" role="alert">
            {t(
              "Não foi possível ler a conta de e-mail da empresa. Reconecte a conta em Configurações › Organização.",
            )}
          </p>
        ) : conectada ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
            <span className="text-sm">
              {t("Conectada")}: <span className="font-mono">{conectada}</span>
              {conta.last4 ? (
                <span className="font-mono text-muted-foreground">{` (…${conta.last4})`}</span>
              ) : null}
            </span>
            <Button type="button" variant="outline" size="sm" disabled={salvando} onClick={() => void desconectar()}>
              {t("Desconectar")}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t("Nenhuma conta Resend conectada.")}</p>
        )}

        <div className="space-y-2">
          <Label htmlFor="org_resend_api_key">{t("Chave da API da Resend")}</Label>
          <Input
            id="org_resend_api_key"
            type="password"
            value={chave}
            onChange={(e) => setChave(e.target.value)}
            placeholder="re_..."
            spellCheck={false}
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">
            {t("Use uma chave Full Access para conferir o domínio da conta. A chave é cifrada e não volta à tela.")}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="org_resend_from_email">{t("E-mail de envio no seu domínio")}</Label>
          <Input
            id="org_resend_from_email"
            value={remetente}
            onChange={(e) => setRemetente(e.target.value)}
            placeholder={t("contato@suaempresa.com")}
            spellCheck={false}
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">
            {t("O domínio deste endereço precisa estar verificado na sua conta Resend. Confiro na conexão.")}
          </p>
        </div>
        {erro ? (
          <p className="text-sm text-destructive" role="alert">
            {erro}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            disabled={salvando || chave.trim().length < 10 || remetente.trim().length === 0}
            onClick={() => void conectar()}
          >
            {salvando ? t("Conectando…") : t("Conectar conta Resend")}
          </Button>
        </div>
      </Card>
    </div>
  );
}
