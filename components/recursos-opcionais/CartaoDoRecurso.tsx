import Link from "next/link";

import { Button } from "@/components/ui/button";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import {
  ROTULO_DE_QUEM_DECIDE,
  ROTULO_DO_PADRAO,
  type EstadoDoRecurso,
  type RecursoOpcional,
} from "@/lib/recursos-opcionais/catalogo";
import { caminhoNoMenu } from "@/lib/recursos-opcionais/caminho-no-menu";
import { Gear } from "@/lib/ui/icons";

import { InterruptorDaFuncao } from "./InterruptorDaFuncao";

/**
 * O cartão do recurso no redesign (RecursosOpcionais.dc.html): ícone, nome, o
 * que faz, interruptor e rodapé. Só é montado com a chave ligada; a tela de
 * sempre usa `LinhaDoRecurso`.
 *
 * O interruptor aqui é só LEITURA (aria-disabled): quem liga é a tela do assunto
 * (botão "Ajustar" no rodapé). A exceção é o recurso com `ligaAqui`, que não tem
 * tela própria: para quem pode mudar, o interruptor liga de verdade. Estados que não
 * são ligado/desligado (varia, não verificado, não lido) não têm interruptor,
 * ficam com a etiqueta do estado.
 */
export function CartaoDoRecurso({
  recurso,
  estado,
  rotuloDoEstado,
  ajustar,
  podeLigarAqui = false,
  idioma,
}: {
  recurso: RecursoOpcional;
  estado: EstadoDoRecurso;
  rotuloDoEstado: string;
  ajustar: string | null;
  /** Quem vê pode ligar os recursos com `ligaAqui`? */
  podeLigarAqui?: boolean;
  idioma: Idioma;
}) {
  const nome = traduzir(recurso.nome, idioma);
  const noMenu = caminhoNoMenu(recurso, idioma);
  const temInterruptor = estado === "ligado" || estado === "desligado";
  return (
    <li data-recurso={recurso.id} data-rd-ajustes="cartao-cfg" data-estado={estado}>
      <div data-rd-ajustes="linha-pedido">
        <span data-rd-ajustes="icone-q" aria-hidden>
          <Gear size={20} />
        </span>
        <div>
          <h3>{nome}</h3>
          <p>{traduzir(recurso.oQueFaz, idioma)}</p>
          {recurso.comoLigar && <p>{traduzir(recurso.comoLigar, idioma)}</p>}
          {/* Função que se liga aqui vive dentro de outra tela: quem diz onde é o catálogo (`comoLigar`). */}
          {!recurso.ligaAqui && (
            <p data-recurso-menu>
              {noMenu.length > 0
                ? `${traduzir("Onde aparece no menu", idioma)}: ${noMenu.map((c) => c.texto).join(" · ")}`
                : traduzir("Não aparece no menu", idioma)}
            </p>
          )}
        </div>
        {temInterruptor && recurso.ligaAqui && podeLigarAqui ? (
          <InterruptorDaFuncao
            funcao={recurso.ligaAqui}
            nome={nome}
            ligado={estado === "ligado"}
            idioma={idioma}
            redesign
          />
        ) : temInterruptor ? (
          <button
            type="button"
            role="switch"
            aria-checked={estado === "ligado"}
            aria-disabled="true"
            aria-label={`${nome}: ${rotuloDoEstado}`}
            tabIndex={-1}
            data-rd-ajustes="interruptor"
          >
            <span />
          </button>
        ) : (
          <span data-rd-ajustes="pilula">{rotuloDoEstado}</span>
        )}
      </div>
      <div data-rd-ajustes="acoes-cfg">
        <span>
          {traduzir(ROTULO_DE_QUEM_DECIDE[recurso.quemDecide], idioma)} ·{" "}
          {traduzir(ROTULO_DO_PADRAO[recurso.padrao], idioma)}
        </span>
        {ajustar && (
          <Button asChild size="sm" variant="outline">
            <Link href={ajustar} aria-label={`${traduzir("Ajustar", idioma)}: ${nome}`}>
              {traduzir("Ajustar", idioma)}
            </Link>
          </Button>
        )}
      </div>
    </li>
  );
}
