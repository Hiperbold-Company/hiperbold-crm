/**
 * IMAGEM DO CABEÇALHO DE UM MODELO: A META QUER O HANDLE DO UPLOAD, NÃO UM LINK.
 *
 * ─── O defeito (medido na produção em 10/12/2026) ──────────────────────────
 *
 * A tela sobe a imagem para o NOSSO bucket privado (`whatsapp-media`, em
 * `{org}/templates/{arquivo}`) e põe o link assinado em
 * `components[].example.header_handle[0]`. A Meta não baixa link nesse campo:
 * ela exige o identificador devolvido pela Resumable Upload API
 * (`POST /{app_id}/uploads` e depois `POST /{upload_id}` com os bytes). Todo
 * modelo com imagem criado pelo CRM no canal oficial direto era recusado.
 *
 * ─── O que este módulo faz ─────────────────────────────────────────────────
 *
 * Antes de criar ou editar o modelo, troca o link pelo handle: lê o arquivo e o
 * sobe para a Meta com o token da própria sessão. O link vem do CORPO do pedido,
 * então só dois destinos são lidos, e nenhum deles busca uma URL qualquer:
 *
 *   1. o nosso storage, da MESMA organização — baixado pelo CAMINHO, pelo
 *      cliente admin, nunca buscando o link na rede;
 *   2. o CDN da própria Meta (`*.whatsapp.net`, `*.fbcdn.net`), só em https,
 *      sem seguir redirecionamento e sem o token — é o link que aparece ao
 *      editar um modelo sincronizado da Meta.
 *
 * Qualquer outro link é recusado (`meta_modelo_imagem_recusada`) antes de
 * qualquer chamada de rede ou de storage.
 *
 * Só IMAGE está no escopo: vídeo e documento passam como vieram.
 */
import { ErroDeModelosDaGraph, erroDaGraph, lerJson } from "../templates-graph";

const BUCKET = "whatsapp-media";
const TIPOS = new Set(["image/jpeg", "image/png"]);
const TAMANHO_MAX = 5 * 1024 * 1024;
const ROTULO = "meta_template_upload";
/** Uma Meta lenta não pode segurar a requisição (nem o worker) sem fim. */
const PRAZO_MS = 20_000;

/** O que as três etapas do upload devolvem. */
interface RespostaDaGraph {
  id?: string;
  h?: string;
  error?: { message?: string; code?: number | string; type?: string };
}

export interface ArquivoDoCabecalho {
  bytes: Uint8Array<ArrayBuffer>;
  tipo: string;
}

export interface PrepararCabecalho {
  components: unknown[];
  organizationId: string;
  /** Token da sessão oficial. Nunca vai para o CDN nem para o log. */
  token: string;
  /** Base da Graph, com a versão e sem barra final. */
  base: string;
  /** Origem dos links assinados que o nosso storage gera. */
  supabaseUrl: string;
  /** Lê um arquivo do bucket `whatsapp-media` pelo caminho. */
  baixar: (caminho: string) => Promise<ArquivoDoCabecalho>;
  fetchImpl?: typeof fetch;
}

function recusa(motivo: string): Error {
  return new Error(`meta_modelo_imagem_recusada: ${motivo}`);
}

/**
 * O caminho no bucket quando o link é um link nosso, da MESMA organização, para
 * a pasta de modelos; `null` em qualquer outro caso.
 *
 * O `pathname` do `URL` já vem normalizado (`..` e `%2e%2e` colapsados), e é ele
 * que se valida — por isso um `templates/../../outra-org/x.jpg` sai daqui com a
 * organização errada e é recusado.
 */
export function caminhoNoNossoStorage(
  url: string,
  organizationId: string,
  supabaseUrl: string,
): string | null {
  let u: URL;
  let nosso: URL;
  try {
    u = new URL(url);
    nosso = new URL(supabaseUrl);
  } catch {
    return null;
  }
  if (u.origin !== nosso.origin) return null;

  const partes = u.pathname.split("/");
  // ["", "storage", "v1", "object", "sign", "whatsapp-media", org, "templates", arquivo]
  if (partes.length !== 9) return null;
  const [vazio, storage, v1, object, modo, bucket, org, pasta, arquivoBruto] = partes;
  if (vazio !== "" || storage !== "storage" || v1 !== "v1" || object !== "object") return null;
  if (modo !== "sign" && modo !== "public" && modo !== "authenticated") return null;
  if (bucket !== BUCKET || pasta !== "templates") return null;
  if (!organizationId || org !== organizationId) return null;

  let arquivo: string;
  try {
    arquivo = decodeURIComponent(arquivoBruto ?? "");
  } catch {
    return null;
  }
  // Só a forma que a rota de upload gera (`{uuid}.{jpg|png}`): lista de PERMITIDO,
  // e não de proibido — um `%252e%252e%252f` decodificado uma vez passaria por
  // qualquer lista de proibidos e chegaria ao storage com `%2e%2e%2f` no nome.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png)$/i.test(arquivo)) return null;

  return `${organizationId}/templates/${arquivo}`;
}

/** Host do CDN da Meta, em https — o que um modelo sincronizado traz. */
function ehCdnDaMeta(u: URL): boolean {
  if (u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  return ["whatsapp.net", "fbcdn.net"].some((d) => host === d || host.endsWith(`.${d}`));
}

async function baixarDoCdnDaMeta(url: string, fetchImpl: typeof fetch): Promise<ArquivoDoCabecalho> {
  const res = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(PRAZO_MS) });
  if (!res.ok) throw recusa(`o CDN da Meta respondeu ${res.status} ao buscar a imagem.`);
  const declarado = Number(res.headers.get("content-length") ?? "0");
  if (declarado > TAMANHO_MAX) throw recusa("a imagem passa de 5 MB.");
  const tipo = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!TIPOS.has(tipo)) throw recusa("a imagem precisa ser JPG ou PNG.");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > TAMANHO_MAX) throw recusa("a imagem passa de 5 MB.");
  return { bytes, tipo };
}

