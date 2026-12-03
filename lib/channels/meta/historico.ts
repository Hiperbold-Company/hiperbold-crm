/**
 * O LEITOR do lote de histórico do app WhatsApp Business (coexistência, D-172). **Puro**: nada
 * aqui toca banco nem rede.
 *
 * A Meta entrega no campo `history` (webhooks/reference/history) três formas, e este leitor
 * traduz cada uma para o que a rodada grava (`./historico-rodada.ts`):
 *
 *   - `recusado`: a empresa não autorizou compartilhar (`history[].errors`, código 2593109);
 *   - `conversas`: até 180 dias de conversas 1:1 (`history[].threads[]`), em fases e pedaços
 *     (`metadata.phase`, `chunk_order`, `progress` 0..100). Mídia vem como `media_placeholder`;
 *   - `midias`: o conteúdo da mídia, que chega DEPOIS sob o mesmo campo, em `messages[]`
 *     (enviada pelo cliente) ou `message_echoes[]` (enviada pela empresa) — só dos últimos 14 dias.
 *
 * Direção numa conversa: `from_user_id` presente, ou `from` igual ao `wa_id` da conversa, é o
 * CLIENTE (`inbound`); o resto é a empresa (`outbound`). Conversa sem `wa_id` e sem `id` (usuário
 * com username e telefone indisponível) — ou com um `wa_id` que não é só dígitos (8 a 15) — fica de
 * fora e é contada em `semTelefone`, nunca inventada.
 * Mensagem sem id ou sem timestamp é descartada: payload capenga não vira linha.
 *
 * Reação, apagamento e edição também ficam de fora: não são mensagem nova, e gravá-las como linha
 * cega é o defeito que a #2797 tirou do caminho ao vivo.
 */
import { parseMetaInboundContact } from "./contact-card";
import { tipoParaOCrm } from "./webhook";

/** Código da Meta para "a empresa não autorizou compartilhar o histórico". */
export const CODIGO_HISTORICO_RECUSADO = 2593109;

export interface MidiaDoHistorico {
  id: string;
  mime: string | null;
  filename: string | null;
  voice: boolean;
}

export interface MensagemDoHistorico {
  externalId: string;
  direcao: "inbound" | "outbound";
  /** Já no vocabulário do CHECK de `messages.type`. */
  tipo: string;
  texto: string | null;
  enviadaEm: Date;
  midia: MidiaDoHistorico | null;
  /** `media_placeholder`: o conteúdo talvez chegue num lote `midias` (só até 14 dias). */
  aguardandoMidia: boolean;
}

export interface ConversaDoHistorico {
  /** `wa_id` do cliente. Pode vir sem o nono dígito: quem resolve o contato usa as variantes. */
  waId: string;
  mensagens: MensagemDoHistorico[];
}

export interface MidiaQueChegou {
  externalId: string;
  waId: string;
  direcao: "inbound" | "outbound";
  tipo: string;
  texto: string | null;
  enviadaEm: Date;
  midia: MidiaDoHistorico | null;
}

export type LoteDoHistorico =
  | { tipo: "recusado"; codigo: number }
  | {
      tipo: "conversas";
      fase: number | null;
      ordem: number | null;
      progresso: number | null;
      semTelefone: number;
      conversas: ConversaDoHistorico[];
    }
  | { tipo: "midias"; mensagens: MidiaQueChegou[] }
  | { tipo: "vazio" };

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function lista(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.map(obj).filter((x): x is Record<string, unknown> => x !== null) : [];
}

