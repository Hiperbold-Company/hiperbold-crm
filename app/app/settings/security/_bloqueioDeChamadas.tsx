"use client";

/**
 * "Bloquear chamadas recebidas" — desligada por padrão. A chave salva no clique.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { definirBloqueioDeChamadas } from "@/app/actions/settings/definirBloqueioDeChamadas";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";

const ERRO: Record<string, string> = {
  unauthenticated: "Sua sessão expirou. Entre de novo.",
  forbidden_tenant: "Você não está em nenhuma organização ativa.",
  forbidden_role: "Só um administrador da organização pode mudar esta opção.",
  mfa_required: "Confirme o segundo fator para salvar esta mudança.",
};

export function BloqueioDeChamadas({ ligado }: { ligado: boolean }) {
  const t = useT();
  const redesign = useRedesign();
  const router = useRouter();
  const [valor, setValor] = useState(ligado);
  const [isPending, startTransition] = useTransition();

  function mudar(novo: boolean) {
    setValor(novo);
    startTransition(async () => {
      const r = await definirBloqueioDeChamadas(novo);
      if (r.ok) {
        toast.success(t("Opção salva."));
        router.refresh();
        return;
      }
      setValor(!novo);
      toast.error(t(ERRO[r.error] ?? "Não consegui salvar agora."));
    });
  }

  const cartao = (
    <Card className="p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="block_incoming_calls">{t("Bloquear chamadas recebidas")}</Label>
          <p className="max-w-2xl text-xs text-muted-foreground">
            {t(
              "Quando alguém liga por voz para o WhatsApp dos seus números, a chamada é recusada sozinha. As mensagens continuam chegando normalmente. Vem desligado: a chamada toca como antes.",
            )}
          </p>
        </div>
        <Switch
          id="block_incoming_calls"
          checked={valor}
          disabled={isPending}
          onCheckedChange={mudar}
        />
      </div>
    </Card>
  );

  if (!redesign) return cartao;
  // v77: um cartão só, com o título dentro (como as outras seções do v49).
  return (
    <section
      aria-labelledby="t-chamadas-whatsapp"
      className="rounded-xl border border-border bg-surface"
      data-rd-voz="chamadas-whatsapp"
    >
      <div className="px-6 pt-5">
        <h2 id="t-chamadas-whatsapp" className="text-[17px] font-semibold">
          {t("Chamadas no WhatsApp")}
        </h2>
      </div>
      <div className="flex items-start gap-4 px-6 pt-4 pb-5">
        <div className="flex flex-1 flex-col gap-0.5">
          <Label htmlFor="block_incoming_calls" className="text-sm font-medium">
            {t("Bloquear chamadas recebidas")}
          </Label>
          <p className="max-w-[640px] text-[13px] leading-normal text-muted-foreground">
            {t(
              "Quando alguém liga por voz para o WhatsApp dos seus números, a chamada é recusada sozinha. As mensagens continuam chegando normalmente. Vem desligado: a chamada toca como antes.",
            )}
          </p>
        </div>
        <Switch
          id="block_incoming_calls"
          checked={valor}
          disabled={isPending}
          onCheckedChange={mudar}
        />
      </div>
    </section>
  );
}
