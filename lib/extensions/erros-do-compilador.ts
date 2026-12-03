/**
 * Os códigos que o compilador de dados dos módulos (`fn_modulo_dados_compilar`) levanta
 * (`raise … message='modulo_…'`), com a frase de cada um.
 *
 * Ficam FORA de `SQL_ERRORS` de propósito: aquela tabela é vigiada por
 * `erros-do-banco.test.ts`, que exige prefixo `extension_` e a presença de cada código nas
 * migrations de extensão. Estes vêm de OUTRA função e de outra família; misturá-los obrigaria a
 * afrouxar a cerca. Todos são erro do PACOTE (o administrador corrige o pacote), por isso 422.
 * Módulo puro, sem cliente de banco.
 */
export const ERROS_DO_COMPILADOR: Readonly<Record<string, string>> = {
  modulo_nome_de_tabela_em_uso: "O pacote usa um nome de tabela que já pertence a outro módulo.",
  modulo_nome_de_tabela_longo_demais: "O pacote gera um nome de tabela longo demais para o banco.",
  modulo_tipo_de_campo_desconhecido: "O pacote declara um campo de um tipo que o sistema não conhece.",
  modulo_entidade_desconhecida: "O pacote se refere a uma entidade que ele não declara.",
  modulo_artefato_nao_encontrado: "O arquivo do pacote não foi encontrado. Instale a extensão de novo.",
  modulo_acao_ao_apagar_nao_suportada: "O pacote pede uma ação ao apagar que o sistema não suporta.",
};

const LIMITE_DO_DETALHE = 200;

/**
 * A frase para o código do compilador, com o `detail` (ou, sem ele, o `hint`) do banco quando
 * houver. Código fora da lista devolve `null`: quem chama segue o caminho de sempre (503).
 */
export function erroDoCompilador(erro: {
  message?: string;
  details?: string | null;
  detail?: string | null;
  hint?: string | null;
}): { message: string; status: 422 } | null {
  const base = erro.message ? ERROS_DO_COMPILADOR[erro.message] : undefined;
  if (!base) return null;
  const extra = (erro.details ?? erro.detail ?? erro.hint ?? "").trim().slice(0, LIMITE_DO_DETALHE);
  return { message: extra ? `${base} ${extra}` : base, status: 422 };
}
