/**
 * A ASSINATURA DO WEBHOOK DO CALENDLY.
 *
 * Cabeçalho `Calendly-Webhook-Signature: t=<unix>,v1=<hex>`, com
 * `v1 = HMAC-SHA256(signing_key, "<t>.<corpo cru>")` em hexadecimal. A chave é a
 * que este CRM gerou e mandou ao criar a assinatura (`signing_key`), cifrada em
 * `tenant_integrations.webhook_secret_encrypted`.
 *
 * FALHA FECHADA em tudo: sem chave, cabeçalho ausente ou malformado, carimbo
 * fora da janela de 180 s ou assinatura diferente, a resposta é "não confere".
 * Nunca "não deu para conferir, então passa".
 */
import { createHmac, timingSafeEqual } from "node:crypto";

/** A janela que a documentação do Calendly recomenda contra reenvio. */
export const TOLERANCIA_DA_ASSINATURA_S = 180;

export const CABECALHO_DA_ASSINATURA = "calendly-webhook-signature";

export type MotivoDaRecusa = "sem_chave" | "sem_cabecalho" | "cabecalho_malformado" | "fora_da_janela" | "nao_confere";

export type ResultadoDaAssinatura = { ok: true } | { ok: false; motivo: MotivoDaRecusa };

function lerCabecalho(cabecalho: string): { t: number; v1: string } | null {
  let t: number | null = null;
  let v1: string | null = null;
  for (const parte of cabecalho.split(",")) {
    const i = parte.indexOf("=");
    if (i <= 0) return null;
    const chave = parte.slice(0, i).trim();
    const valor = parte.slice(i + 1).trim();
    if (chave === "t") {
      if (!/^\d{1,12}$/.test(valor)) return null;
      t = Number(valor);
    } else if (chave === "v1") {
      if (!/^[0-9a-f]{64}$/i.test(valor)) return null;
      v1 = valor.toLowerCase();
    }
  }
  return t !== null && v1 !== null ? { t, v1 } : null;
}

export function conferirAssinaturaDoCalendly(input: {
  corpo: string;
  cabecalho: string | null | undefined;
  chave: string | null | undefined;
  agoraMs?: number;
}): ResultadoDaAssinatura {
  if (!input.chave) return { ok: false, motivo: "sem_chave" };
  if (!input.cabecalho) return { ok: false, motivo: "sem_cabecalho" };
  const lido = lerCabecalho(input.cabecalho);
  if (!lido) return { ok: false, motivo: "cabecalho_malformado" };
  const agoraS = Math.floor((input.agoraMs ?? Date.now()) / 1000);
  if (Math.abs(agoraS - lido.t) > TOLERANCIA_DA_ASSINATURA_S) return { ok: false, motivo: "fora_da_janela" };
  const esperado = createHmac("sha256", input.chave).update(`${lido.t}.${input.corpo}`).digest();
  const recebido = Buffer.from(lido.v1, "hex");
  if (recebido.length !== esperado.length || !timingSafeEqual(recebido, esperado)) {
    return { ok: false, motivo: "nao_confere" };
  }
  return { ok: true };
}

/** Assina como o Calendly assina. Só para teste e para a prova local. */
export function assinarComoOCalendly(corpo: string, chave: string, t: number): string {
  const v1 = createHmac("sha256", chave).update(`${t}.${corpo}`).digest("hex");
  return `t=${t},v1=${v1}`;
}
