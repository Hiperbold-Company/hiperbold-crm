/**
 * A IMAGEM DA CAMPANHA NO STORAGE (migration 1091) — conferir o objeto antes de
 * ligá-lo à campanha, e tirar o que saiu.
 *
 * O PATCH não confia no tipo nem no tamanho que o corpo traz: lê os metadados
 * do objeto (tamanho, sem baixar), recusa o que passa do teto, e só então baixa
 * para conferir os BYTES (`detectarImagem`). O objeto é da pasta da campanha —
 * quem chama já conferiu `isCampaignMediaPathOwnedBy`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { BUCKET_DA_IMAGEM_DA_CAMPANHA, detectarImagem, TETO_DA_IMAGEM_BYTES, type MimeDaImagemDaCampanha } from "./imagem";

export type ConferenciaDaImagem =
  | { ok: true; mime: MimeDaImagemDaCampanha; tamanho: number }
  | { ok: false; motivo: "inexistente" | "tamanho" | "tipo" };

export async function conferirImagemNoStorage(
  admin: SupabaseClient,
  caminho: string,
): Promise<ConferenciaDaImagem> {
  const corte = caminho.lastIndexOf("/");
  const pasta = caminho.slice(0, corte);
  const nome = caminho.slice(corte + 1);
  const bucket = admin.storage.from(BUCKET_DA_IMAGEM_DA_CAMPANHA);

  const { data: lista, error: erroLista } = await bucket.list(pasta, { search: nome, limit: 10 });
  if (erroLista) throw new Error(`imagem da campanha: ${erroLista.message}`);
  const item = (lista ?? []).find((o) => o.name === nome);
  if (!item) return { ok: false, motivo: "inexistente" };
  const declarado = Number((item.metadata as { size?: number } | null)?.size ?? 0);
  if (declarado > TETO_DA_IMAGEM_BYTES) return { ok: false, motivo: "tamanho" };

  const { data: blob, error: erroDown } = await bucket.download(caminho);
  if (erroDown || !blob) return { ok: false, motivo: "inexistente" };
  if (blob.size === 0 || blob.size > TETO_DA_IMAGEM_BYTES) return { ok: false, motivo: "tamanho" };
  const mime = detectarImagem(new Uint8Array(await blob.arrayBuffer()));
  if (!mime) return { ok: false, motivo: "tipo" };
  return { ok: true, mime, tamanho: blob.size };
}

/**
 * Tira do Storage a imagem que a campanha deixou de usar. Falha só registra: o
 * arquivo que sobrar sai na poda (`fn_enfileirar_imagens_de_campanha_orfas`).
 */
export async function apagarImagemQueSaiu(
  admin: SupabaseClient,
  caminho: string,
  requestId: string,
): Promise<void> {
  try {
    const { error } = await admin.storage.from(BUCKET_DA_IMAGEM_DA_CAMPANHA).remove([caminho]);
    if (error) {
      logger.warn("[campanhas/imagem] remoção da imagem anterior falhou; a poda recolhe", {
        detalhe: error.message,
        requestId,
      });
    }
  } catch (err) {
    logger.warn("[campanhas/imagem] remoção da imagem anterior falhou; a poda recolhe", {
      detalhe: err instanceof Error ? err.message : String(err),
      requestId,
    });
  }
}
