/**
 * Dublê da função `fn_atualizar_setting_da_organizacao` (D-132) para testes de
 * rota/action que gravam UMA chave de `organizations.settings`.
 *
 * Reproduz o contrato da última definição do baseline: troca só o caminho
 * pedido (até 4 níveis), cria os pais que faltam, `null` remove a folha e
 * recusa atravessar valor que não é objeto. Devolve o número de linhas
 * (1 com a organização, 0 sem ela), como a RPC.
 */
export interface ChamadaDoSetting {
  p_org: string;
  p_caminho: string[];
  p_valor: unknown;
}

export function aplicarSetting(
  settings: Record<string, unknown>,
  caminho: string[],
  valor: unknown,
): Record<string, unknown> {
  const raiz = structuredClone(settings ?? {}) as Record<string, unknown>;
  if (valor === null || valor === undefined) {
    // `#-` do Postgres: caminho ausente não cria nada.
    let pai: unknown = raiz;
    for (const chave of caminho.slice(0, -1)) pai = (pai as Record<string, unknown> | undefined)?.[chave];
    if (pai && typeof pai === "object" && !Array.isArray(pai)) delete (pai as Record<string, unknown>)[caminho.at(-1)!];
    return raiz;
  }
  let atual = raiz;
  for (const chave of caminho.slice(0, -1)) {
    const prox = atual[chave];
    if (prox === undefined || prox === null) atual[chave] = {};
    else if (typeof prox !== "object" || Array.isArray(prox)) {
      throw new Error("setting_da_organizacao_caminho_atravessa_valor_que_nao_e_objeto");
    }
    atual = atual[chave] as Record<string, unknown>;
  }
  const folha = caminho[caminho.length - 1]!;
  if (valor === null || valor === undefined) delete atual[folha];
  else atual[folha] = structuredClone(valor);
  return raiz;
}

/** Argumentos de `fn_atualizar_settings_da_organizacao_em_lote` (1072). */
export interface ChamadaDoLote {
  p_org: string;
  p_pares: Array<{ caminho: string[]; valor: unknown }>;
}

/**
 * Dublê da função em lote: aplica os pares em ordem sobre uma cópia e só
 * devolve o resultado se TODOS passarem — um par inválido lança e o objeto de
 * quem chamou fica intacto, como o UPDATE único do banco. Par sem a chave
 * `valor` é recusado, como na função.
 */
export function aplicarLote(
  settings: Record<string, unknown>,
  pares: ChamadaDoLote["p_pares"],
): Record<string, unknown> {
  if (!Array.isArray(pares) || pares.length < 1 || pares.length > 32) {
    throw new Error("setting_da_organizacao_pares_invalidos");
  }
  let atual = structuredClone(settings ?? {}) as Record<string, unknown>;
  for (const par of pares) {
    if (!par || !Object.hasOwn(par, "valor") || !Array.isArray(par.caminho)) {
      throw new Error("setting_da_organizacao_pares_invalidos");
    }
    atual = aplicarSetting(atual, par.caminho, par.valor);
  }
  return atual;
}
