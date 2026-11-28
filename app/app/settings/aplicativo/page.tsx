import { requireAuth } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { AplicativoNoCelular } from "./_client";
import { marcaDosAjustes } from "@/lib/redesign/ajustes";
import { redesignNaRequisicao } from "@/lib/redesign/chave";

export const dynamic = "force-dynamic";

/**
 * Instalar o sistema no celular (ADR-0006, fase F1).
 *
 * O servidor não sabe em que aparelho, navegador ou endereço a pessoa está —
 * tudo o que decide o passo a passo é lido no cliente, depois de montar.
 */
export default async function AplicativoPage() {
  const user = await requireAuth();
  const t = (texto: string) => traduzir(texto, user.idioma);
  const redesign = await redesignNaRequisicao();
  const ra = marcaDosAjustes(redesign);
  return (
    <div
      className="flex h-full flex-col gap-6 p-6"
      data-rd-ajustes={ra("pagina-cfg")}
      data-rd-faixa={redesign ? "tela" : undefined}
    >
      <header data-rd-ajustes={ra("cabecalho")} data-rd-faixa={redesign ? "cabecalho" : undefined}>
        <h1 className="text-2xl font-semibold tracking-tight">{t("App no celular")}</h1>
        <p className="text-sm text-muted-foreground">
          {redesign
            ? t("Instale o sistema no celular e receba os avisos das conversas mesmo com o app fechado.")
            : t("Instale o sistema na tela de início do celular e receba os avisos.")}
        </p>
      </header>
      <AplicativoNoCelular />
    </div>
  );
}
