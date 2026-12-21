"use client";
import { useCallback, useEffect, useState } from "react";

import { chaveDosGanhosEPerdidos } from "@/lib/kanban/ganhos-e-perdidos";

interface Estado {
  chave: string | null;
  exibir: boolean;
  /** Clique dado antes de a pessoa ser conhecida, à espera da chave para gravar. */
  cliqueSemChave: boolean;
}

function gravar(chave: string, exibir: boolean): void {
  try {
    if (exibir) window.localStorage.setItem(chave, "exibir");
    else window.localStorage.removeItem(chave);
  } catch {
    // gravar é o ideal, não o requisito.
  }
}

/**
 * Se o quadro mostra as colunas de Ganho e Perdido — escolha de QUEM OLHA,
 * por pessoa e por funil, guardada no navegador (o mesmo molde da densidade e
 * da cor na coluna: sem migration e sem rota).
 *
 * O padrão é ESCONDER (decisão do dono do produto, 21/12/2026): é o que tira da
 * leitura do quadro o histórico do funil. Ver `lib/kanban/ganhos-e-perdidos.ts`.
 *
 * `pronto` só fica `true` depois de ler o navegador. Quem busca o quadro espera
 * por ele: sem isso, quem escolheu "exibir" pagaria duas leituras ao abrir o
 * funil (a escondida, e logo depois a completa). Ler `localStorage` no
 * inicializador daria HTML diferente do hidratado.
 *
 * Sem pessoa ou sem funil não há chave, e `pronto` é `false`: não se sabe ainda a
 * escolha. Quem chama é a página do funil, dentro do `AuthProvider`, onde a pessoa
 * sempre chega. O clique dado nesse intervalo é guardado e vale quando ela chega.
 */
export function useGanhosEPerdidosNoQuadro(
  userId: string | null | undefined,
  pipelineId: string | null,
): { exibir: boolean; pronto: boolean; alternar: () => void } {
  const chave = userId && pipelineId ? chaveDosGanhosEPerdidos(userId, pipelineId) : null;
  const [estado, setEstado] = useState<Estado>({ chave: null, exibir: false, cliqueSemChave: false });

  useEffect(() => {
    let exibir = false;
    if (chave) {
      try {
        exibir = window.localStorage.getItem(chave) === "exibir";
      } catch {
        // `localStorage` bloqueado: fica o padrão (escondido), e o quadro abre.
      }
    }
    setEstado((atual) => {
      if (!atual.cliqueSemChave) return { chave, exibir, cliqueSemChave: false };
      if (chave) gravar(chave, atual.exibir);
      return { chave, exibir: atual.exibir, cliqueSemChave: !chave };
    });
  }, [chave]);

  const alternar = useCallback(() => {
    setEstado((atual) => {
      const exibir = !atual.exibir;
      if (atual.chave) gravar(atual.chave, exibir);
      return { ...atual, exibir, cliqueSemChave: atual.chave === null };
    });
  }, []);

  return { exibir: estado.exibir, pronto: chave !== null && estado.chave === chave, alternar };
}
