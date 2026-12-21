"use client";
import { useCallback, useEffect, useState } from "react";

import { chaveDosGanhosEPerdidos } from "@/lib/kanban/ganhos-e-perdidos";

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
 */
export function useGanhosEPerdidosNoQuadro(
  userId: string | null | undefined,
  pipelineId: string | null,
): { exibir: boolean; pronto: boolean; alternar: () => void } {
  const chave = userId && pipelineId ? chaveDosGanhosEPerdidos(userId, pipelineId) : null;
  const [estado, setEstado] = useState<{ chave: string | null; exibir: boolean }>({
    chave: null,
    exibir: false,
  });

  useEffect(() => {
    let exibir = false;
    if (chave) {
      try {
        exibir = window.localStorage.getItem(chave) === "exibir";
      } catch {
        // `localStorage` bloqueado: fica o padrão (escondido), e o quadro abre.
      }
    }
    setEstado({ chave, exibir });
  }, [chave]);

  const alternar = useCallback(() => {
    setEstado((atual) => {
      const exibir = !atual.exibir;
      if (atual.chave) {
        try {
          if (exibir) window.localStorage.setItem(atual.chave, "exibir");
          else window.localStorage.removeItem(atual.chave);
        } catch {
          // gravar é o ideal, não o requisito.
        }
      }
      return { ...atual, exibir };
    });
  }, []);

  return { exibir: estado.exibir, pronto: estado.chave === chave, alternar };
}
