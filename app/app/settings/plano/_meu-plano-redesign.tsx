/**
 * MEU PLANO NA ONDA 7 (protótipo v49: MeuPlano.dc.html). Peças só do redesign, desenhadas pela
 * página (servidor) quando a chave está ligada: "Plano atual", "Uso do plano" (4 barras em grade
 * 2x2, âmbar acima de 80%) e "Comparar planos" (atalho para a tela de assinatura). Só apresentação:
 * nenhum número é calculado aqui além do percentual; os dados vêm da página.
 *
 * Falta dado: o preço do plano (`billing_plans` não é lido por esta tela) e a grade de planos com
 * ciclos (mora em `/app/settings/plano/assinar`, que o botão abaixo abre).
 */
import Link from "next/link";

import { Sparkle } from "@/lib/ui/icons";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

type Traduzir = (texto: string) => string;

export interface ItemDeUsoDoPlano {
  chave: string;
  rotulo: string;
  atual: number | null;
  /** `null` = sem teto (ou leitura falhada): sem barra. */
  teto: number | null;
  semLimite: boolean;
}

/** Acima de 80% a barra fica âmbar (regra do protótipo). */
export function tomDoUso(item: Pick<ItemDeUsoDoPlano, "atual" | "teto">): "marca" | "aviso" {
  if (item.atual === null || item.teto === null || item.teto <= 0) return "marca";
  return (item.atual / item.teto) * 100 > 80 ? "aviso" : "marca";
}

export function CartaoPlanoAtual({
  nomeDoPlano,
  semPlano,
  rotuloDoEstado,
  tomDoEstado,
  renovaEm,
  preco,
  t,
}: {
  nomeDoPlano: string;
  semPlano: boolean;
  rotuloDoEstado: string | null;
  tomDoEstado: "success" | "info" | "warning" | "error" | "neutral";
  /** Data já formatada do próximo vencimento, ou `null`. */
  renovaEm: string | null;
  /** Preço do ciclo contratado já formatado ("R$ 99,00 por mês"), ou `null` para não mostrar. */
  preco?: string | null;
  t: Traduzir;
}) {
  return (
    <section aria-label={t("Plano atual")} data-rd-ajustes="plano-atual">
      <span data-rd-ajustes="plano-atual-icone" aria-hidden="true">
        <Sparkle size={26} />
      </span>
      <div data-rd-ajustes="plano-atual-texto">
        <div data-rd-ajustes="plano-atual-linha">
          <span data-rd-ajustes="plano-atual-rotulo" className="rd-fs-11">
            {t("Plano atual")}
          </span>
          {rotuloDoEstado && <Badge variant={tomDoEstado}>{rotuloDoEstado}</Badge>}
        </div>
        <div data-rd-ajustes="plano-atual-nome" className="rd-fs-28">
          {semPlano ? t("Sem plano") : nomeDoPlano}
        </div>
        {preco && !semPlano && (
          <div data-rd-ajustes="plano-atual-preco" className="rd-fs-15">
            {preco}
          </div>
        )}
        {renovaEm && (
          <div data-rd-ajustes="plano-atual-sub" className="rd-fs-15">
            {t("renova em")} {renovaEm}
          </div>
        )}
      </div>
    </section>
  );
}

export function CartaoUsoDoPlano({
  itens,
  tagDoIdioma,
  t,
}: {
  itens: ItemDeUsoDoPlano[];
  tagDoIdioma: string;
  t: Traduzir;
}) {
  return (
    <section aria-label={t("Uso do plano")} data-rd-ajustes="uso-do-plano">
      <div data-rd-ajustes="uso-do-plano-cabecalho">
        <h2>{t("Uso do plano")}</h2>
        <span className="rd-fs-13">
          {t("O quanto você já usou do que o plano permite. A barra fica âmbar quando passa de 80%.")}
        </span>
      </div>
      <div data-rd-ajustes="uso-do-plano-grade">
        {itens.map((item) => {
          const atual = item.atual === null ? null : item.atual.toLocaleString(tagDoIdioma);
          const pct =
            item.atual === null || item.teto === null || item.teto <= 0
              ? null
              : Math.min(100, Math.round((item.atual / item.teto) * 100));
          const alto = tomDoUso(item) === "aviso";
          return (
            <div key={item.chave} data-rd-ajustes="uso-do-plano-item">
              <div data-rd-ajustes="uso-do-plano-linha">
                <span data-rd-ajustes="uso-do-plano-nome">{item.rotulo}</span>
                <span data-rd-ajustes="uso-do-plano-valor">
                  {atual === null
                    ? t("Não foi possível medir agora.")
                    : item.semLimite || item.teto === null
                      ? `${atual} · ${t("sem limite")}`
                      : `${atual} ${t("de")} ${item.teto.toLocaleString(tagDoIdioma)}`}
                </span>
              </div>
              {pct !== null && <Progress valor={pct} rotulo={item.rotulo} tom={tomDoUso(item)} />}
              {pct !== null && alto && (
                <span data-rd-ajustes="uso-do-plano-aviso" className="rd-fs-11">
                  {pct >= 100 ? t("No limite do plano.") : t("Perto do limite do plano.")}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function SecaoCompararPlanos({ t }: { t: Traduzir }) {
  return (
    <section aria-label={t("Comparar planos")} data-rd-ajustes="comparar-planos">
      <div data-rd-ajustes="uso-do-plano-cabecalho">
        <h2>{t("Comparar planos")}</h2>
        <span className="rd-fs-13">{t("Veja os planos e os ciclos de cobrança, e mude de plano.")}</span>
      </div>
      <Button asChild variant="outline" size="sm">
        <Link href="/app/settings/plano/assinar#planos">{t("Ver planos")}</Link>
      </Button>
    </section>
  );
}
