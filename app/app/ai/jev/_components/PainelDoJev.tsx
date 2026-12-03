"use client";

import { useT } from "@/hooks/i18n/useT";

import { CartaoDoJev, useDadosDoJev } from "../../providers/_components/CartaoDoJev";
import { CabecalhoDeTela } from "@/components/redesign/CabecalhoDeTela";
import { useRedesign } from "@/lib/redesign/contexto";
import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";

import { UsoPorTipo } from "./UsoPorTipo";

/** A página do Jev: o cartão de sempre, com título, sem o resto do painel de Provedores. */
export function PainelDoJev() {
  const t = useT();
  const jev = useDadosDoJev();
  const ligado = useRedesign();

  if (ligado) {
    const dados = jev.dados;
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-[var(--color-bg)] text-[var(--color-text)]" data-testid="painel-do-jev" data-rd-faixa="lista">
        {dados && !dados.config.ligado ? (
          <p
            role="status"
            data-rd-lista="faixa"
            className="m-0 border-b border-[var(--color-border)] bg-[var(--color-accent-soft)] px-7 py-2.5 text-sm"
          >
            {t(
              "Este recurso precisa ser ligado por um administrador antes de funcionar. Enquanto estiver desligado, nenhuma decisão é tomada.",
            )}
          </p>
        ) : null}
        <CabecalhoDeTela
          rotulo={t("Decisões rápidas (Jev)")}
          descricao={t(
            "Classificações rápidas de mensagens com o Jev, da TypeSafe. Precisa ser ligado e aceito por um administrador.",
          )}
          resumo={
            dados
              ? [
                  { rotulo: t("Decisões no período"), valor: String(dados.numeros.decisoes) },
                  { rotulo: t("Tipos de decisão"), valor: String(dados.tarefas.length) },
                ]
              : []
          }
          acoes={<LinkDeAjudaDaTela />}
        />
        <div className="min-h-0 flex-1 overflow-auto px-7 pb-10 pt-5">
          <div className="max-w-3xl">
            <UsoPorTipo uso={dados?.uso_no_mes} />
            <CartaoDoJev dados={jev.dados} erro={jev.erro} recarregar={jev.recarregar} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl p-6" data-testid="painel-do-jev">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">{t("Decisões rápidas (Jev)")}</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          {t("Classificações rápidas de mensagens com o Jev, da TypeSafe. Precisa ser ligado e aceito por um administrador.")}
        </p>
        <LinkDeAjudaDaTela />
      </header>
      <CartaoDoJev dados={jev.dados} erro={jev.erro} recarregar={jev.recarregar} />
    </div>
  );
}
