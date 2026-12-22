/**
 * AS MARCAS DE UMA MENSAGEM `queued` QUE AINDA NÃO SAIU.
 *
 * O envio grava a linha `queued`, chama o canal e só depois marca `sent`. Sem
 * marca nenhuma, a linha está em voo, ou saiu e não foi marcada: ninguém a
 * reenvia, porque envio em dobro é pior que não envio. Quem a deixa parada ANTES
 * do canal diz isso numa destas chaves de `metadata`:
 *
 * - `queued_reason`: canal caído ou sem credencial. O vigia do canal por QR e o
 *   replay do mesmo envio a levam;
 * - `adiado_sem_envio`: a agenda adiou o envio. Só o replay a leva, porque só ele
 *   confere a agenda de novo;
 * - `vetado_sem_envio`: o atendimento mudou de dono antes do canal. Ninguém leva.
 * `aguarda_janela_ate` não é marca de parada: acompanha a `queued_reason` e diz até
 * quando o vigia segura a linha porque o horário de envio do canal está fechado.
 *
 * TIRAR a marca num UPDATE condicionado a ela é a trava: quem tira envia, quem lê
 * zero linhas não.
 */
export const MARCA_DE_ESPERA = "queued_reason";
export const MARCA_DE_ADIAMENTO = "adiado_sem_envio";
export const MARCA_DE_VETO = "vetado_sem_envio";
export const MARCA_DE_JANELA = "aguarda_janela_ate";
/** A Central já tem o aviso desta linha: o de espera esquecida não a conta de novo. */
export const MARCA_DE_AVISO = "avisada_na_central";

/** Até quando (ms) a janela do canal segura a linha; 0 quando nada a segura. */
export function seguradaPelaJanelaAte(metadata: unknown): number {
  const ate = ((metadata ?? {}) as Record<string, unknown>)[MARCA_DE_JANELA];
  const ms = typeof ate === "string" ? Date.parse(ate) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/** A marca que um replay do mesmo envio pode levar, ou `null` quando não há. */
export function marcaQueOReplayLeva(metadata: unknown): string | null {
  const m = (metadata ?? {}) as Record<string, unknown>;
  if (m[MARCA_DE_ESPERA] != null) return MARCA_DE_ESPERA;
  if (m[MARCA_DE_ADIAMENTO] != null) return MARCA_DE_ADIAMENTO;
  return null;
}

/** O `metadata` sem marca nenhuma: o que a linha leva enquanto o envio está em voo. */
export function semMarcaDeEspera(metadata: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries((metadata ?? {}) as Record<string, unknown>).filter(
      ([k]) =>
        k !== MARCA_DE_ESPERA && k !== MARCA_DE_ADIAMENTO && k !== MARCA_DE_VETO && k !== MARCA_DE_JANELA && k !== MARCA_DE_AVISO,
    ),
  );
}

/** Parada e sem nada a avisar: volta pelo job dela, não era para sair, ou o aviso já foi aberto. */
export function esperaTemDono(metadata: unknown): boolean {
  const m = (metadata ?? {}) as Record<string, unknown>;
  return m[MARCA_DE_ESPERA] == null && (m[MARCA_DE_ADIAMENTO] != null || m[MARCA_DE_VETO] != null || m[MARCA_DE_AVISO] != null);
}
