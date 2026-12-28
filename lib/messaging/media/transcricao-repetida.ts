/**
 * O MESMO ÁUDIO, OUVIDO UMA VEZ SÓ.
 *
 * Quem dispara um áudio pelo celular para centenas de contatos gera uma linha em
 * `messages` por contato, cada uma com o próprio arquivo, e cada cópia era
 * transcrita e cobrada de novo. Aqui o conteúdo é reconhecido pelo sha256 do
 * arquivo, que mora em `messages.metadata.media_sha256` junto do texto pronto, e
 * a cópia reaproveita o texto.
 *
 * Só dentro da MESMA organização: o cliente é o admin, que ignora a RLS, então
 * toda leitura e toda chave em memória levam o `organization_id`.
 *
 * Nada aqui lança: reaproveitar é economia, e a falta dela só custa a
 * transcrição normal.
 */
import { createHash } from "node:crypto";

import { MENSAGEM_REDIGIDA } from "@/lib/lgpd/cascata";
import { logger } from "@/lib/logger";
import { MARCADOR_NAO_LIDA } from "@/lib/messaging/media/derivable";
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

export const CHAVE_DO_HASH = "media_sha256";

/**
 * Até quando para trás uma cópia é procurada. É também o teto do custo da
 * consulta: áudio INÉDITO percorre as mensagens da janela, na organização e na
 * direção (`idx_messages_org_direction_sent`), sem achar nada.
 */
export const JANELA_DO_REAPROVEITAMENTO_DIAS = 7;

/** Consulta mais lenta que isto é abandonada: transcrever sai mais rápido que esperar. */
const TETO_DA_CONSULTA_MS = 3_000;

/** Quanto uma cópia espera pela que já está sendo transcrita antes de voltar para a fila. */
export const TETO_DA_ESPERA_MS = 45_000;

export function hashDoAudio(conteudo: Buffer): string {
  return createHash("sha256").update(conteudo).digest("hex");
}

/** Texto de fala de verdade: nem vazio, nem o marcador de mídia não lida (que também é gravado como `ready`). */
export function ehTranscricaoReaproveitavel(texto: unknown): texto is string {
  return typeof texto === "string" && texto.trim() !== "" && texto.trim() !== MARCADOR_NAO_LIDA;
}

