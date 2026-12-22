"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { salvarAceiteDoRiscoNoQr } from "@/app/actions/settings/salvarAceiteDoRiscoNoQr";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import { MENSAGEM_DA_RECUSA_DE_ESCRITA, ehRecusaDeEscrita } from "@/lib/auth/recusa-de-escrita-de-admin";
import { TAMANHO_MAXIMO_DO_AVISO, TEXTO_PADRAO_DO_ACEITE } from "@/lib/instalacao/aceite-do-risco-no-qr";

/** O aviso de risco antes do QR Code, da instalação inteira. Nada muda até o "Salvar". */
export function FormularioDoAceiteDoRisco({
  inicial,
}: {
  /** `null` = a configuração não pôde ser lida: o cartão trava em vez de mostrar "desligado". */
  inicial: { exigir: boolean; texto: string } | null;
}) {
  const t = useT();
  const [exigir, setExigir] = useState(inicial?.exigir ?? false);
  const [texto, setTexto] = useState(inicial?.texto ?? TEXTO_PADRAO_DO_ACEITE);
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, startTransition] = useTransition();

  function salvar() {
    if (!texto.trim()) {
      setErro(t("O texto do aviso não pode ficar em branco."));
      return;
    }
    setErro(null);
    startTransition(async () => {
      const r = await salvarAceiteDoRiscoNoQr({ exigir, texto });
      if (r.ok) toast.success(t("Alterações salvas."));
      else {
        setErro(
          ehRecusaDeEscrita(r.error)
            ? t(MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error])
            : t("Não deu para salvar. Tente de novo em instantes."),
        );
      }
    });
  }

  return (
    <Card id="aceite-do-risco" data-testid="aceite-do-risco-admin">
      <CardHeader>
        <CardTitle>{t("Aviso de risco antes do QR Code")}</CardTitle>
        <CardDescription>
          {t("Desligado por padrão. A API oficial da Meta não passa por este aviso.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {inicial === null ? (
          <p className="text-sm text-destructive" role="alert">
            {t("Não deu para ler esta configuração agora. Recarregue a página em instantes.")}
          </p>
        ) : null}
        <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
          <Label htmlFor="exigir-aceite-do-risco" className="text-base">
            {t("Exigir aceite antes de conectar por QR Code")}
          </Label>
          <Switch
            id="exigir-aceite-do-risco"
            checked={exigir}
            onCheckedChange={setExigir}
            disabled={pendente || inicial === null}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="texto-do-aceite">{t("Texto do aviso")}</Label>
          <Textarea
            id="texto-do-aceite"
            rows={5}
            maxLength={TAMANHO_MAXIMO_DO_AVISO}
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            disabled={pendente || inicial === null}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setTexto(TEXTO_PADRAO_DO_ACEITE)}
              disabled={pendente || inicial === null || texto === TEXTO_PADRAO_DO_ACEITE}
            >
              {t("Restaurar o texto padrão")}
            </Button>
            <span className="text-xs text-muted-foreground tabular-nums">
              {texto.length}/{TAMANHO_MAXIMO_DO_AVISO}
            </span>
          </div>
        </div>
        {erro ? (
          <p className="text-sm text-destructive" role="alert">
            {erro}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button type="button" onClick={salvar} disabled={pendente || inicial === null}>
            {pendente ? t("Salvando…") : t("Salvar")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
