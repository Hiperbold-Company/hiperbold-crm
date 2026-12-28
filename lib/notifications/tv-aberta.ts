/**
 * Há um Modo TV do Desempenho aberto? O aviso leva o nome e a mensagem do cliente, e a TV
 * fica à vista de todos.
 *
 * Nesta aba, quem diz é o DOM. Nas outras do mesmo navegador, uma trava que a TV segura
 * enquanto existe: o navegador a solta sozinho se a aba fechar ou cair. O service worker
 * (`public/notify-sw.js`) lê a mesma trava — o nome lá é este.
 */
export const TRAVA_DA_TV = "modo-tv-aberto";

export function tvNestaAba(): boolean {
  return typeof document !== "undefined" && document.querySelector("[data-modo-tv]") !== null;
}

export async function tvNoNavegador(): Promise<boolean> {
  if (tvNestaAba()) return true;
  try {
    const { held } = await navigator.locks.query();
    return held?.some((t) => t.name === TRAVA_DA_TV) ?? false;
  } catch {
    // Navegador sem Web Locks: vale só esta aba.
    return false;
  }
}

/** Segura a trava até a função devolvida ser chamada. `shared`: duas TVs não esperam uma pela outra. */
export function marcarTvAberta(): () => void {
  let soltar = () => {};
  const ateSair = new Promise<void>((resolve) => {
    soltar = resolve;
  });
  try {
    void navigator.locks.request(TRAVA_DA_TV, { mode: "shared" }, () => ateSair).catch(() => undefined);
  } catch {
    // Sem Web Locks (http sem TLS, navegador antigo).
  }
  return () => soltar();
}
