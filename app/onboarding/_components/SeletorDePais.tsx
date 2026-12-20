"use client";

import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { nomeDoPais } from "@/lib/i18n/nome-do-pais";
import { paisesOferecidos } from "@/lib/legal/perfil-do-pais";

/**
 * O campo "País" do onboarding — o mesmo nas boas-vindas e no passo de pagamento.
 * O país define a moeda da assinatura (Estados Unidos pela Stripe, em dólar; o
 * resto pelo Asaas, em real). Opções = `paisesOferecidos`, a lista de
 * Configurações › Empresa. `valor` vazio deixa o campo sem seleção: é o caso da
 * empresa cujo país atual não está na lista, que precisa escolher em vez de
 * receber o Brasil em silêncio.
 */
export function SeletorDePais({
  valor,
  aoMudar,
  desabilitado,
}: {
  valor: string;
  aoMudar: (pais: string) => void;
  desabilitado?: boolean;
}) {
  const t = useT();
  const idioma = useIdioma();
  return (
    <div className="space-y-2">
      <Label htmlFor="country">{t("País")}</Label>
      <Select value={valor} onValueChange={aoMudar} disabled={desabilitado}>
        <SelectTrigger id="country" data-testid="onboarding-pais">
          <SelectValue placeholder={t("Escolha o país")} />
        </SelectTrigger>
        <SelectContent>
          {paisesOferecidos().map((pais) => (
            <SelectItem key={pais.codigo} value={pais.codigo}>
              {nomeDoPais(pais, idioma)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{t("Define a moeda da sua assinatura.")}</p>
    </div>
  );
}
