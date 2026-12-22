"use client";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useT } from "@/hooks/i18n/useT";
import { cn } from "@/lib/utils";
import { CaretDown } from "@/lib/ui/icons";

/**
 * O menu colado ao Enviar: esta mensagem sem o nome do atendente. No celular não
 * há espaço ao lado do botão, e a mesma opção fica no menu "+".
 */
export function OpcoesDeEnvio({
  disabled,
  atalho,
  onSemAssinatura,
}: {
  disabled: boolean;
  atalho: string;
  onSemAssinatura: () => void;
}) {
  const t = useT();
  const rd = useMarcaDoChat();
  const noVisualNovo = Boolean(rd("enviar-opcoes"));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          disabled={disabled}
          aria-label={t("Opções de envio")}
          title={t("Opções de envio")}
          data-rd-chat={rd("enviar-opcoes")}
          className={cn(
            "shrink-0 rounded-l-none border-l border-black/20 px-0 max-md:hidden",
            noVisualNovo ? "h-9 w-7 rounded-r-[8px]" : "w-6",
          )}
        >
          <CaretDown size={14} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end">
        <DropdownMenuItem onSelect={onSemAssinatura} className="flex items-start gap-6">
          <span className="flex flex-col">
            <span>{t("Enviar sem assinatura")}</span>
            <span className="text-xs text-muted-foreground">{t("Para cupom, código ou rastreio.")}</span>
          </span>
          <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground">{atalho}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
