/**
 * A pessoa tem verificação em 2 etapas? Só o FATO, nunca o segredo.
 *
 * O GoTrue devolve `factors` em cada usuário da API admin (listUsers e
 * getUserById): é daí que as listas de `/admin` leem, sem uma chamada por
 * pessoa. Conta só fator TOTP já VERIFICADO — um cadastro iniciado e nunca
 * confirmado (`unverified`) não protege a conta. Nada além de um booleano sai
 * daqui: nem id, nem nome do fator.
 */
export interface FatorLido {
  factor_type?: string | null;
  status?: string | null;
}

export function temTotpVerificado(fatores: ReadonlyArray<FatorLido> | null | undefined): boolean {
  return (fatores ?? []).some((f) => f.factor_type === "totp" && f.status === "verified");
}
