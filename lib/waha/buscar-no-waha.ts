/**
 * `fetch` para o WAHA que leva a chave, sem levá-la para outro servidor.
 *
 * O `fetch` padrão segue o redirecionamento e reenvia o `X-Api-Key` a quem ele
 * apontar. Aqui só se segue o desvio que continua no próprio WAHA (inclusive a
 * instalação que sobe de http para https no mesmo nome); qualquer outro volta
 * como a resposta 3xx que é, e quem chama já trata `!res.ok`.
 *
 * O `fetch` padrão também troca o POST por um GET sem corpo em 301, 302 e 303.
 * Num envio isso devolve 200 sem a mensagem ter saído, então o desvio não é seguido.
 */
const MAXIMO_DE_SALTOS = 3;

/** A mesma origem, ou o mesmo nome subindo de http para https nas portas padrão. */
export function ehOProprioWaha(alvo: URL, base: URL): boolean {
  if (alvo.origin === base.origin) return true;
  return (
    base.protocol === "http:" &&
    alvo.protocol === "https:" &&
    alvo.hostname === base.hostname &&
    base.port === "" &&
    alvo.port === ""
  );
}

export async function buscarNoWaha(url: string | URL, init: RequestInit): Promise<Response> {
  const pedido: RequestInit = { ...init, redirect: "manual" };
  const metodo = (init.method ?? "GET").toUpperCase();
  let res = await fetch(url, pedido);
  let atual: URL | null = null;
  for (let salto = 0; salto < MAXIMO_DE_SALTOS; salto += 1) {
    const desvio = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!desvio) break;
    atual ??= new URL(url);
    if (!URL.canParse(desvio, atual)) break;
    const alvo: URL = new URL(desvio, atual);
    if (!ehOProprioWaha(alvo, atual)) break;
    const viraGet = res.status === 303 || (res.status < 303 && metodo === "POST");
    if (viraGet && metodo !== "GET" && metodo !== "HEAD") break;
    await res.body?.cancel().catch(() => undefined);
    atual = alvo;
    res = await fetch(alvo, pedido);
  }
  return res;
}
