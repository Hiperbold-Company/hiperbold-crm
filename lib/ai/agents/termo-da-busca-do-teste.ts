/**
 * O piso da busca do seletor "Contato cadastrado" (aba Teste do agente). Puro:
 * a tela e o servidor usam o MESMO, então a lista não pede ao banco o que o
 * servidor responderia vazio.
 *
 * Nome: 2 caracteres úteis (o piso da busca de contatos, #1835). Telefone
 * (só dígitos e pontuação de telefone): 4 dígitos.
 */
export function termoDaBuscaDoTesteVale(termo: string): boolean {
  const t = termo.trim();
  if (t.length < 2) return false;
  if (/^[\d\s()+\-.]+$/.test(t)) return t.replace(/\D/g, "").length >= 4;
  return true;
}
