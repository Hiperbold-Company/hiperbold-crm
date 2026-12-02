"use client";
/**
 * O AVISO ANTES DE "INICIAR ENVIO" (e dentro de "Enviar teste").
 *
 * Com o número em modo de teste, a campanha não é recusada: cada mensagem para
 * quem não está na lista de teste nasce `failed`. A tela só contava isso
 * DEPOIS, destinatário por destinatário. Aqui o número vem da consulta que o
 * servidor faz com o MESMO sinal da trava (`lib/campanhas/modo-de-teste-do-canal.ts`).
 *
 * O texto fala de "modo de teste do número", não de IA: a trava vale para todo
 * envio automático, inclusive campanha por modelo aprovado. O caminho cita o
 * botão como ele aparece em Conexões ("Configurar acesso da IA").
 *
 * Com rodízio, a conta é do número principal e o texto diz isso.
 *
 * `naoConferido`: o servidor leu o limite de linhas sem achar ninguém fora da
 * lista e a fila não acabou. O aviso aparece mesmo assim, sem número.
 *
 * Não é diálogo nem bloqueio: o envio continua sendo decisão do operador.
 */
import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { Warning } from "@/lib/ui/icons";

export function AvisoDeModoDeTeste({
  numero,
  vaoFalhar,
  maisDe = false,
  naoConferido = false,
  comRodizio = false,
}: {
  /** O número pelo nome que a pessoa reconhece na Central de Conexões. */
  numero: string;
  vaoFalhar: number;
  /** A conta parou no teto do servidor: `vaoFalhar` é um piso e a frase diz "mais de". */
  maisDe?: boolean;
  /** O servidor não conseguiu conferir a fila inteira: aviso genérico, sem contagem. */
  naoConferido?: boolean;
  /** A campanha fala por mais de um número: a conta é do principal. */
  comRodizio?: boolean;
}) {
  const t = useT();
  const redesign = useRedesign();
  if (vaoFalhar <= 0 && !naoConferido) return null;

  const modelo = vaoFalhar <= 0
    ? comRodizio
      ? t("O número principal {numero} está em modo de teste: destinatários fora da lista de teste vão falhar se saírem por ele.")
      : t("O número {numero} está em modo de teste: destinatários fora da lista de teste vão falhar.")
    : maisDe
    ? comRodizio
      ? t("O número principal {numero} está em modo de teste: mais de {n} destinatários desta campanha vão falhar se saírem por ele.")
      : t("O número {numero} está em modo de teste: mais de {n} destinatários desta campanha vão falhar.")
    : comRodizio
    ? vaoFalhar === 1
      ? t("O número principal {numero} está em modo de teste: 1 destinatário desta campanha vai falhar se sair por ele.")
      : t("O número principal {numero} está em modo de teste: {n} destinatários desta campanha vão falhar se saírem por ele.")
    : vaoFalhar === 1
      ? t("O número {numero} está em modo de teste: 1 destinatário desta campanha vai falhar.")
      : t("O número {numero} está em modo de teste: {n} destinatários desta campanha vão falhar.");
  const frase = modelo.replace("{numero}", numero).replace("{n}", String(vaoFalhar));

  return (
    <div
      role="status"
      data-testid="aviso-modo-de-teste"
      data-rd-campanha={redesign ? "aviso-teste" : undefined}
      className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning-bg px-3.5 py-3 text-sm leading-relaxed text-foreground"
    >
      <Warning aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="flex flex-col gap-1">
        <span className="font-semibold">{frase}</span>
        <span className="text-muted-foreground">
          {t(
            "O modo de teste vale para todo envio automático, inclusive campanha: só os números da lista de teste recebem. Para liberar: Conexões › esse número › “Configurar acesso da IA”.",
          )}
        </span>
        <Link
          href="/app/connections"
          className="self-start rounded-sm font-medium underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {t("Abrir Conexões")}
        </Link>
      </div>
    </div>
  );
}
