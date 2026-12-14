import "server-only";

import { buscarNoDestinoDoFeed, conferirDestinoDoFeed, type RedeDoFeed } from "@/lib/catalogo/rede-do-feed";

/**
 * BUSCAR O FEED DA REVENDA — de dentro da rede, com a URL escolhida por alguém.
 *
 * ─── A URL é entrada de fora e o `fetch` é de DENTRO ────────────────────────
 *
 * Quem cadastra a fonte é o dono da loja, e o servidor vai buscar esse endereço
 * a cada rodada. Sem guarda, "https://minha-loja.example/estoque.json" pode ser
 * `http://169.254.169.254/latest/meta-data/iam/security-credentials/` — o
 * endereço de metadados da instância, que entrega credencial de nuvem a quem
 * pedir. A guarda e a conexão são as MESMAS do webhook de saída
 * (`lib/catalogo/rede-do-feed.ts`): https sempre, o IP RESOLVIDO julgado e a
 * conexão aberta nesse IP, sem segunda resolução de DNS. Não é
 * `assertUrlDeMidiaSegura`: aquela abre uma exceção para a URL assinada do
 * próprio Storage, que existe para o gateway de mídia e não tem por que valer
 * para um feed que alguém cadastra.
 *
 * Redirecionamento é seguido À MÃO, uma casa por vez, com a guarda rodando de
 * novo em cada `Location` — `redirect: "follow"` deixaria o salto para o
 * endereço interno acontecer DEPOIS da conferência.
 *
 * ─── O teto de bytes não é decoração ────────────────────────────────────────
 *
 * `content-length` é opcional: uma origem em `chunked` mandaria o que quisesse
 * durante todo o prazo, e o processo que serve o CRM é o mesmo que atende as
 * conversas. A leitura para no teto e o feed é recusado — catálogo grande
 * demais é erro de configuração, não motivo para derrubar a instância.
 */

/** O teto do feed: 8 MB é folgado para 100 mil itens de loja de bairro. */
export const TETO_DO_FEED_BYTES = 8 * 1024 * 1024;

/**
 * O prazo da busca INTEIRA — saltos e corpo juntos. Um prazo por salto deixaria
 * um feed com 3 redirecionamentos lentos prender a rota e o cron por 80 s.
 */
const PRAZO_MS = 20_000;

/** Quantos saltos ainda são "o mesmo link" (http→https, CDN da revenda). */
const MAXIMO_DE_SALTOS = 3;

export type LeituraDoFeedRemoto = { ok: true; texto: string } | { ok: false; motivo: string };

export interface OpcoesDaBuscaDoFeed {
  /** O orçamento de quem chama (a rodada inteira); soma-se ao prazo próprio da busca. */
  sinal?: AbortSignal;
  /** Teste: troca a resolução e a rede. */
  rede?: RedeDoFeed;
}

/**
 * Lê aos poucos e PARA ao passar do teto — `null` quando passou.
 * Mesmo desenho de `lerAteOTeto` (lib/catalogo/fotos-por-url.ts).
 */
async function lerAteOTeto(resposta: Response): Promise<string | null> {
  const leitor = resposta.body?.getReader();
  if (!leitor) return "";
  const decodificador = new TextDecoder();
  let recebido = 0;
  let texto = "";
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    recebido += value.byteLength;
    if (recebido > TETO_DO_FEED_BYTES) {
      await leitor.cancel().catch(() => undefined);
      return null;
    }
    texto += decodificador.decode(value, { stream: true });
  }
  return texto + decodificador.decode();
}

/**
 * O texto do feed, ou o motivo da recusa. Nunca lança: quem chama decide o que
 * fazer com a falha (a rota responde 422; o cron registra e vai para a próxima
 * fonte).
 */
export async function buscarFeedDaUrl(
  url: string,
  opcoes: OpcoesDaBuscaDoFeed = {},
): Promise<LeituraDoFeedRemoto> {
  let destino = url;
  const proprio = AbortSignal.timeout(PRAZO_MS);
  const prazo = opcoes.sinal ? AbortSignal.any([proprio, opcoes.sinal]) : proprio;
  for (let salto = 0; salto <= MAXIMO_DE_SALTOS; salto += 1) {
    let enderecos: string[];
    try {
      enderecos = await conferirDestinoDoFeed(destino, opcoes.rede);
    } catch {
      return {
        ok: false,
        motivo: "o endereço do feed não é permitido — use uma URL https pública",
      };
    }

    let resposta: Response;
    try {
      resposta = await buscarNoDestinoDoFeed(
        destino,
        {
          method: "GET",
          signal: prazo,
          headers: { accept: "application/json, application/xml, text/xml, application/rss+xml, application/atom+xml, text/csv;q=0.9, */*;q=0.5" },
        },
        enderecos,
        opcoes.rede,
      );
    } catch (erro) {
      const detalhe = erro instanceof Error ? erro.message : String(erro);
      return { ok: false, motivo: `não foi possível buscar o feed (${detalhe.slice(0, 200)})` };
    }

    // O salto é conferido no PRÓXIMO giro do laço, com a guarda rodando antes
    // de qualquer requisição ao endereço novo.
    if (resposta.status >= 300 && resposta.status < 400) {
      const local = resposta.headers.get("location");
      await resposta.body?.cancel().catch(() => undefined);
      if (!local) return { ok: false, motivo: `a origem respondeu ${resposta.status} sem destino` };
      // `new URL` lança com `Location` torto: a promessa "nunca lança" vale aqui também.
      try {
        destino = new URL(local, destino).toString();
      } catch {
        return { ok: false, motivo: "a origem redirecionou para um endereço inválido" };
      }
      continue;
    }

    if (!resposta.ok) {
      return { ok: false, motivo: `a origem respondeu ${resposta.status}` };
    }

    let texto: string | null;
    try {
      texto = await lerAteOTeto(resposta);
    } catch (erro) {
      // O prazo também vale para o corpo: origem que manda devagar é abortada aqui.
      const detalhe = erro instanceof Error ? erro.message : String(erro);
      return { ok: false, motivo: `não foi possível ler o feed (${detalhe.slice(0, 200)})` };
    }
    if (texto === null) {
      return {
        ok: false,
        motivo: `o feed passa de ${Math.round(TETO_DO_FEED_BYTES / 1024 / 1024)} MB`,
      };
    }
    // Página de erro em HTML responderia 200 e um JSON/XML inválido depois: recusar
    // aqui dá a mensagem certa em vez de "feed vazio" — e "feed vazio" DESATIVA
    // o catálogo inteiro. XML válido (`<?xml`, `<rss`, `<feed`) passa normalmente.
    if (/^\s*(?:<!doctype\s+html\b|<html\b|<head\b|<body\b)/i.test(texto)) {
      return { ok: false, motivo: "a origem respondeu uma página HTML, não um feed" };
    }
    if (texto.trim() === "") return { ok: false, motivo: "a origem respondeu um feed vazio" };
    return { ok: true, texto };
  }
  return { ok: false, motivo: "o feed redirecionou vezes demais" };
}
