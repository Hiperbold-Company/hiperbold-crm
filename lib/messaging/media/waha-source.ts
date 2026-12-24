/**
 * MediaSource do WAHA: baixa o binário hospedado pelo container WAHA.
 *
 * A URL anunciada no webhook NÃO é confiável nem correta: o HMAC é
 * best-effort (payload forjado é possível) e o WAHA anuncia seu endereço
 * INTERNO (ex.: localhost:3000 dentro do container, mapeado p/ 3030 no
 * host). Por isso o fetch é SEMPRE reconstruído sobre WAHA_API_BASE_URL,
 * aproveitando apenas path+query da URL anunciada — SSRF impossível por
 * construção (o host nunca vem do payload). A futura MetaMediaSource
 * implementa a mesma assinatura baixando via media_id + Graph API.
 *
 * O endereço da INSTALAÇÃO nunca é julgado (o WAHA mora na rede interna do
 * compose). O redirecionamento é: a chave só acompanha o próprio WAHA, e desvio
 * para qualquer outro servidor passa pela guarda de destino.
 */
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { lerComTeto } from "@/lib/messaging/media/ler-com-teto";
import {
  MAX_MEDIA_BYTES,
  MediaTooLargeError,
  type FetchedMedia,
} from "@/lib/messaging/media/types";

const FETCH_TIMEOUT_MS = 30_000;
const MAXIMO_DE_SALTOS = 3;

/** A mesma origem, ou o mesmo nome subindo de http para https nas portas padrão. */
function ehOProprioWaha(alvo: URL, base: URL): boolean {
  if (alvo.origin === base.origin) return true;
  return (
    base.protocol === "http:" &&
    alvo.protocol === "https:" &&
    alvo.hostname === base.hostname &&
    base.port === "" &&
    alvo.port === ""
  );
}

export async function fetchWahaMedia(
  mediaUrl: string,
  hintMime?: string | null,
): Promise<FetchedMedia> {
  const base = process.env.WAHA_API_BASE_URL;
  let url: URL;
  try {
    const advertised = new URL(mediaUrl);
    // Host/porta descartados: só path+query sobrevivem, resolvidos na base.
    url = new URL(advertised.pathname + advertised.search, base ?? "");
  } catch {
    throw new Error("waha_media_untrusted_host");
  }

  const apiKey = process.env.WAHA_API_KEY;
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const buscar = async (alvo: URL): Promise<Response> => {
    const proprio = ehOProprioWaha(alvo, url);
    if (!proprio) {
      assertSafeOutboundUrl(alvo.toString());
      await assertDestinoResolvidoSeguro(alvo.hostname);
    }
    return fetch(alvo.toString(), {
      headers: apiKey && proprio ? { "X-Api-Key": apiKey } : {},
      redirect: "manual",
      signal,
    });
  };
  let atual = url;
  let res = await buscar(atual);
  for (let salto = 0; salto < MAXIMO_DE_SALTOS; salto += 1) {
    const desvio = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!desvio) break;
    await res.body?.cancel().catch(() => undefined);
    atual = new URL(desvio, atual);
    res = await buscar(atual);
  }
  if (!res.ok) throw new Error(`waha_media_${res.status}`);

  // Em pedaços: `arrayBuffer()` lia a resposta inteira antes de olhar o tamanho.
  const buffer = await lerComTeto(res, MAX_MEDIA_BYTES);
  if (!buffer) throw new MediaTooLargeError();

  const mime = res.headers.get("content-type") || hintMime || "application/octet-stream";
  return { buffer, mime };
}
