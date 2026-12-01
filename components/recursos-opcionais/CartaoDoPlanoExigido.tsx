import Link from "next/link";

import { Button } from "@/components/ui/button";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { RecursoDoPlanoNaTela, SeloDoPlano } from "@/lib/recursos-opcionais/plano-exigido";
import { Gear } from "@/lib/ui/icons";

/**
 * Cartão de função que depende do plano (item C14, redesign). Só exibe: diz se
 * o plano da empresa inclui a função e, se não, qual plano a inclui, com o
 * botão "Ver planos". Sem interruptor: quem decide é o plano.
 */
export function CartaoDoPlanoExigido({
  item,
  selo,
  idioma,
}: {
  item: RecursoDoPlanoNaTela;
  selo: SeloDoPlano | null;
  idioma: Idioma;
}) {
  const nome = traduzir(item.nome, idioma);
  return (
    <li data-recurso={`plano-${item.recurso}`} data-rd-ajustes="cartao-cfg" data-plano-exigido={selo?.tipo ?? "sem_selo"}>
      <div data-rd-ajustes="linha-pedido">
        <span data-rd-ajustes="icone-q" aria-hidden>
          <Gear size={20} />
        </span>
        <div>
          <h3>{nome}</h3>
          <p>{traduzir(item.oQueFaz, idioma)}</p>
        </div>
        {selo?.tipo === "incluido" ? (
          <span data-rd-ajustes="pilula">{traduzir("Incluído no seu plano", idioma)}</span>
        ) : selo?.tipo === "disponivel_no_plano" ? (
          <span data-rd-ajustes="pilula">
            {traduzir("Disponível no plano {plano}", idioma).replace("{plano}", selo.plano)}
          </span>
        ) : null}
      </div>
      {selo?.tipo === "disponivel_no_plano" && (
        <div data-rd-ajustes="acoes-cfg">
          <span />
          <Button asChild size="sm" variant="outline">
            <Link href="/app/settings/plano" aria-label={`${traduzir("Ver planos", idioma)}: ${nome}`}>
              {traduzir("Ver planos", idioma)}
            </Link>
          </Button>
        </div>
      )}
    </li>
  );
}
