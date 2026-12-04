import "server-only";

import { request as requisicaoHttps } from "node:https";

import { buscarNoEnderecoValidado } from "@/lib/ai/mcp-externo/fetch-seguro";
import { resolverDestinoSeguro } from "@/lib/automation/outbound-ip";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";

/**
 * A REDE DO CATÁLOGO POR FEED — a busca do feed e das fotos dele.
 *
 * A mesma conexão do webhook de saída (`call-webhook.ts`, D-168): `https` sempre (a URL é escolha
 * da organização, e o servidor do worker não define `NODE_ENV=production`), o nome resolvido UMA
 * vez, os IPs julgados, e a conexão aberta NESSES endereços (`buscarNoEnderecoValidado`), com o
 * nome só no SNI e no `Host`. Validar o nome e deixar o `fetch` resolver de novo abria a janela de
 * DNS rebinding: nome público na conferência, 169.254.169.254 na conexão.
 *
 * Um salto por chamada, sem seguir redirecionamento: quem chama confere o `Location` e chama de
 * novo, e a guarda roda outra vez no endereço novo.
 */

export interface RedeDoFeed {
  /** Teste: troca a resolução do nome. Padrão: `resolverDestinoSeguro`. */
  resolverHost?: (host: string) => Promise<string[]>;
  /** Teste: troca a rede. Padrão: `buscarNoEnderecoValidado` com `node:https`. */
  buscar?: (url: string, init: RequestInit, enderecos: readonly string[]) => Promise<Response>;
}

/**
 * Esquema, host literal e IP resolvido. Devolve os endereços em que a conexão pode abrir; lança
 * (`unsafe_url:*`) quando o destino não é permitido.
 */
export async function conferirDestinoDoFeed(url: string, rede: RedeDoFeed = {}): Promise<string[]> {
  assertSafeOutboundUrl(url, { httpsSempre: true });
  const resolver = rede.resolverHost ?? resolverDestinoSeguro;
  return await resolver(new URL(url).hostname);
}

/** Um salto, conectando nos endereços que `conferirDestinoDoFeed` devolveu. */
export async function buscarNoDestinoDoFeed(
  url: string,
  init: RequestInit,
  enderecos: readonly string[],
  rede: RedeDoFeed = {},
): Promise<Response> {
  if (rede.buscar) return await rede.buscar(url, init, enderecos);
  return await buscarNoEnderecoValidado(url, init, enderecos, requisicaoHttps);
}
