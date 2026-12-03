import Link from "next/link";

import { Button } from "@/components/ui/button";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { RecursoDoPlanoNaTela, SeloDoPlano } from "@/lib/recursos-opcionais/plano-exigido";
import { InstagramLogo, Key, PlugsConnected } from "@/lib/ui/icons";

const ICONE_DO_RECURSO: Record<string, typeof Key> = {
  api: Key,
  mcp: PlugsConnected,
  comentario_instagram: InstagramLogo,
};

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
  const fora = selo?.tipo === "disponivel_no_plano";
  const Icone = ICONE_DO_RECURSO[item.recurso] ?? Key;
  return (
    <li
      data-recurso={`plano-${item.recurso}`}
      data-rd-ajustes="cartao-cfg"
      data-plano-exigido={selo?.tipo ?? "sem_selo"}
      data-trancado={fora ? "true" : undefined}
    >
      <div data-rd-ajustes="linha-pedido">
        <span data-rd-ajustes="icone-q" data-icone-recurso={item.recurso} aria-hidden>
          <Icone size={20} />
        </span>
        <div>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <h3>{nome}</h3>
            {selo?.tipo === "disponivel_no_plano" ? (
              <span data-rd-ajustes="selo-plano">
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <rect x="5" y="11" width="14" height="10" rx="2" />
                  <path d="M8 11V8a4 4 0 018 0v3" />
                </svg>
                {traduzir("Disponível no {plano}", idioma).replace("{plano}", selo.plano)}
              </span>
            ) : null}
          </div>
          <p>{traduzir(item.oQueFaz, idioma)}</p>
        </div>
        {selo?.tipo === "incluido" ? (
          <span data-rd-ajustes="pilula">{traduzir("Incluído no seu plano", idioma)}</span>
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
