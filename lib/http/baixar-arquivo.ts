/**
 * Baixa um arquivo de uma rota da API SEM sair da página.
 *
 * `window.location.href = "/api/..."` só baixa quando a resposta é o arquivo:
 * num 403, 404 ou 422 o navegador NAVEGA para a rota e mostra o JSON cru do
 * erro no lugar da tela. Aqui a resposta é lida pelo `fetch`; com sucesso vira
 * download (blob + `<a download>`), com recusa vira `FalhaNoDownload` com a
 * frase que a rota mandou (já no idioma de quem pediu) — e quem chama mostra
 * um toast, com a página onde estava.
 *
 * Devolve os headers da resposta para quem precisa ler um aviso do servidor
 * (ex.: `X-Export-Truncado`).
 */
export class FalhaNoDownload extends Error {
  constructor(
    /** A frase de `error.message` da rota; `null` quando não veio (rede, HTML de proxy). */
    readonly mensagemDoServidor: string | null,
    readonly status: number | null,
  ) {
    super(mensagemDoServidor ?? "download_falhou");
    this.name = "FalhaNoDownload";
  }
}

export async function baixarArquivo(
  url: string,
  init: RequestInit | undefined,
  nomePadrao: string,
): Promise<{ arquivo: string; headers: Headers }> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin", ...init });
  } catch {
    throw new FalhaNoDownload(null, null);
  }
  if (!res.ok) {
    const corpo = (await res.json().catch(() => null)) as { error?: { message?: unknown } } | null;
    const mensagem = typeof corpo?.error?.message === "string" ? corpo.error.message : null;
    throw new FalhaNoDownload(mensagem, res.status);
  }
  const blob = await res.blob();
  const arquivo = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? nomePadrao;
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = arquivo;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // O download já foi entregue ao navegador; liberar o blob depois de um tick evita cortar o arquivo.
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
  return { arquivo, headers: res.headers };
}