/** Nome do arquivo para a sessão de upload; só informativo para a Meta. */
function nomeDoArquivo(url: string, tipo: string): string {
  try {
    const ultimo = new URL(url).pathname.split("/").pop() ?? "";
    if (/^[\w.-]{1,100}$/.test(ultimo)) return ultimo;
  } catch {
    // cai no nome padrão
  }
  return tipo === "image/png" ? "cabecalho.png" : "cabecalho.jpg";
}

/**
 * Resumable Upload API: `GET /app` (o app do token) → `POST /{app}/uploads`
 * (abre a sessão) → `POST /{upload_id}` com os bytes → `{ h }`.
 */
async function subirParaMeta(
  arquivo: ArquivoDoCabecalho,
  nome: string,
  token: string,
  base: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const resApp = await fetchImpl(`${base}/app`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(PRAZO_MS),
  });
  const app = (await lerJson(resApp)) as RespostaDaGraph | null;
  if (!resApp.ok || app?.error) throw erroDaGraph(ROTULO, resApp, app, "app_failed");
  if (!app?.id) throw new ErroDeModelosDaGraph(`${ROTULO}_app_failed: a Meta não devolveu o app do token.`, resApp.status, null);

  const qs = new URLSearchParams({
    file_name: nome,
    file_length: String(arquivo.bytes.byteLength),
    file_type: arquivo.tipo,
  });
  const resSessao = await fetchImpl(`${base}/${encodeURIComponent(app.id)}/uploads?${qs.toString()}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(PRAZO_MS),
  });
  const sessao = (await lerJson(resSessao)) as RespostaDaGraph | null;
  if (!resSessao.ok || sessao?.error) throw erroDaGraph(ROTULO, resSessao, sessao, "session_failed");
  if (!sessao?.id) {
    throw new ErroDeModelosDaGraph(`${ROTULO}_session_failed: a Meta não abriu a sessão de upload.`, resSessao.status, null);
  }

  // O id vem como `upload:…` e vai literal no caminho: é o formato que a Meta documenta.
  const resEnvio = await fetchImpl(`${base}/${sessao.id}`, {
    method: "POST",
    headers: { Authorization: `OAuth ${token}`, file_offset: "0" },
    body: arquivo.bytes,
    signal: AbortSignal.timeout(PRAZO_MS),
  });
  const envio = (await lerJson(resEnvio)) as RespostaDaGraph | null;
  if (!resEnvio.ok || envio?.error) throw erroDaGraph(ROTULO, resEnvio, envio, "upload_failed");
  if (!envio?.h) throw new ErroDeModelosDaGraph(`${ROTULO}_upload_failed: a Meta não devolveu o handle.`, resEnvio.status, null);
  return envio.h;
}

type Componente = { type?: unknown; format?: unknown; example?: { header_handle?: unknown } };

function linkDoCabecalhoDeImagem(c: unknown): string | null {
  if (!c || typeof c !== "object") return null;
  const comp = c as Componente;
  if (typeof comp.type !== "string" || comp.type.toUpperCase() !== "HEADER") return null;
  if (typeof comp.format !== "string" || comp.format.toUpperCase() !== "IMAGE") return null;
  const handles = comp.example?.header_handle;
  const primeiro = Array.isArray(handles) ? handles[0] : undefined;
  if (typeof primeiro !== "string") return null;
  return /^https?:\/\//i.test(primeiro) ? primeiro : null;
}

/**
 * Devolve uma cópia de `components` com o link da imagem do cabeçalho trocado
 * pelo handle da Meta. Sem cabeçalho de imagem com link, nada sai para a rede.
 */
export async function prepararCabecalhoParaMeta(p: PrepararCabecalho): Promise<unknown[]> {
  const fetchImpl = p.fetchImpl ?? fetch;
  const saida: unknown[] = [];

  for (const c of p.components) {
    const link = linkDoCabecalhoDeImagem(c);
    if (!link) {
      saida.push(c);
      continue;
    }

    let arquivo: ArquivoDoCabecalho;
    const caminho = caminhoNoNossoStorage(link, p.organizationId, p.supabaseUrl);
    if (caminho) {
      arquivo = await p.baixar(caminho);
    } else {
      let u: URL | null = null;
      try {
        u = new URL(link);
      } catch {
        u = null;
      }
      if (!u || !ehCdnDaMeta(u)) {
        // Sem o link na mensagem: ele pode carregar token de assinatura.
        throw recusa("a imagem do cabeçalho precisa ser enviada pela tela do modelo.");
      }
      arquivo = await baixarDoCdnDaMeta(link, fetchImpl);
    }

    if (!TIPOS.has(arquivo.tipo)) throw recusa("a imagem precisa ser JPG ou PNG.");
    if (arquivo.bytes.byteLength > TAMANHO_MAX) throw recusa("a imagem passa de 5 MB.");

    const h = await subirParaMeta(arquivo, nomeDoArquivo(link, arquivo.tipo), p.token, p.base, fetchImpl);
    const comp = c as Componente & Record<string, unknown>;
    saida.push({ ...comp, example: { ...(comp.example ?? {}), header_handle: [h] } });
  }

  return saida;
}
