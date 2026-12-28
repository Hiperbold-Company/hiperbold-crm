/**
 * "Atualizamos a Política de Privacidade": a faixa neutra que avisa, dentro do produto, antes de o texto novo
 * valer. Aparece para todo usuário logado, em qualquer papel, e some com "Entendi" (lembrado neste
 * navegador, por pessoa) ou sozinha na data de `lib/comunicados/privacidade.ts`.
 *
 * NUNCA bloqueia nada. O armazenamento do navegador pode faltar ou recusar (modo privado, cota): a dispensa
 * passa a valer só enquanto a página estiver aberta.
 *
 * Client pelo mesmo motivo de `ConexaoCaidaBanner`: fica dentro do `IdiomaProvider` do layout de `/app`.
 */
"use client";

import { useSyncExternalStore } from "react";

import { useAuth } from "@/hooks/auth/AuthProvider";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { chaveDaDispensa, COMUNICADO_DE_PRIVACIDADE, faseDoComunicado, type FaseDoComunicado } from "@/lib/comunicados/privacidade";

/** Só recebe a chave quando o navegador recusa gravar. */
const dispensadasNestaPagina = new Set<string>();
const assinantes = new Set<() => void>();

function assinar(avisar: () => void) {
  assinantes.add(avisar);
  window.addEventListener("storage", avisar);
  return () => {
    assinantes.delete(avisar);
    window.removeEventListener("storage", avisar);
  };
}

function foiDispensada(chave: string): boolean {
  if (dispensadasNestaPagina.has(chave)) return true;
  try {
    return window.localStorage.getItem(chave) !== null;
  } catch {
    return false;
  }
}

function dispensar(chave: string) {
  try {
    window.localStorage.setItem(chave, "1");
  } catch {
    dispensadasNestaPagina.add(chave);
  }
  assinantes.forEach((avisar) => avisar());
}

/** No servidor e na hidratação a faixa não existe: só o navegador sabe se já foi dispensada. */
const noServidor = (): FaseDoComunicado => "oculto";

export function AvisoPrivacidadeBanner() {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const { user } = useAuth();
  const chave = chaveDaDispensa(user.id);
  const fase = useSyncExternalStore(
    assinar,
    () => (foiDispensada(chave) ? "oculto" : faseDoComunicado(new Date())),
    noServidor,
  );

  if (fase === "oculto") return null;

  const data = new Date(`${COMUNICADO_DE_PRIVACIDADE.vigencia}T00:00:00Z`).toLocaleDateString(tagDoIdioma, {
    dateStyle: "long",
    timeZone: "UTC",
  });

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="aviso-privacidade"
      className="flex flex-wrap md:flex-nowrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-2 text-sm text-foreground print:hidden"
    >
      <span className="min-w-0 md:flex-1">
        {fase === "antes"
          ? t("Atualizamos a Política de Privacidade para explicar quais dados do Google Agenda o CRM guarda. A nova versão vale a partir de {data}.").replace("{data}", data)
          : t("Atualizamos a Política de Privacidade para explicar quais dados do Google Agenda o CRM guarda. A nova versão já está valendo.")}
      </span>
      <span className="flex shrink-0 flex-wrap items-center gap-3 max-md:shrink">
        <a
          href="/legal/privacy"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center font-medium underline max-md:min-h-11"
        >
          {t("Ler a Política de Privacidade")}
        </a>
        <button
          type="button"
          onClick={() => dispensar(chave)}
          className="rounded-md border border-border bg-surface-elevated px-3 py-1 font-medium hover:bg-surface max-md:min-h-11"
        >
          {t("Entendi")}
        </button>
      </span>
    </div>
  );
}
