/**
 * Webhook do canal social oficial (Instagram e Messenger) — verificação e
 * leitura. PURO: nada aqui toca banco nem rede.
 *
 * Um endereço para a instalação inteira (`/api/v1/webhooks/meta-social`), não
 * por sessão: a Meta assina com o segredo do app, e a organização sai da
 * sessão encontrada por `(plataforma pelo object, entry.id)` — nunca de campo
 * nenhum do corpo que diga "organização". O índice único da 0984 garante que a
 * mesma conta não está ativa em duas organizações.
 */
import { z } from "zod";

import { verifyMetaSignature } from "@/lib/channels/meta/webhook";
import type { PlataformaMetaSocial } from "./constantes";

/**
 * A assinatura confere com QUALQUER um dos segredos da instalação. Todos são
 * conferidos (sem atalho), para o tempo de resposta não dizer qual bateu.
 */
export function assinaturaMetaSocialConfere(
  rawBody: string,
  header: string | null,
  segredos: readonly string[],
): boolean {
  let confere = false;
  for (const s of segredos) {
    if (s && verifyMetaSignature(rawBody, header, s)) confere = true;
  }
  return confere;
}

/**
 * Campos de `changes[]` cujo `value` é um item de mensagem (ou de leitura, ou
 * de toque em botão). `messaging_postbacks` em `changes[]` é NÃO CONFIRMADO NA
 * DOC, como os outros dois: o `value` é lido como o item de `messaging[]`.
 */
const CAMPOS_DE_MENSAGEM_EM_CHANGES: ReadonlySet<unknown> = new Set(["messages", "messaging_seen", "messaging_postbacks"]);

export function plataformaDoObjeto(object: unknown): PlataformaMetaSocial | null {
  if (object === "instagram") return "instagram";
  if (object === "page") return "messenger";
  return null;
}

export interface AnexoMetaSocial {
  type: string;
  url: string;
}

export type EventoMetaSocial =
  | {
      tipo: "mensagem";
      plataforma: PlataformaMetaSocial;
      /** `entry.id`: a NOSSA conta (IG ou Página). */
      contaId: string;
      /** IGSID/PSID do cliente. */
      clienteId: string;
      mid: string;
      direcao: "inbound" | "outbound";
      texto: string | null;
      anexos: AnexoMetaSocial[];
      enviadaEm: string | null;
      /** `message.app_id` do eco, quando a Meta manda: quem enviou pela API. */
      appId: string | null;
      /**
       * Só quando a mensagem nasceu de um toque em botão: `postback_payload`
       * (botão do modelo) ou `quick_reply_payload` (resposta rápida). Vai ao
       * `metadata` da mensagem; o texto é o título do botão, como se digitado.
       */
      metadados?: Record<string, string>;
    }
  | {
      tipo: "apagada";
      plataforma: PlataformaMetaSocial;
      contaId: string;
      mid: string;
    }
  | {
      /**
       * O cliente leu. Instagram (`messaging_seen`) diz QUAL mensagem (`mid`);
       * Messenger (`message_reads`) diz ATÉ QUANDO (`watermark`, ms): tudo o que
       * a Página enviou antes disso está lido.
       */
      tipo: "lida";
      plataforma: PlataformaMetaSocial;
      contaId: string;
      clienteId: string;
      mid: string | null;
      ateMs: number | null;
      lidaEm: string | null;
    };