function numero(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** Epoch em SEGUNDOS, string ou número. `null` = sem data utilizável. */
function data(v: unknown): Date | null {
  const n = numero(v);
  if (n === null || n <= 0) return null;
  return new Date(n * 1000);
}

/**
 * `wa_id` só de dígitos, de 8 a 15 (E.164 sem `+`). Qualquer outra coisa (username, id opaco)
 * não é telefone: a conversa fica de fora e conta em `semTelefone`, em vez de virar contato inventado.
 */
function waIdValido(v: string | null): string | null {
  return v !== null && /^\d{8,15}$/.test(v) ? v : null;
}

/** Tipos que não são mensagem nova (ver o cabeçalho). */
const FORA_DO_HISTORICO = new Set(["reaction", "revoke", "edit"]);

interface Traduzida {
  tipo: string;
  texto: string | null;
  midia: MidiaDoHistorico | null;
  aguardandoMidia: boolean;
}

/** Tipo, texto e mídia de uma mensagem crua. `null` = fica de fora. */
function lerTipoETexto(raw: Record<string, unknown>): Traduzida | null {
  const tipoCru = str(raw.type) ?? "unknown";
  if (FORA_DO_HISTORICO.has(tipoCru)) return null;
  // O marcador de mídia NÃO passa por `tipoParaOCrm`, senão vira "tipo não suportado".
  if (tipoCru === "media_placeholder") {
    return { tipo: "text", texto: null, midia: null, aguardandoMidia: true };
  }
  const normalizado = tipoParaOCrm(tipoCru, raw);
  const tipo = normalizado.type;
  const corpo = tipoCru !== "contacts" ? obj(raw[tipoCru]) : null;
  const contato = tipoCru === "contacts" ? parseMetaInboundContact(raw) : null;
  const texto =
    normalizado.text ??
    (tipo === "text" ? str(obj(raw.text)?.body) : (contato?.name ?? str(corpo?.caption)));
  // Tipo traduzido (botão, não suportado) nunca carrega ponteiro de mídia — mesma regra do webhook.
  const idDaMidia = !normalizado.tipoOriginal ? str(corpo?.id) : null;
  return {
    tipo,
    texto,
    midia: idDaMidia
      ? {
          id: idDaMidia,
          mime: str(corpo?.mime_type),
          filename: str(corpo?.filename),
          voice: corpo?.voice === true,
        }
      : null,
    aguardandoMidia: false,
  };
}

function lerConversa(thread: Record<string, unknown>): ConversaDoHistorico | null {
  const contexto = obj(thread.context);
  const waId = waIdValido(str(contexto?.wa_id) ?? str(thread.id));
  if (!waId) return null;
  const mensagens: MensagemDoHistorico[] = [];
  for (const raw of lista(thread.messages)) {
    const externalId = str(raw.id);
    const enviadaEm = data(raw.timestamp);
    if (!externalId || !enviadaEm) continue;
    const t = lerTipoETexto(raw);
    if (!t) continue;
    const doCliente = str(raw.from_user_id) !== null || str(raw.from) === waId;
    mensagens.push({
      externalId,
      direcao: doCliente ? "inbound" : "outbound",
      tipo: t.tipo,
      texto: t.texto,
      enviadaEm,
      midia: t.midia,
      aguardandoMidia: t.aguardandoMidia,
    });
  }
  return { waId, mensagens };
}

function lerMidia(raw: Record<string, unknown>, direcao: "inbound" | "outbound"): MidiaQueChegou | null {
  const externalId = str(raw.id);
  const enviadaEm = data(raw.timestamp);
  const waId = waIdValido(direcao === "inbound" ? str(raw.from) : str(raw.to));
  if (!externalId || !enviadaEm || !waId) return null;
  const t = lerTipoETexto(raw);
  if (!t || t.aguardandoMidia) return null;
  return { externalId, waId, direcao, tipo: t.tipo, texto: t.texto, enviadaEm, midia: t.midia };
}

export function lerLoteDoHistorico(value: unknown): LoteDoHistorico {
  const v = obj(value);
  if (!v) return { tipo: "vazio" };

  const historia = lista(v.history);
  for (const h of historia) {
    const erro = lista(h.errors)[0];
    if (erro) return { tipo: "recusado", codigo: numero(erro.code) ?? CODIGO_HISTORICO_RECUSADO };
  }

  if (historia.length > 0) {
    const meta = historia.map((h) => obj(h.metadata)).find((m) => m !== null) ?? null;
    let semTelefone = 0;
    const conversas: ConversaDoHistorico[] = [];
    for (const h of historia) {
      for (const thread of lista(h.threads)) {
        const c = lerConversa(thread);
        if (!c) {
          semTelefone += 1;
          continue;
        }
        if (c.mensagens.length > 0) conversas.push(c);
      }
    }
    return {
      tipo: "conversas",
      fase: numero(meta?.phase),
      ordem: numero(meta?.chunk_order),
      progresso: numero(meta?.progress),
      semTelefone,
      conversas,
    };
  }

  const mensagens = [
    ...lista(v.messages).map((m) => lerMidia(m, "inbound")),
    ...lista(v.message_echoes).map((m) => lerMidia(m, "outbound")),
  ].filter((m): m is MidiaQueChegou => m !== null);
  if (mensagens.length > 0) return { tipo: "midias", mensagens };

  return { tipo: "vazio" };
}
