"use client";
import Link from "next/link";
import type { ComponentProps } from "react";

import { marcarOrigemNasConfiguracoes } from "@/lib/redesign/origem-das-configuracoes";

/**
 * Link do índice de Configurações no v2: o clique grava que a pessoa veio de
 * Configurações, para a tela que também é aba de outra área manter a coluna e
 * a trilha (`colunaDasConfiguracoes`). Fora isso, é o `Link` de sempre.
 */
export function LinkDeConfiguracoes(props: ComponentProps<typeof Link> & { href: string }) {
  const { onClick, ...resto } = props;
  return (
    <Link
      {...resto}
      onClick={(e) => {
        marcarOrigemNasConfiguracoes(props.href);
        onClick?.(e);
      }}
    />
  );
}