export async function buscarTranscricaoIgual(
  admin: Admin,
  d: {
    organizationId: string;
    messageId: string;
    direction: string | null;
    hash: string;
    bytes: number;
  },
): Promise<string | null> {
  if (!d.direction) return null;
  try {
    const desde = new Date(Date.now() - JANELA_DO_REAPROVEITAMENTO_DIAS * 86_400_000).toISOString();
    const { data, error } = await admin
      .from("messages")
      .select("id, organization_id, contact_id, media_derived_text, metadata")
      .eq("organization_id", d.organizationId)
      // A direção é a segunda coluna do índice: sem ela a consulta não o usa inteiro. É também
      // barreira: a linha criada pela API de envio nunca serve de fonte a um áudio RECEBIDO.
      .eq("direction", d.direction)
      .gte("sent_at", desde)
      .eq("type", "audio")
      .eq("media_derived_status", "ready")
      .eq("media_size_bytes", d.bytes)
      .eq(`metadata->>${CHAVE_DO_HASH}`, d.hash)
      .neq("id", d.messageId)
      .is("revoked_at", null)
      .filter("body", "isdistinct", MENSAGEM_REDIGIDA)
      .order("sent_at", { ascending: false })
      .limit(1)
      .abortSignal(AbortSignal.timeout(TETO_DA_CONSULTA_MS))
      .maybeSingle();
    if (error) throw new Error(error.message);

    const fonte = data as {
      id: string;
      organization_id: string;
      contact_id: string | null;
      media_derived_text: string | null;
      metadata: Record<string, unknown> | null;
    } | null;
    if (
      !fonte ||
      fonte.id === d.messageId ||
      fonte.organization_id !== d.organizationId ||
      fonte.metadata?.[CHAVE_DO_HASH] !== d.hash ||
      !fonte.contact_id ||
      !ehTranscricaoReaproveitavel(fonte.media_derived_text)
    ) {
      return null;
    }

    // Duas consultas simples, não um join embutido: mesma razão de `lib/lgpd/cascata.ts`.
    const { data: contato, error: erroDoContato } = await admin
      .from("contacts")
      .select("is_anonymized")
      .eq("id", fonte.contact_id)
      .eq("organization_id", d.organizationId)
      .maybeSingle();
    if (erroDoContato) throw new Error(erroDoContato.message);
    if ((contato as { is_anonymized?: unknown } | null)?.is_anonymized !== false) return null;

    return fonte.media_derived_text;
  } catch (err) {
    logger.warn("[media-derive] não consegui procurar transcrição igual; transcrevendo normalmente", {
      organization_id: d.organizationId,
      message_id: d.messageId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Anota o hash na mensagem que acabou de ficar `ready`, para ela servir de fonte.
 *
 * `metadata` é regravado inteiro pelo PostgREST, então a escrita parte da linha
 * que o próprio UPDATE do `ready` devolveu e só vale se ela não mudou desde
 * então (`updated_at`, que o gatilho da tabela renova a cada escrita). Quem
 * perde a corrida é o hash, nunca a chave que outro gravou nem a redação LGPD.
 */
export async function anotarHashDoAudio(
  admin: Admin,
  d: {
    organizationId: string;
    messageId: string;
    hash: string;
    gravada: { metadata?: unknown; updated_at?: unknown } | undefined;
  },
): Promise<void> {
  const { metadata, updated_at: versao } = d.gravada ?? {};
  if (typeof versao !== "string") return;
  const atual =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  if (atual[CHAVE_DO_HASH] === d.hash) return;
  try {
    const { error } = await admin
      .from("messages")
      .update({ metadata: { ...atual, [CHAVE_DO_HASH]: d.hash } as never })
      .eq("id", d.messageId)
      .eq("organization_id", d.organizationId)
      .eq("updated_at", versao)
      .filter("body", "isdistinct", MENSAGEM_REDIGIDA);
    if (error) throw new Error(error.message);
  } catch (err) {
    logger.warn("[media-derive] não consegui anotar o hash do áudio", {
      organization_id: d.organizationId,
      message_id: d.messageId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Transcrições em andamento NESTE processo, por organização + conteúdo. */
const emAndamento = new Map<string, Promise<string | null>>();

export interface VezDoAudio {
  /** O texto que a outra cópia, já em andamento, acabou de gravar; `null` = siga por conta própria. */
  textoDaOutraCopia: string | null;
  /** A outra cópia não terminou no teto: volte para a fila, que relê todas as travas. */
  demorou: boolean;
  /** Entrega o texto às cópias que esperam. Chamar só depois de gravado. */
  entregar: (texto: string) => void;
  /** Solta a vez. Sem `entregar` antes, quem espera segue o caminho normal. */
  encerrar: () => void;
}

/**
 * O primeiro a chegar com um conteúdo vira o dono; os seguintes esperam por ele.
 * A posse é tomada antes de qualquer `await`, e por isso duas cópias simultâneas
 * não viram donas as duas.
 */
export async function pegarVezDoAudio(organizationId: string, hash: string): Promise<VezDoAudio> {
  const chave = `${organizationId}:${hash}`;
  const outra = emAndamento.get(chave);
  if (outra) {
    let alarme: ReturnType<typeof setTimeout> | undefined;
    const estouro = new Promise<"demorou">((resolve) => {
      alarme = setTimeout(() => resolve("demorou"), TETO_DA_ESPERA_MS);
    });
    const desfecho = await Promise.race([outra.then((texto) => ({ texto })), estouro]);
    clearTimeout(alarme);
    return {
      textoDaOutraCopia: desfecho === "demorou" ? null : desfecho.texto,
      demorou: desfecho === "demorou",
      entregar: () => {},
      encerrar: () => {},
    };
  }
  let resolver: (texto: string | null) => void = () => {};
  emAndamento.set(
    chave,
    new Promise<string | null>((resolve) => {
      resolver = resolve;
    }),
  );
  return {
    textoDaOutraCopia: null,
    demorou: false,
    entregar: (texto) => resolver(ehTranscricaoReaproveitavel(texto) ? texto : null),
    encerrar: () => {
      emAndamento.delete(chave);
      resolver(null);
    },
  };
}
