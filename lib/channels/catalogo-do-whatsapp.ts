import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchParaDestinoDaOrganizacao } from "@/lib/automation/destinos-internos-autorizados";
import { MAXIMO_DE_ITENS } from "@/lib/catalogo/feed";
import type { ProdutoDoWhatsApp } from "@/lib/catalogo/whatsapp-catalogo";
import { ARCHIVED_AT } from "@/lib/channels/archived";
import { CHANNEL_PROVIDER_UAZAPI } from "@/lib/channels/capabilities";
import { resolveUazapiCreds, type UazapiCredentials } from "@/lib/channels/uazapi/credentials";
import { logger } from "@/lib/logger";
import { lerComTeto } from "@/lib/messaging/media/ler-com-teto";

/**
 * LER O CATÁLOGO INTEIRO DE UM NÚMERO — tudo ou nada, e só leitura.
 *
 * A única chamada deste arquivo é `/business/catalog/list`. As irmãs que gravam (save, hide, show,
 * delete, collection) não são usadas pelo CRM: a loja cadastra no WhatsApp Business.
 *
 * Produto que falta na leitura é produto DESATIVADO no CRM. Por isso qualquer página que não veio
 * como esperado derruba a leitura inteira, com um motivo que quem cuida da loja entende.
 *
 * O token da conexão viaja só no header: nenhum motivo, log ou retorno leva o token, o endereço do
 * servidor ou o texto que ele respondeu.
 */

/** ~10 a 50 produtos por página; o WhatsApp Business limita o catálogo a poucas centenas. */
export const MAXIMO_DE_PAGINAS = 100;
const TETO_DA_PAGINA_BYTES = 8 * 1024 * 1024;
/** A leitura inteira: sem isto, muitas páginas no teto encheriam a memória do processo. */
export const TETO_DA_LEITURA_BYTES = 16 * 1024 * 1024;
const PRAZO_DA_PAGINA_MS = 30_000;

/** Os motivos de falha da leitura: frases inteiras, traduzidas por quem mostra. */
export const MOTIVO_DA_LEITURA = {
  semResposta: "não consegui ler o catálogo no WhatsApp agora — tente de novo em alguns minutos",
  desconectado: "este número está desconectado — reconecte em Conexões e tente de novo",
  formato: "o WhatsApp respondeu o catálogo num formato inesperado — nada foi alterado",
  grandeDemais: "o catálogo deste número é grande demais para ser lido — nada foi alterado",
  numeroMudou: "o número desta conexão mudou — confira e sincronize de novo em Produtos",
  confiraATroca: "este número é diferente do que está sincronizado — confira antes de sincronizar",
  incompleto: "a leitura do catálogo não terminou — nada foi alterado",
  semNumero: "esta conexão ainda não tem número de telefone — confira em Conexões",
  semConexao: "a conexão escolhida não existe mais — escolha outro número",
} as const;

export interface ConexaoDoCatalogo {
  id: string;
  status: string | null;
  phone_number: string | null;
  uazapi_instance_id: string;
}

/** A conexão desta empresa, não arquivada e por um canal que lê o catálogo — ou `null`. */
export async function conexaoQueLeCatalogo(
  admin: SupabaseClient,
  orgId: string,
  id: string,
): Promise<ConexaoDoCatalogo | null> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("id,status,phone_number,uazapi_instance_id")
    .eq("id", id)
    .eq("organization_id", orgId)
    .eq("provider", CHANNEL_PROVIDER_UAZAPI)
    .is(ARCHIVED_AT, null)
    .maybeSingle();
  if (error) throw new Error(`catalogo_do_whatsapp_conexao: ${error.message}`);
  const linha = data as (Omit<ConexaoDoCatalogo, "uazapi_instance_id"> & { uazapi_instance_id: string | null }) | null;
  return linha?.uazapi_instance_id ? { ...linha, uazapi_instance_id: linha.uazapi_instance_id } : null;
}

