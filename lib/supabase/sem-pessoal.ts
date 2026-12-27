/**
 * O recorte de leitura do token de integração: contato marcado como pessoal está fora da operação, e token não o
 * alcança. O cliente de serviço entregue ao token (`createAdminClient({ semPessoal: true })`) acrescenta o filtro
 * a toda leitura destas tabelas. Adaptado do oficial (1.177).
 *
 * A lista é fechada: só GET e HEAD são recortados; escrita e RPC seguem intactas. `contato_pessoal` é campo
 * calculado do PostgREST (migration 1290). Tabela nova aqui precisa da função dela no banco, e rota nova que
 * aceite token em proposta, tarefa, demanda ou acompanhamento precisa trazer a tabela para cá.
 */
export const COLUNA_DA_MARCA_POR_TABELA: ReadonlyMap<string, "is_personal" | "contato_pessoal"> = new Map([
  ["contacts", "is_personal"],
  ["crm_leads", "contato_pessoal"],
  ["conversations", "contato_pessoal"],
]);

const TABELA_DO_ENDERECO = /^[^?#]*\/rest\/v1\/([^/?#]+)(?=[?#]|$)/;

function comRecorte(endereco: string): string {
  const coluna = COLUNA_DA_MARCA_POR_TABELA.get(TABELA_DO_ENDERECO.exec(endereco)?.[1] ?? "");
  if (!coluna) return endereco;
  return `${endereco}${endereco.includes("?") ? "&" : "?"}${coluna}=eq.false`;
}

/** Envolve o `fetch` de um cliente do Supabase com o recorte de leitura. */
export function fetchSemPessoal(fetchBase: typeof globalThis.fetch): typeof globalThis.fetch {
  return (input, init) => {
    const pedido = typeof input === "string" || input instanceof URL ? null : input;
    const metodo = (init?.method ?? pedido?.method ?? "GET").toUpperCase();
    if (metodo !== "GET" && metodo !== "HEAD") return fetchBase(input, init);
    // O SDK sempre passa string; o Request está aqui para nenhuma forma de entrada escapar.
    if (pedido) return fetchBase(new Request(comRecorte(pedido.url), pedido), init);
    return fetchBase(comRecorte(String(input)), init);
  };
}
