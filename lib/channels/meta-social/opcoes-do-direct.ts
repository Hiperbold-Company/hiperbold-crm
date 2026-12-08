/**
 * Mensagem com opções no Direct do Instagram. PURO: decide a forma e monta a
 * `message` que vai à Graph API; o envio e o recuo moram no adapter.
 *
 * ─── As três formas ────────────────────────────────────────────────────────
 *
 *  - até 3 opções → modelo de botões (`mensagemComBotoes`, o mesmo da resposta
 *    privada, que a Meta aceitou em teste real). O toque volta como postback
 *    com o TÍTULO do botão, e a ingestão o grava como texto da pessoa
 *    (`webhook.ts`, `eventoDoPostback`);
 *  - 4 a 10 opções → o texto numerado COM respostas rápidas (`quick_replies`).
 *    A doc confirma até 13, título até 20 caracteres, só `content_type: text`,
 *    e o toque volta como mensagem com o título como texto. Mas a mesma doc
 *    diz "This feature is currently not available on desktop": no Instagram
 *    da web a pessoa veria a pergunta sem opção nenhuma. Por isso o texto vai
 *    numerado também — quem está no computador responde com o número, quem
 *    está no celular toca. O teto é 10 porque é o máximo de opções que o
 *    schema aceita (`MAX_ITENS_DA_LISTA`), não o da Meta.
 *    https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api/quick-replies
 *  - o resto → só o texto numerado, como sempre foi.
 *
 * ─── Quando NÃO desenha (nunca corta em silêncio) ──────────────────────────
 *
 * Rótulo acima de 20 caracteres (a lista aceita 24), opção com descrição (o
 * botão não tem onde mostrá-la), corpo acima de 640 caracteres no modelo de
 * botões, texto numerado (o recuo) acima do teto do Direct em qualquer forma,
 * ou rótulos que não voltariam
 * para a própria opção: o toque devolve só o título, e o título é casado por
 * `casarRespostaComOpcao`. Rótulos "2" e "1" fariam o toque em "2" escolher a
 * opção 2 pelo número; dois rótulos iguais não casariam. Nesses casos a
 * pessoa recebe o texto numerado, e a resposta digitada continua valendo.
 *
 * Só Instagram: o postback do Messenger é ignorado pela ingestão, e um botão
 * cujo toque se perde é pior que o texto numerado.
 */
import type { OutboundInteractive } from "../types";
import { casarRespostaComOpcao, textoComOpcoesNumeradas } from "../opcoes-numeradas";
import {
  MAX_BOTOES_DA_RESPOSTA_PRIVADA,
  MAX_TEXTO_COM_BOTOES,
  MAX_TITULO_DO_BOTAO_DA_RESPOSTA_PRIVADA,
  mensagemComBotoes,
  payloadDoBotao,
} from "./botoes";
import type { PlataformaMetaSocial } from "./constantes";

/** Respostas rápidas por mensagem no Instagram (doc da Meta: "A maximum of 13"). */
export const MAX_RESPOSTAS_RAPIDAS = 13;

export type FormaDasOpcoesNoDirect =
  | { forma: "botoes"; message: Record<string, unknown> }
  | { forma: "respostas_rapidas"; message: Record<string, unknown> }
  | { forma: "texto"; motivo: MotivoDoTextoNumerado };

export type MotivoDoTextoNumerado =
  "plataforma" | "descricao" | "rotulo_longo" | "rotulo_ambiguo" | "texto_longo" | "opcoes_demais";

function bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * A forma em que as opções saem no Direct. `teto` é o teto do texto da
 * plataforma em bytes (`tetoDoTexto`), o mesmo que o envio de texto respeita.
 */
export function formaDasOpcoesNoDirect(input: {
  plataforma: PlataformaMetaSocial;
  corpo: string;
  opcoes: OutboundInteractive;
  teto: number;
}): FormaDasOpcoesNoDirect {
  const { plataforma, opcoes, teto } = input;
  const corpo = input.corpo.trim();
  if (plataforma !== "instagram") return { forma: "texto", motivo: "plataforma" };
  const items = opcoes.items;
  if (items.some((i) => "description" in i && i.description))
    return { forma: "texto", motivo: "descricao" };
  const rotulos = items.map((i) => i.label.trim());
  if (rotulos.some((r) => r.length === 0 || r.length > MAX_TITULO_DO_BOTAO_DA_RESPOSTA_PRIVADA))
    return { forma: "texto", motivo: "rotulo_longo" };
  // O título que volta no toque tem de casar com a própria opção.
  if (items.some((i) => casarRespostaComOpcao({ texto: i.label }, items) !== i.id))
    return { forma: "texto", motivo: "rotulo_ambiguo" };

  // O texto numerado é o recuo de TODA forma (recusa da Meta) e o próprio
  // texto das respostas rápidas: se ele não cabe no teto, sairia partido com as
  // opções no segundo pedaço. Aí nem desenha — vai numerado desde já, como o
  // envio das automações já garante antes (`efeitos/conversa.ts`).
  const numerado = textoComOpcoesNumeradas(corpo, opcoes);
  if (bytes(numerado) > teto) return { forma: "texto", motivo: "texto_longo" };

  if (items.length <= MAX_BOTOES_DA_RESPOSTA_PRIVADA) {
    if (!corpo || corpo.length > MAX_TEXTO_COM_BOTOES)
      return { forma: "texto", motivo: "texto_longo" };
    return {
      forma: "botoes",
      message: mensagemComBotoes(
        corpo,
        rotulos.map((titulo) => ({ tipo: "resposta" as const, titulo })),
      ),
    };
  }

  if (items.length > MAX_RESPOSTAS_RAPIDAS) return { forma: "texto", motivo: "opcoes_demais" };
  return {
    forma: "respostas_rapidas",
    message: {
      text: numerado,
      quick_replies: rotulos.map((title, n) => ({
        content_type: "text",
        title,
        payload: payloadDoBotao(n),
      })),
    },
  };
}
