"use client";
/**
 * A COLUNA DO INBOX COM PAPEL DECLARADO (#5472).
 *
 * As três colunas do computador eram `<div>` iguais: mesmo fundo, mesmo peso.
 * Este componente existe para que cada uma carregue no DOM o papel que tem no
 * desenho — `densa`, `dominante` ou `secundaria` — e para que o tom venha de
 * um lugar só (`lib/inbox/hierarquia-da-inbox.ts`), não de três `className`
 * copiados que divergem no primeiro ajuste.
 *
 * Ele NÃO decide largura nem visibilidade: quem manda é o `className` de quem
 * monta (`colunasDoCelular`, `hidden xl:block` da ficha). O `h-full min-h-0`
 * que ele acrescenta é o mesmo que as três divs já tinham, e o `ref` passa
 * direto — é com ele que `InboxLayout` mede a grade e move as divisórias.
 */
import type { HTMLAttributes, ReactNode, Ref } from "react";

import { cn } from "@/lib/utils";
import {
  classeDoPapel,
  colunaDeclarada,
  type IdDaColuna,
} from "@/lib/inbox/hierarquia-da-inbox";

interface Props extends HTMLAttributes<HTMLDivElement> {
  coluna: IdDaColuna;
  ref?: Ref<HTMLDivElement>;
  children?: ReactNode;
  /** O layout marca a conversa com o teclado aberto no celular. */
  "data-teclado-aberto"?: string;
  "data-testid"?: string;
  /** A marca `rd(...)` do redesign v2, repassada no MESMO elemento (CSS e testes de onda dependem dela). */
  "data-rd-chat"?: string;
  /**
   * Redesign v2 ligado: a coluna NÃO aplica o tom de fundo do papel. O fundo e o
   * peso das colunas no v2 vêm dos tokens do v2; o tom do oficial brigaria com eles.
   * `data-coluna`/`data-papel`/`data-ordem` continuam no DOM nos dois visuais.
   */
  semTom?: boolean;
}

export function ColunaDaInbox({ coluna, className, children, semTom = false, ...resto }: Props) {
  const declarada = colunaDeclarada(coluna);
  return (
    <div
      {...resto}
      data-coluna={declarada.id}
      data-papel={declarada.papel}
      data-ordem={declarada.ordem}
      className={cn("h-full min-h-0", !semTom && classeDoPapel(declarada.papel), className)}
    >
      {children}
    </div>
  );
}
