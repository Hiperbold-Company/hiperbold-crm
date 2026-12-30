"use client";
import { useRef } from "react";
import { useT } from "@/hooks/i18n/useT";

import { PopoverClose } from "@radix-ui/react-popover";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { AZULEJO } from "@/components/inbox/composer/azulejo";
import { cn } from "@/lib/utils";
import { FileText, ImageSquare, PencilSimple, Plus, Storefront, UserCircle } from "@/lib/ui/icons";

interface Props {
  disabled?: boolean;
  onPick: (file: File) => void;
  /** O seletor de arquivo do aparelho vai abrir. */
  onAbrirSeletor?: () => void;
  onPickContact?: () => void;
  onPickProduct?: () => void;
  /** Só no celular: no computador a opção mora ao lado do Enviar. */
  onSemAssinatura?: () => void;
  /**
   * O que o canal da conversa envia (`capabilitiesOf(provider).anexosDeSaida`).
   * Ausente = tudo, o comportamento dos canais de WhatsApp.
   */
  aceita?: { imagem: boolean; video: boolean; documento: boolean };
  /** Modo agendar: só imagem e documento (`TIPOS_DO_ANEXO_AGENDADO`); o resto fica desligado, com a dica. */
  agendando?: boolean;
  /** Celular: os itens soltos, para a área do "+", em vez do botão com menu. */
  emGrade?: boolean;
}

/** Menu "+" do composer (padrão WhatsApp): Fotos e vídeos / Documento / Contato. */
export function AttachMenu({ disabled, onPick, onAbrirSeletor, onPickContact, onPickProduct, onSemAssinatura, aceita, agendando = false, emGrade = false }: Props) {
  const t = useT();
  const imagem = aceita?.imagem ?? true;
  const video = !agendando && (aceita?.video ?? true);
  const documento = aceita?.documento ?? true;
  const tiposDeMidia = [imagem ? (agendando ? "image/jpeg,image/png,image/webp" : "image/*") : null, video ? "video/*" : null].filter(Boolean).join(",");
  const rotuloDeMidia = imagem && video ? t("Fotos e vídeos") : imagem ? t("Fotos") : t("Vídeos");
  const mediaRef = useRef<HTMLInputElement | null>(null);
  const docRef = useRef<HTMLInputElement | null>(null);

  const handle = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onPick(file);
    e.target.value = ""; // permite re-selecionar o mesmo arquivo
  };

  const classeDoItem = emGrade
    ? AZULEJO
    : "flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted lg:min-h-0";
  const itens = (
    <>
      {tiposDeMidia && (
        <button
          type="button"
          className={classeDoItem}
          disabled={emGrade && disabled}
          onClick={() => {
            onAbrirSeletor?.();
            mediaRef.current?.click();
          }}
        >
          <ImageSquare size={18} weight="duotone" className="text-primary" aria-hidden />
          {rotuloDeMidia}
        </button>
      )}
      {documento && (
        <button
          type="button"
          className={classeDoItem}
          disabled={emGrade && disabled}
          onClick={() => {
            onAbrirSeletor?.();
            docRef.current?.click();
          }}
        >
          <FileText size={18} weight="duotone" className="text-primary" aria-hidden />
          {t("Documento")}
        </button>
      )}
      {onPickContact && (
        <button
          type="button"
          className={cn(classeDoItem, "disabled:opacity-50")}
          disabled={agendando || (emGrade && disabled)}
          title={agendando ? t("Não dá para agendar este tipo") : undefined}
          onClick={onPickContact}
        >
          <UserCircle size={18} weight="duotone" className="text-primary" aria-hidden />
          {t("Contato")}
        </button>
      )}
      {onPickProduct && (
        <button
          type="button"
          className={cn(classeDoItem, "disabled:opacity-50")}
          disabled={agendando || (emGrade && disabled)}
          title={agendando ? t("Não dá para agendar este tipo") : undefined}
          onClick={onPickProduct}
        >
          <Storefront size={18} weight="duotone" className="text-primary" aria-hidden />
          {t("Produto do catálogo")}
        </button>
      )}
    </>
  );

  return (
    <>
      {emGrade ? (
        <>
          {itens}
          {onSemAssinatura && (
            <button type="button" className={AZULEJO} disabled={disabled} onClick={onSemAssinatura}>
              <PencilSimple size={18} weight="duotone" className="text-primary" aria-hidden />
              {t("Enviar sem assinatura")}
            </button>
          )}
        </>
      ) : (
      <>
      {/* Provider LOCAL, como em MessageBubble.tsx: o painel do inbox não tem
          TooltipProvider ancestral e o Radix lança sem ele — o throw derruba a
          árvore inteira, não só a dica. Os wrappers (Provider/Tooltip/Trigger)
          não criam nó nenhum no DOM: quem entra na linha de ações continua
          sendo o mesmo botão size="icon", e a altura dela não muda. */}
      <TooltipProvider delayDuration={200}>
        <Popover>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="shrink-0"
                  aria-label={t("Anexar")}
                  disabled={disabled}
                >
                  <Plus size={18} weight="regular" aria-hidden />
                </Button>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent>{t("Anexar")}</TooltipContent>
          </Tooltip>
          <PopoverContent align="start" side="top" className="w-52 p-1">
            {itens}
            {onSemAssinatura && (
              <PopoverClose asChild>
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted md:hidden"
                  onClick={onSemAssinatura}
                >
                  <PencilSimple size={18} weight="duotone" className="text-primary" aria-hidden />
                  {t("Enviar sem assinatura")}
                </button>
              </PopoverClose>
            )}
          </PopoverContent>
        </Popover>
      </TooltipProvider>
      </>
      )}
      {/* Os inputs vivem FORA do PopoverContent: o Radix desmonta o conteúdo do
          popover ao fechar, e um input desmontado no meio do clique perde o
          file picker ("nada acontece"). Aqui os refs seguem válidos após o
          fechamento — o .click() síncrono no onClick preserva o user-gesture. */}
      <input ref={mediaRef} type="file" accept={tiposDeMidia || "image/*"} className="hidden" onChange={handle} />
      <input
        ref={docRef}
        type="file"
        accept={agendando ? ".pdf,.doc,.docx,.xls,.xlsx,.txt,.csv" : ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip"}
        className="hidden"
        onChange={handle}
      />
    </>
  );
}
