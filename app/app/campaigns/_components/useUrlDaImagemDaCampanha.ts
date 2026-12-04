"use client";
/**
 * A URL assinada da imagem LIGADA à campanha (`GET /api/v1/campaigns/:id/media`,
 * sem `path`), para a prévia do detalhe. Sem imagem, nem pergunta.
 *
 * O link vale 300 s (`VALIDADE_DA_PREVIA_S` na rota): renova a cada 240 s, antes
 * de vencer, para a tela aberta não ficar com a imagem quebrada. Falhar não é
 * alarme — a prévia segue sem a imagem.
 */
import { useEffect, useState } from "react";

/** Renova antes dos 300 s de validade do link. */
export const RENOVAR_A_URL_A_CADA_MS = 240_000;

export function useUrlDaImagemDaCampanha(campanhaId: string, caminho: string | null | undefined): string | null {
  const [assinada, setAssinada] = useState<{ caminho: string; url: string } | null>(null);

  useEffect(() => {
    if (!caminho) return;
    let vivo = true;
    const buscar = async () => {
      try {
        const res = await fetch(`/api/v1/campaigns/${campanhaId}/media`);
        if (!res.ok) return;
        const corpo = (await res.json()) as { data?: { url?: string } };
        if (vivo && corpo.data?.url) setAssinada({ caminho, url: corpo.data.url });
      } catch {
        // Sem miniatura a prévia segue só com o texto.
      }
    };
    void buscar();
    const renovacao = setInterval(() => void buscar(), RENOVAR_A_URL_A_CADA_MS);
    return () => {
      vivo = false;
      clearInterval(renovacao);
    };
  }, [campanhaId, caminho]);

  return caminho && assinada?.caminho === caminho ? assinada.url : null;
}
