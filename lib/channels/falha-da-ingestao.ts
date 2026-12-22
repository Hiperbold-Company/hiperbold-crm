/**
 * O que a rota faz quando a ingestão LANÇA: pedir a reentrega, ou aceitar e registrar.
 *
 * A régua (qual erro do banco passa sozinho) é uma só para todos os canais e mora ao lado da
 * ingestão que a criou; a rota não pode nomear aquele canal, então pergunta aqui.
 */
import { FalhaPermanenteDeIngestao } from "@/lib/waha/falha-transitoria";

/** Para quem lança de fora dos canais (a resposta da equipe a um caso) sem nomear um deles. */
export { lancarFalhaDeIngestao, type ErroDoBanco } from "@/lib/waha/falha-transitoria";

/**
 * O mesmo corpo falharia sempre: reentregar não adianta. Todo o resto, inclusive erro que
 * ninguém previu, é tratado como passageiro — reentregar custa um `duplicate`; desistir, a mensagem.
 */
export function ehFalhaDefinitiva(err: unknown): boolean {
  return err instanceof FalhaPermanenteDeIngestao;
}
