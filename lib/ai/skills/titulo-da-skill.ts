/** Nome e descrição legíveis de uma skill na tela IA › Ações (redesign v49). Client-safe. */

/**
 * O nome legível de uma skill. Skill não tem título próprio — só o nome técnico (`objecao-preco`)
 * e a descrição —, então ele sai do nome: separadores viram espaço e a primeira letra, maiúscula.
 */
export function tituloDaSkill(nome: string): string {
  const texto = nome.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  return texto ? texto.charAt(0).toLocaleUpperCase("pt-BR") + texto.slice(1) : nome;
}

/** A primeira frase da descrição (até " — " ou o primeiro ponto), para caber numa linha. */
export function descricaoCurta(descricao: string): string {
  const texto = descricao.trim();
  const travessao = texto.indexOf(" — ");
  const ponto = texto.search(/\.(\s|$)/);
  const cortes = [travessao, ponto].filter((i) => i > 0);
  return cortes.length > 0 ? texto.slice(0, Math.min(...cortes)) : texto;
}
