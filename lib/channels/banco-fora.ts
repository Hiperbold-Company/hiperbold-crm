/**
 * O BANCO ESTÁ FORA, ou é esta linha que não entra?
 *
 * As retomadas param na terceira falha seguida para não martelar um banco que está voltando. A
 * régua da reentrega (`ehFalhaTransitoria`) é larga demais para isso: na dúvida ela diz "passageira",
 * e três linhas ruins de um cliente paravam a retomada de todos.
 */
import { FalhaTransitoriaDeIngestao } from "@/lib/waha/falha-transitoria";

/** Conexão, recurso, intervenção do operador e sistema (SQLSTATE), ou o PostgREST sem banco. */
const CODIGO = /^(08|53|57|58)[0-9A-Z]{3}$|^PGRST00\d$/;
const REDE = /fetch failed|network|timed? ?out|timeout|econn|socket|gateway|service unavailable|upstream/i;

export function ehBancoFora(err: unknown): boolean {
  if (err instanceof FalhaTransitoriaDeIngestao && err.codigo) return CODIGO.test(err.codigo);
  return err instanceof Error && REDE.test(err.message);
}
