/**
 * A imagem escolhida na CRIAÇÃO, depois que a campanha existe.
 *
 * A rota de upload precisa do id da campanha e, por contrato, NÃO grava na
 * campanha: quem liga é o PATCH. Por isso a criação faz, em ordem:
 * POST cria → POST /campaigns/{id}/media → PATCH com os quatro campos `media_*`.
 *
 * Com sucesso devolve também a imagem ligada (o assistente passa a editá-la como
 * imagem salva). Devolve `ok: false` em vez de lançar: a campanha JÁ foi criada, e quem chama
 * a leva para a edição com o aviso — nunca a perde por causa da imagem.
 */
import { apiClient } from "@/lib/api/client";

import type { ImagemDaCampanhaValor } from "./ImagemDaCampanha";

export async function ligarImagemNaCampanhaNova(
  campanhaId: string,
  arquivo: File,
): Promise<{ ok: boolean; imagem?: ImagemDaCampanhaValor }> {
  try {
    const corpo = new FormData();
    corpo.set("file", arquivo);
    const res = await fetch(`/api/v1/campaigns/${campanhaId}/media`, { method: "POST", body: corpo });
    const json = (await res.json().catch(() => null)) as { data?: ImagemDaCampanhaValor } | null;
    if (!res.ok || !json?.data) return { ok: false };
    const subida = json.data;
    await apiClient.patch(`/api/v1/campaigns/${campanhaId}`, {
      media_storage_path: subida.storage_path,
      media_mime: subida.mime,
      media_filename: subida.filename,
      media_size_bytes: subida.size_bytes,
    });
    return { ok: true, imagem: subida };
  } catch {
    return { ok: false };
  }
}
