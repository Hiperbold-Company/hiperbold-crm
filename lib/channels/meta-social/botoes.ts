/**
 * Botões da resposta privada do Instagram (modelo de botões da Meta). PURO:
 * o schema, os tetos e o corpo que vai à Graph API.
 * https://developers.facebook.com/documentation/business-messaging/instagram-messaging/button-template
 *
 * A doc da resposta privada só mostra texto; que ela aceita o modelo de botões
 * é observado em produção (conta de terceiros), NÃO CONFIRMADO NA DOC. Por isso
 * a fila reenvia só o texto se a Meta recusar os botões (ver `fila.ts`).
 */
import { z } from "zod";

/** Botões da resposta privada: o modelo de botões da Meta aceita de 1 a 3. */
export const MAX_BOTOES_DA_RESPOSTA_PRIVADA = 3;
/** Título do botão (o Instagram corta depois de 20 caracteres). */
export const MAX_TITULO_DO_BOTAO_DA_RESPOSTA_PRIVADA = 20;
/** Texto do modelo de botões: "UTF-8-encoded text of up to 640 characters" (doc da Meta). */
export const MAX_TEXTO_COM_BOTOES = 640;

/**
 * Só https com host: nada de `javascript:`, `http:`, endereço sem esquema, usuário
 * embutido (`https://instagram.com@outro.tld`, que engana quem lê) nem caractere de
 * controle (o `new URL` os descartaria em silêncio e a string crua seguiria).
 */
export function urlDoBotaoValida(url: string): boolean {
  if (/[\u0000-\u001f\u007f\s]/.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.length > 0 && !u.username && !u.password;
  } catch {
    return false;
  }
}

const tituloDoBotao = z.string().trim().min(1).max(MAX_TITULO_DO_BOTAO_DA_RESPOSTA_PRIVADA);

/**
 * Um botão da resposta privada (modelo de botões da Meta):
 * - `resposta`: o toque volta como mensagem da pessoa com o título (postback);
 * - `link`: abre o endereço (https) e não gera mensagem de volta.
 */
export const botaoDaRespostaPrivadaSchema = z.discriminatedUnion("tipo", [
  z.strictObject({ tipo: z.literal("resposta"), titulo: tituloDoBotao }),
  z.strictObject({
    tipo: z.literal("link"),
    titulo: tituloDoBotao,
    url: z
      .string()
      .trim()
      .max(2000)
      .refine(urlDoBotaoValida, { message: "url_do_botao_invalida" })
      // Grava e envia a forma normalizada — o que foi validado é o que sai.
      .transform((u) => new URL(u).href),
  }),
]);
export type BotaoDaRespostaPrivada = z.infer<typeof botaoDaRespostaPrivadaSchema>;

/** O que a Meta devolve no postback: `btn:<posição>`. Sem texto da pessoa nem segredo. */
export function payloadDoBotao(indice: number): string {
  return `btn:${indice + 1}`;
}

/** `message` do modelo de botões, como a Graph API espera. */
export function mensagemComBotoes(texto: string, botoes: readonly BotaoDaRespostaPrivada[]): Record<string, unknown> {
  return {
    attachment: {
      type: "template",
      payload: {
        template_type: "button",
        text: texto,
        buttons: botoes.map((b, i) =>
          b.tipo === "link"
            ? { type: "web_url", url: b.url, title: b.titulo }
            : { type: "postback", title: b.titulo, payload: payloadDoBotao(i) },
        ),
      },
    },
  };
}
