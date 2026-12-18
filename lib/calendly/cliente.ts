/**
 * A API do Calendly (https://api.calendly.com), com o token pessoal da empresa.
 *
 * Nunca loga o token nem o devolve em erro: a mensagem de falha leva só o
 * status HTTP. Timeout curto: quem chama está dentro de um clique.
 */
import { convidadoSchema, type ConvidadoDoCalendly } from "./payload";

const BASE = "https://api.calendly.com";
const TIMEOUT_MS = 10_000;
/** Teto da importação inicial. */
export const TETO_DA_IMPORTACAO = 50;
/** A importação traz só o que está perto: os próximos 60 dias. */
export const JANELA_DA_IMPORTACAO_DIAS = 60;

export class ErroDoCalendly extends Error {
  constructor(
    public readonly status: number,
    public readonly codigo: "token_invalido" | "ja_existe" | "falha",
  ) {
    super(`calendly_${codigo}_${status}`);
    this.name = "ErroDoCalendly";
  }
}

export type Buscar = typeof fetch;

async function chamar(
  token: string,
  metodo: "GET" | "POST" | "DELETE",
  caminho: string,
  corpo?: unknown,
  buscar: Buscar = fetch,
): Promise<unknown> {
  const url = caminho.startsWith("https://") ? caminho : `${BASE}${caminho}`;
  if (!url.startsWith(`${BASE}/`)) throw new ErroDoCalendly(0, "falha");
  const res = await buscar(url, {
    method: metodo,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 401 || res.status === 403) throw new ErroDoCalendly(res.status, "token_invalido");
  if (res.status === 409) throw new ErroDoCalendly(res.status, "ja_existe");
  if (!res.ok) throw new ErroDoCalendly(res.status, "falha");
  if (res.status === 204) return null;
  return res.json().catch(() => null);
}

export interface ContaDoCalendly {
  uri: string;
  organizacao: string;
  email: string | null;
  nome: string | null;
}

export async function contaDoToken(token: string, buscar?: Buscar): Promise<ContaDoCalendly> {
  const r = (await chamar(token, "GET", "/users/me", undefined, buscar)) as {
    resource?: { uri?: string; current_organization?: string; email?: string; name?: string };
  } | null;
  const u = r?.resource;
  if (!u?.uri || !u.current_organization) throw new ErroDoCalendly(200, "falha");
  return { uri: u.uri, organizacao: u.current_organization, email: u.email ?? null, nome: u.name ?? null };
}

export async function criarAssinatura(
  token: string,
  input: { url: string; organizacao: string; usuario: string; chave: string },
  buscar?: Buscar,
): Promise<string> {
  const r = (await chamar(
    token,
    "POST",
    "/webhook_subscriptions",
    {
      url: input.url,
      events: ["invitee.created", "invitee.canceled"],
      organization: input.organizacao,
      user: input.usuario,
      scope: "user",
      signing_key: input.chave,
    },
    buscar,
  )) as { resource?: { uri?: string } } | null;
  if (!r?.resource?.uri) throw new ErroDoCalendly(200, "falha");
  return r.resource.uri;
}

/** As assinaturas do usuário que apontam para a URL dada (para apagar a antiga). */
export async function assinaturasParaAUrl(
  token: string,
  input: { organizacao: string; usuario: string; url: string },
  buscar?: Buscar,
): Promise<string[]> {
  const q = new URLSearchParams({ organization: input.organizacao, user: input.usuario, scope: "user", count: "100" });
  const r = (await chamar(token, "GET", `/webhook_subscriptions?${q}`, undefined, buscar)) as {
    collection?: Array<{ uri?: string; callback_url?: string }>;
  } | null;
  return (r?.collection ?? []).filter((w) => w.callback_url === input.url && w.uri).map((w) => w.uri as string);
}

export async function apagarAssinatura(token: string, uri: string, buscar?: Buscar): Promise<void> {
  await chamar(token, "DELETE", uri, undefined, buscar);
}

/**
 * As reuniões futuras ativas, já no formato do convidado do webhook — o mesmo
 * que `processar` recebe. Para no teto de 50 convidados nos próximos 60 dias.
 */
export async function reunioesFuturas(
  token: string,
  usuario: string,
  agora: Date,
  buscar?: Buscar,
): Promise<ConvidadoDoCalendly[]> {
  const saida: ConvidadoDoCalendly[] = [];
  let pagina: string | null = null;
  do {
    const q = new URLSearchParams({
      user: usuario,
      status: "active",
      min_start_time: agora.toISOString(),
      max_start_time: new Date(agora.getTime() + JANELA_DA_IMPORTACAO_DIAS * 86_400_000).toISOString(),
      count: "100",
      sort: "start_time:asc",
    });
    if (pagina) q.set("page_token", pagina);
    const r = (await chamar(token, "GET", `/scheduled_events?${q}`, undefined, buscar)) as {
      collection?: Array<Record<string, unknown>>;
      pagination?: { next_page_token?: string | null };
    } | null;
    for (const evento of r?.collection ?? []) {
      if (saida.length >= TETO_DA_IMPORTACAO) break;
      const uri = typeof evento.uri === "string" ? evento.uri : null;
      if (!uri) continue;
      const conv = (await chamar(token, "GET", `${uri}/invitees?status=active&count=100`, undefined, buscar)) as {
        collection?: Array<Record<string, unknown>>;
      } | null;
      for (const c of conv?.collection ?? []) {
        if (saida.length >= TETO_DA_IMPORTACAO) break;
        const lido = convidadoSchema.safeParse({ ...c, scheduled_event: evento });
        if (lido.success) saida.push(lido.data);
      }
    }
    pagina = r?.pagination?.next_page_token ?? null;
  } while (pagina && saida.length < TETO_DA_IMPORTACAO);
  return saida;
}
