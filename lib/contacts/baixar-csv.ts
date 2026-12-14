/**
 * Baixa o CSV de contatos no navegador: pede ao servidor (POST, porque a seleção pode
 * ter milhares de ids) e entrega o arquivo como download. O arquivo é montado NO SERVIDOR
 * (`app/api/v1/contacts/export`); aqui só se transporta.
 *
 * Erro da rota (papel insuficiente, teto, lista vazia) volta como `Error` com a mensagem
 * que ela escreveu — a tela a mostra como está.
 */
import type { CorpoDoFiltro } from "@/lib/contacts/filtros-url";
import { baixarArquivo } from "@/lib/http/baixar-arquivo";

/** `colunas`: as escolhidas no painel, nesta ordem; ausente = o arquivo de sempre. */
export type AlvoDaExportacao =
  | { ids: string[]; colunas?: string[] }
  | { filtro: CorpoDoFiltro; esperado?: number; colunas?: string[] };

export async function baixarCsvDeContatos(alvo: AlvoDaExportacao): Promise<{ linhas: number; arquivo: string }> {
  const res = await fetch("/api/v1/contacts/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(alvo),
  });
  if (!res.ok) {
    let mensagem = "Não foi possível exportar os contatos.";
    try {
      const corpo = (await res.json()) as { error?: { message?: string } };
      if (corpo.error?.message) mensagem = corpo.error.message;
    } catch {
      // corpo que não é JSON: fica a mensagem padrão
    }
    throw new Error(mensagem);
  }
  const blob = await res.blob();
  const arquivo =
    /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "contatos.csv";
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = arquivo;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // O download já foi entregue ao navegador; liberar o blob depois de um tick evita cortar o arquivo.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { linhas: Number(res.headers.get("X-Contatos-Exportados") ?? "0"), arquivo };
}

/**
 * O arquivo do conjunto FILTRADO (`GET /api/v1/contacts/export?…`, CSV ou vCard).
 *
 * Por `fetch`, e não `window.location.href`: o navegador que navega para a rota
 * baixa o arquivo, mas não deixa a tela ler o header `X-Export-Truncado` — e o
 * aviso de arquivo PARCIAL ficava só no sufixo `-parcial` do nome, que quase
 * ninguém lê. De quebra, a recusa (403, 429) vira toast em vez de JSON na tela.
 * `truncado` diz à tela que o teto da exportação cortou o arquivo.
 */
export async function baixarArquivoDoFiltro(
  query: string,
  nomePadrao: string,
): Promise<{ arquivo: string; truncado: boolean }> {
  const { arquivo, headers } = await baixarArquivo(`/api/v1/contacts/export?${query}`, undefined, nomePadrao);
  return { arquivo, truncado: headers.get("X-Export-Truncado") === "true" };
}
