/**
 * O piso da busca do seletor "Contato cadastrado" (aba Teste do agente). Puro:
 * a tela e o servidor usam o MESMO, então a lista não pede ao banco o que o
 * servidor responderia vazio.
 *
 * Nome: 2 caracteres úteis (o piso da busca de contatos, #1835). Telefone
 * (só dígitos e pontuação de telefone): 4 dígitos. E o termo tem de valer
 * a consulta pela régua da busca de contatos (`buscaValeConsulta`): `", ,"`,
 * `";;"` ou `"**"` viram "casa tudo" no banco e não podem sair daqui.
 */
import { buscaValeConsulta } from "@/lib/inbox/termo-de-busca";

export function termoDaBuscaDoTesteVale(termo: string): boolean {
  const t = termo.trim();
  if (t.length < 2 || !buscaValeConsulta(t)) return false;
  if (/^[\d\s()+\-.]+$/.test(t)) return t.replace(/\D/g, "").length >= 4;
  return true;
}
