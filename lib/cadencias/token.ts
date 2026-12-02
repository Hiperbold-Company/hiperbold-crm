/**
 * Links públicos separados por finalidade; falta de segredo recusa, nunca usa piso conhecido.
 * Os dois links carregam só o id opaco do destinatário do envio
 * (`email_cadence_recipients`): nada de e-mail, empresa, negócio, cadência ou
 * inscrição na URL. O de descadastro resolve mesmo depois de o negócio e a
 * inscrição terem sido apagados e não expira; o do pixel expira em 90 dias.
 *
 * Segredo próprio dos links: `CADENCIA_LINK_SECRET`, com `INTERNAL_SECRET` como
 * piso para `.env` antigo (o mesmo segredo é o bearer dos crons, e trocá-lo
 * invalidaria todo link já enviado). Na troca, o valor antigo vai para
 * `CADENCIA_LINK_SECRET_ANTERIOR`, aceito só na verificação: os e-mails já
 * enviados continuam descadastrando.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export type FinalidadeDoLink = "abertura" | "descadastro";
export interface AberturaLinkPayload {
  destinatario_id: string;
}
export interface DescadastroLinkPayload {
  destinatario_id: string;
}

/** Validade do link do pixel: abertura depois disso não conta. */
export const VALIDADE_DO_PIXEL_SEGUNDOS = 90 * 24 * 60 * 60;

const aberturaSchema = z.object({
  destinatario_id: z.string().uuid(), exp: z.number().int().positive(), finalidade: z.literal("abertura"),
}).strict();
const descadastroSchema = z.object({
  destinatario_id: z.string().uuid(), finalidade: z.literal("descadastro"),
}).strict();

function segredoDeAssinatura(): string | null {
  const proprio = process.env.CADENCIA_LINK_SECRET?.trim();
  if (proprio) return proprio;
  const interno = process.env.INTERNAL_SECRET?.trim();
  return interno || null;
}

function segredosDeVerificacao(): string[] {
  const atual = segredoDeAssinatura();
  const anterior = process.env.CADENCIA_LINK_SECRET_ANTERIOR?.trim();
  return [atual, anterior].filter((s, i, todos): s is string => !!s && todos.indexOf(s) === i);
}

function assinar(secret: string, body: string, finalidade: FinalidadeDoLink): Buffer {
  return createHmac("sha256", secret).update(`cadencias:v1:${finalidade}:${body}`).digest();
}

/** Lança `cadencia_link_secret_missing` quando não há segredo: o envio para antes da reserva. */
export function exigirSegredoDoLink(): void {
  if (!segredoDeAssinatura()) throw new Error("cadencia_link_secret_missing");
}

export function signCadenciaLink(payload: AberturaLinkPayload, finalidade: "abertura", agora?: Date): string;
export function signCadenciaLink(payload: DescadastroLinkPayload, finalidade: "descadastro"): string;
export function signCadenciaLink(payload: AberturaLinkPayload | DescadastroLinkPayload, finalidade: FinalidadeDoLink, agora: Date = new Date()): string {
  const secret = segredoDeAssinatura();
  if (!secret) throw new Error("cadencia_link_secret_missing");
  const conteudo = finalidade === "abertura"
    ? { destinatario_id: payload.destinatario_id, exp: Math.floor(agora.getTime() / 1000) + VALIDADE_DO_PIXEL_SEGUNDOS, finalidade }
    : { destinatario_id: payload.destinatario_id, finalidade };
  const body = Buffer.from(JSON.stringify(conteudo)).toString("base64url");
  return `${body}.${assinar(secret, body, finalidade).toString("base64url")}`;
}

export function verifyCadenciaLink(token: string, finalidade: "abertura", agora?: Date): AberturaLinkPayload | null;
export function verifyCadenciaLink(token: string, finalidade: "descadastro"): DescadastroLinkPayload | null;
export function verifyCadenciaLink(token: string, finalidade: FinalidadeDoLink, agora: Date = new Date()): AberturaLinkPayload | DescadastroLinkPayload | null {
  if (token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, encoded] = parts;
  if (!body || !encoded) return null;
  const segredos = segredosDeVerificacao();
  if (segredos.length === 0) return null;
  try {
    const provided = Buffer.from(encoded, "base64url");
    const confere = segredos.some((secret) => {
      const expected = assinar(secret, body, finalidade);
      return provided.length === expected.length && timingSafeEqual(provided, expected);
    });
    if (!confere) return null;
    const conteudo: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (finalidade === "descadastro") {
      const descadastro = descadastroSchema.safeParse(conteudo);
      return descadastro.success ? { destinatario_id: descadastro.data.destinatario_id } : null;
    }
    const parsed = aberturaSchema.safeParse(conteudo);
    if (!parsed.success || parsed.data.exp * 1000 <= agora.getTime()) return null;
    return { destinatario_id: parsed.data.destinatario_id };
  } catch { return null; }
}
