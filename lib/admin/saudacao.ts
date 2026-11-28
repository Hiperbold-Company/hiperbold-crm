/**
 * Saudação do Painel da Plataforma. As frases são chaves do dicionário (`t()`).
 * A hora é a do NAVEGADOR de quem olha, lida depois da montagem: o servidor não
 * sabe o fuso da pessoa, e ler a hora no render do servidor desalinharia a
 * hidratação.
 */
export type SaudacaoDoDia = "Bom dia" | "Boa tarde" | "Boa noite";

export function saudacaoDaHora(hora: number): SaudacaoDoDia {
  if (hora >= 5 && hora < 12) return "Bom dia";
  if (hora >= 12 && hora < 18) return "Boa tarde";
  return "Boa noite";
}

/** O primeiro nome de "Nome Sobrenome"; vazio quando não há nome de verdade. */
export function primeiroNome(nome: string | null | undefined): string | null {
  const limpo = (nome ?? "").trim().split(/\s+/)[0];
  return limpo ? limpo : null;
}

/**
 * O nome de quem está logado, só da SESSÃO (`user_metadata`). Nunca cai no
 * e-mail: um endereço não é nome, e a saudação some em vez de dizer "Bom dia, joao@...".
 */
export function nomeDaSessao(metadata: Record<string, unknown> | null | undefined): string | null {
  const bruto = metadata?.full_name ?? metadata?.name;
  const nome = typeof bruto === "string" ? bruto.trim() : "";
  return nome.length > 0 ? nome : null;
}
