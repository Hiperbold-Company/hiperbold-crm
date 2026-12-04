"use client";

import dynamic from "next/dynamic";
import Link from "next/link";

import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDosDialogos } from "@/lib/redesign/dialogos";
import { ArrowSquareOut } from "@/lib/ui/icons";

/**
 * A FICHA DO CONTATO NUM PAINEL DENTRO DO CHAT (patch 2.10.x).
 *
 * "Ver contato" levava para `/app/contacts/[id]` e tirava quem atende da
 * conversa. Aqui a MESMA ficha (`ContactDetailClient`, sem cópia) abre numa
 * gaveta à direita — a `gaveta` dos diálogos, a do Gerenciar conexão —, com o
 * link "Abrir página do contato" para quem quer a tela inteira.
 *
 * O corpo carrega só quando o painel abre (`next/dynamic`): a ficha é pesada,
 * e quem nunca clica em "Ver contato" não paga por ela no Chat.
 *
 * O que a página resolve no SERVIDOR e o painel não tem: os painéis de módulo
 * de dados e a lista de acessos MCP da aba LGPD. Ficam de fora aqui (o padrão
 * restritivo da própria ficha) e continuam na página inteira, pelo link.
 */
const FichaDoContato = dynamic(
  () => import("@/app/app/contacts/[id]/_client").then((m) => m.ContactDetailClient),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-4 p-4 sm:p-5">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-32 w-full" />
      </div>
    ),
  },
);

export function PainelDoContato({
  contactId,
  nome,
  aberto,
  onAbertoChange,
}: {
  contactId: string;
  /** O nome que a conversa já tem: aparece no cabeçalho antes de a ficha chegar. */
  nome: string;
  aberto: boolean;
  onAbertoChange: (aberto: boolean) => void;
}) {
  const t = useT();
  const rd = useMarcaDoChat();
  const rdd = useMarcaDosDialogos();

  return (
    <Sheet open={aberto} onOpenChange={onAbertoChange}>
      <SheetContent
        side="right"
        data-testid="painel-do-contato"
        data-rd-dialogos={rdd("gaveta")}
        data-rd-chat={rd("contato-painel")}
        className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-lg"
      >
        <SheetHeader
          data-rd-dialogos={rdd("cabecalho")}
          className="sticky top-0 z-10 flex flex-col gap-1 border-b border-border bg-background px-4 py-3 pr-12 text-left sm:px-5"
        >
          <SheetTitle data-rd-dialogos={rdd("titulo")} className="text-base">
            {t("Contato")}
          </SheetTitle>
          <SheetDescription data-rd-dialogos={rdd("descricao")} className="truncate">
            {nome}
          </SheetDescription>
          <Link
            href={`/app/contacts/${contactId}`}
            data-testid="painel-do-contato-link"
            data-rd-chat={rd("contato-painel-link")}
            onClick={() => onAbertoChange(false)}
            className="inline-flex min-h-11 items-center gap-1.5 self-start text-sm font-semibold text-accent hover:underline lg:min-h-0"
          >
            <ArrowSquareOut size={14} aria-hidden />
            {t("Abrir página do contato")}
          </Link>
        </SheetHeader>
        {/* `key`: a ficha de outra pessoa nasce do zero, sem estado da anterior. */}
        {aberto ? <FichaDoContato key={contactId} contactId={contactId} emPainel /> : null}
      </SheetContent>
    </Sheet>
  );
}