const id = z.union([z.string().min(1), z.number()]).transform(String);
const itemDeMensagem = z
  .object({
    sender: z.object({ id }).loose().optional(),
    recipient: z.object({ id }).loose().optional(),
    timestamp: z.union([z.number(), z.string()]).optional(),
    read: z
      .object({
        mid: z.string().min(1).optional(),
        watermark: z.union([z.number(), z.string()]).optional(),
      })
      .loose()
      .optional(),
    message: z
      .object({
        mid: z.string().min(1),
        text: z.string().optional(),
        is_echo: z.boolean().optional(),
        is_deleted: z.boolean().optional(),
        app_id: z.union([z.string(), z.number()]).optional(),
        quick_reply: z.object({ payload: z.string().optional() }).loose().optional(),
        attachments: z
          .array(
            z
              .object({
                type: z.string(),
                payload: z.object({ url: z.string().optional() }).loose().nullish(),
              })
              .loose(),
          )
          .optional(),
      })
      .loose()
      .optional(),
    // Toque num botão do modelo de botões (ou num ice breaker).
    // https://developers.facebook.com/documentation/instagram-platform/webhooks/examples
    postback: z
      .object({
        mid: z.string().min(1).optional(),
        title: z.string().optional(),
        payload: z.string().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

export const envelopeMetaSocial = z
  .object({
    object: z.string(),
    entry: z
      .array(
        z
          .object({
            // Opcional no SCHEMA para uma entrada sem id não derrubar o envelope
            // inteiro (as outras entradas seguem); a leitura pula a que não tem.
            id: id.optional(),
            messaging: z.array(z.unknown()).optional(),
            changes: z.array(z.unknown()).optional(),
          })
          .loose(),
      )
      .default([]),
  })
  .loose();

export type EnvelopeMetaSocial = z.infer<typeof envelopeMetaSocial>;

/** Tipo do anexo da Meta → o vocabulário que a ingestão social já entende. */
function tipoDoAnexo(tipo: string): string | null {
  switch (tipo) {
    case "image":
    case "audio":
    case "video":
      return tipo;
    case "ig_reel":
    case "reel":
      return "video";
    case "file":
      return "file";
    default:
      return null;
  }
}

function dataDoTimestamp(t: unknown): string | null {
  const n = typeof t === "number" ? t : Number(t);
  if (!Number.isFinite(n) || n <= 0) return null;
  // A Messenger Platform manda MILISSEGUNDOS; segundos caberiam em 1970.
  const ms = n < 1e12 ? n * 1000 : n;
  return new Date(ms).toISOString();
}

/**
 * Extrai os eventos que interessam: mensagem, mensagem apagada e leitura.
 * Toque em botão (postback) do INSTAGRAM vira mensagem de entrada com o título
 * do botão como texto (é o que a pessoa vê no Direct, como se tivesse digitado):
 * a espera seguinte da automação acorda igual a uma resposta digitada.
 * Reação e postback do Messenger são IGNORADOS (não viram erro): a Meta
 * reentrega o que não recebe 2xx.
 */
export function lerEventosMetaSocial(envelope: EnvelopeMetaSocial): EventoMetaSocial[] {
  const plataforma = plataformaDoObjeto(envelope.object);
  if (!plataforma) return [];
  const out: EventoMetaSocial[] = [];
  for (const entry of envelope.entry) {
    const contaId = entry.id;
    // Sem `entry.id` não há conta, e sem conta não há organização: ignorado.
    if (!contaId) continue;
    // Dois formatos, os dois aceitos: `messaging[]` (login do Instagram e
    // Messenger) e `changes[]` com `{field, value}` (login unificado e o
    // "Testar" do painel), com o mesmo item de mensagem em `value`.
    // https://developers.facebook.com/documentation/instagram-platform/webhooks/examples
    // O `changes[]` de mensagem não tem exemplo na doc (só comentários): o
    // `value` como o item de `messaging[]` e o campo `messaging_seen` para a
    // leitura são NÃO CONFIRMADO NA DOC.
    const itens: unknown[] = [
      ...(entry.messaging ?? []),
      ...(entry.changes ?? []).flatMap((c) => {
        const o = c as { field?: unknown; value?: unknown };
        return o && CAMPOS_DE_MENSAGEM_EM_CHANGES.has(o.field) && o.value ? [o.value] : [];
      }),
    ];
    for (const bruto of itens) {
      const lido = itemDeMensagem.safeParse(bruto);
      if (!lido.success) continue;
      if (!lido.data.message && lido.data.postback) {
        const e = eventoDoPostback(plataforma, contaId, lido.data);
        if (e) out.push(e);
        continue;
      }
      if (!lido.data.message) {
        // Leitura: quem leu é o cliente (sender), e quem recebe é a conta.
        const r = lido.data.read;
        const clienteId = lido.data.sender?.id;
        if (!r || lido.data.recipient?.id !== contaId || !clienteId || clienteId === contaId) continue;
        const marca = r.watermark !== undefined ? Number(r.watermark) : Number.NaN;
        const ateMs = Number.isFinite(marca) && marca > 0 ? (marca < 1e12 ? marca * 1000 : marca) : null;
        if (!r.mid && ateMs === null) continue;
        out.push({
          tipo: "lida",
          plataforma,
          contaId,
          clienteId,
          mid: r.mid ?? null,
          ateMs,
          lidaEm: dataDoTimestamp(lido.data.timestamp),
        });
        continue;
      }
      const m = lido.data.message;
      if (m.is_deleted) {
        out.push({ tipo: "apagada", plataforma, contaId, mid: m.mid });
        continue;
      }
      const eco = m.is_echo === true;
      const remetente = lido.data.sender?.id;
      const destinatario = lido.data.recipient?.id;
      // No eco, quem envia é a própria conta; na entrada, quem recebe. Item que
      // não fecha com o `entry.id` não é desta conta — não vira linha.
      if (eco ? remetente !== contaId : destinatario !== contaId) continue;
      const clienteId = eco ? destinatario : remetente;
      if (!clienteId || clienteId === contaId) continue;

      const anexos: AnexoMetaSocial[] = [];
      for (const a of m.attachments ?? []) {
        const t = tipoDoAnexo(a.type);
        const url = a.payload?.url;
        if (t && url && /^https:\/\//.test(url)) anexos.push({ type: t, url });
      }
      const semNada = !m.text && anexos.length === 0;
      out.push({
        tipo: "mensagem",
        plataforma,
        contaId,
        clienteId,
        mid: m.mid,
        direcao: eco ? "outbound" : "inbound",
        texto: m.text ?? (semNada && m.attachments?.[0] ? `[${m.attachments[0].type}]` : null),
        anexos,
        enviadaEm: dataDoTimestamp(lido.data.timestamp),
        appId: m.app_id !== undefined ? String(m.app_id) : null,
        ...(!eco && m.quick_reply?.payload ? { metadados: { quick_reply_payload: m.quick_reply.payload.slice(0, 1000) } } : {}),
      });
    }
  }
  return out;
}

/**
 * O toque num botão "de resposta" vira mensagem de ENTRADA com o título como
 * texto. Só Instagram (o "Começar" do Messenger fica de fora, como antes).
 *
 * O id externo NUNCA é o `postback.mid` puro: a doc o descreve como "ID for
 * the message sent to your app user", que pode ser o da mensagem com o botão
 * (a própria resposta privada, já gravada como saída) — reusar daria 23505 e o
 * toque sumiria como duplicata. `postback:<mid ou remetente>:<timestamp>` é
 * estável na reentrega e não colide. Sem `mid` nem `timestamp`, não há id
 * estável: ignorado.
 */
function eventoDoPostback(
  plataforma: PlataformaMetaSocial,
  contaId: string,
  item: z.infer<typeof itemDeMensagem>,
): EventoMetaSocial | null {
  if (plataforma !== "instagram") return null;
  const p = item.postback;
  const clienteId = item.sender?.id;
  const titulo = p?.title?.trim();
  if (!p || !titulo || !clienteId || clienteId === contaId || item.recipient?.id !== contaId) return null;
  const ts = item.timestamp !== undefined && String(item.timestamp) !== "" ? String(item.timestamp) : null;
  if (!p.mid && !ts) return null;
  const mid = ts ? `postback:${p.mid ?? clienteId}:${ts}` : `postback:${p.mid}`;
  return {
    tipo: "mensagem",
    plataforma,
    contaId,
    clienteId,
    mid,
    direcao: "inbound",
    texto: titulo,
    anexos: [],
    enviadaEm: dataDoTimestamp(item.timestamp),
    appId: null,
    ...(p.payload ? { metadados: { postback_payload: p.payload.slice(0, 1000) } } : {}),
  };
}