export const credenciaisDoCatalogo = (admin: SupabaseClient, orgId: string, conexao: ConexaoDoCatalogo) =>
  resolveUazapiCreds(admin, { organizationId: orgId, instanceId: conexao.uazapi_instance_id });

export type LeituraDoCatalogo = { ok: true; produtos: ProdutoDoWhatsApp[] } | { ok: false; motivo: string };

function produtoValido(valor: unknown): valor is ProdutoDoWhatsApp {
  if (valor === null || typeof valor !== "object" || Array.isArray(valor)) return false;
  // Id numérico já teria perdido dígitos no JSON (são 17): só string serve de chave.
  const id = (valor as { id?: unknown }).id;
  return typeof id === "string" && /^\S{1,60}$/.test(id);
}

export async function lerCatalogoDoWhatsApp(
  creds: UazapiCredentials,
  telefone: string,
  opcoes: { sinal?: AbortSignal; buscar?: typeof fetch } = {},
): Promise<LeituraDoCatalogo> {
  const numero = telefone.replace(/\D/g, "");
  if (numero.length < 8) return { ok: false, motivo: MOTIVO_DA_LEITURA.semNumero };
  const buscar = opcoes.buscar ?? fetchParaDestinoDaOrganizacao();

  const produtos: ProdutoDoWhatsApp[] = [];
  const paginasPedidas = new Set<string>();
  let after: string | undefined;
  let bytesLidos = 0;

  for (let pagina = 1; pagina <= MAXIMO_DE_PAGINAS; pagina += 1) {
    const prazo = AbortSignal.timeout(PRAZO_DA_PAGINA_MS);
    let corpo: Buffer | null;
    try {
      const res = await buscar(`${creds.baseUrl}/business/catalog/list`, {
        method: "POST",
        headers: { token: creds.token, accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ jid: `${numero}@s.whatsapp.net`, ...(after ? { after } : {}) }),
        signal: opcoes.sinal ? AbortSignal.any([prazo, opcoes.sinal]) : prazo,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        logger.warn("[catalogo-do-whatsapp] página recusada", { status: res.status, pagina });
        const motivo = res.status === 401 ? MOTIVO_DA_LEITURA.desconectado : MOTIVO_DA_LEITURA.semResposta;
        return { ok: false, motivo };
      }
      corpo = await lerComTeto(res, Math.min(TETO_DA_PAGINA_BYTES, TETO_DA_LEITURA_BYTES - bytesLidos));
    } catch (erro) {
      // Só o TIPO do erro: a mensagem da rede pode citar o endereço do servidor.
      logger.warn("[catalogo-do-whatsapp] página não veio", {
        erro: erro instanceof Error ? erro.name : "desconhecido",
        pagina,
      });
      return { ok: false, motivo: MOTIVO_DA_LEITURA.semResposta };
    }

    if (corpo === null) return { ok: false, motivo: MOTIVO_DA_LEITURA.grandeDemais };
    bytesLidos += corpo.byteLength;

    let json: unknown = null;
    try {
      json = JSON.parse(corpo.toString("utf8"));
    } catch {
      json = null;
    }
    const resposta = (json as { response?: { products?: unknown; next?: unknown } } | null)?.response;
    if (!Array.isArray(resposta?.products) || !resposta.products.every(produtoValido)) {
      return { ok: false, motivo: MOTIVO_DA_LEITURA.formato };
    }
    produtos.push(...resposta.products);
    if (produtos.length > MAXIMO_DE_ITENS) return { ok: false, motivo: MOTIVO_DA_LEITURA.grandeDemais };

    const proxima = resposta.next;
    if (proxima === undefined || proxima === null || proxima === "") return { ok: true, produtos };
    if (typeof proxima !== "string") return { ok: false, motivo: MOTIVO_DA_LEITURA.formato };
    // Página repetida giraria em círculo e deixaria produto de fora.
    if (paginasPedidas.has(proxima)) return { ok: false, motivo: MOTIVO_DA_LEITURA.incompleto };
    paginasPedidas.add(proxima);
    after = proxima;
  }
  return { ok: false, motivo: MOTIVO_DA_LEITURA.incompleto };
}
