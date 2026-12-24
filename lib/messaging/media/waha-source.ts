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
import { ehOProprioWaha } from "@/lib/waha/buscar-no-waha";

const FETCH_TIMEOUT_MS = 30_000;
const MAXIMO_DE_SALTOS = 3;

/** Único caminho em que o WAHA serve mídia; o resto da API dele não é arquivo. */
const CAMINHO_DOS_ARQUIVOS = "/api/files/";

/**
 * O arquivo anunciado, no endereço da instalação. Só caminho e query vêm de
 * fora, e são ATRIBUÍDOS à URL da base: resolver `//outro.host/p` com
 * `new URL(caminho, base)` trocava o servidor, e a chave ia junto.
 */
function enderecoDoArquivo(mediaUrl: string, raiz: URL): URL {
  const anunciada = new URL(mediaUrl);
  const prefixo = raiz.pathname.replace(/\/+$/, "");
  let caminho = anunciada.pathname.replace(/^[\\/]+/, "/");
  // Atrás de um subcaminho, o WAHA anuncia com ou sem ele.
  if (prefixo && caminho.startsWith(`${prefixo}/`)) caminho = caminho.slice(prefixo.length);
  const url = new URL(raiz);
  url.pathname = prefixo + caminho;
  url.search = anunciada.search;
  url.hash = "";
  // Conferido DEPOIS de atribuir, quando `..` já foi resolvido. Barra escondida
  // (`%2f`, `%5c`) poderia ser resolvida por um proxy no meio do caminho.
  if (
    url.origin !== raiz.origin ||
    !url.pathname.startsWith(prefixo + CAMINHO_DOS_ARQUIVOS) ||
    /%2f|%5c/i.test(url.pathname)
  ) {
    throw new Error("waha_media_untrusted_host");
  }
  return url;
}

export async function fetchWahaMedia(
  mediaUrl: string,
  hintMime?: string | null,
): Promise<FetchedMedia> {
  let raiz: URL;
  let url: URL;
  try {
    raiz = new URL(process.env.WAHA_API_BASE_URL ?? "");
    url = enderecoDoArquivo(mediaUrl, raiz);
  } catch {
    throw new Error("waha_media_untrusted_host");
  }

  const apiKey = process.env.WAHA_API_KEY;
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  // Saiu do WAHA, não volta: daí em diante quem escolhe o endereço é outro servidor.
  let saiu = false;
  const buscar = async (alvo: URL): Promise<Response> => {
    saiu ||= !ehOProprioWaha(alvo, raiz);
    if (saiu) {
      assertSafeOutboundUrl(alvo.toString());
      await assertDestinoResolvidoSeguro(alvo.hostname);
    }
    return fetch(alvo.toString(), {
      headers: apiKey && !saiu ? { "X-Api-Key": apiKey } : {},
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
