/**
 * QUAL DOS DOIS CAMINHOS DE E-MAIL ATENDE CADA ENVIO.
 *
 * Esta é a peça que faz "os dois caminhos convivem" existir em CÓDIGO, e não só
 * em prosa. Sem ela, acrescentar SMTP significaria trocar oito `import` de
 * `@/lib/email/resend` por `@/lib/email/smtp` — que é substituir, não somar, e
 * quebra em silêncio toda instalação que hoje entrega pela Resend.
 *
 * ── A regra ─────────────────────────────────────────────────────────────────
 *
 *   SMTP configurado  →  o envio sai pelo SMTP.
 *   SMTP ausente      →  o envio sai pela Resend.
 *
 * ── Por que a decisão é por CONFIGURAÇÃO, e nunca por falha ─────────────────
 *
 * O caminho tentador é "tentou SMTP, falhou, tenta a Resend". Ele é pior por
 * dois motivos medíveis:
 *
 *   1. **Entrega em dobro.** Boa parte das falhas de SMTP acontece DEPOIS de o
 *      servidor aceitar a mensagem (recusa do destinatário, greylisting que
 *      responde 4xx e aceita na retentativa). Cair para a Resend ali manda o
 *      mesmo convite duas vezes — e envio em dobro é pior que não-envio.
 *   2. **O erro fica invisível.** Um SMTP mal configurado que sempre cai para a
 *      Resend nunca aparece para quem instalou: a tela diz "enviado", e a conta
 *      do serviço externo continua sendo consumida sem ninguém entender por quê.
 *
 * Com a decisão na configuração, cada envio tem um dono e um erro nomeado: se o
 * SMTP do operador está errado, ele recebe o erro do SMTP, não um sucesso
 * emprestado do outro caminho.
 *
 * ── O que NÃO muda ──────────────────────────────────────────────────────────
 *
 * Instalação sem nenhum dos dois continua devolvendo `not_configured`, que é o
 * que joga o fluxo no caminho próprio dele: `pending_review` no worker de LGPD
 * (`workers/lgpd-export-worker.ts`; funciona desde a migration 0651, que pôs o
 * estado no CHECK do banco) e o link de aceite mostrado na tela do convite.
 * Nenhum chamador precisa saber qual transporte respondeu.
 */
import { getSmtpConfig } from "@/lib/email/config";
import { registrarEnvio } from "@/lib/email/log-de-envio";
import { isEmailConfigured as resendConfigurada, sendEmail as enviarPelaResend } from "@/lib/email/resend";
import { isSmtpConfigured, sendEmail as enviarPorSmtp } from "@/lib/email/smtp";

/** Quem entregou (ou tentou entregar). Vai ao audit, nunca ao destinatário. */
export type TransporteDeEmail = "smtp" | "resend";

/**
 * A união dos dois vocabulários de erro, e de propósito NÃO um denominador
 * comum: `dominio_nao_verificado` (Resend) e `sender_rejected` (SMTP) mandam o
 * operador para lugares diferentes, e achatar os dois em `send_failed` é
 * exatamente o defeito que este repo já pagou uma vez.
 */
export type EmailDeliveryError =
  | "not_configured"
  | "send_failed"
  | "rate_limited"
  | "sender_rejected"
  | "recipient_rejected"
  | "policy_rejected"
  | "dominio_nao_verificado";

export interface EmailSendResult {
  ok: boolean;
  id?: string;
  error?: EmailDeliveryError;
  details?: string;
  /** Por onde o envio foi tentado — sem isto, "falhou" não diz onde olhar. */
  via?: TransporteDeEmail;
}

interface SendArgs {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  fromName?: string;
  tags?: { name: string; value: string }[];
  /**
   * Cabeçalhos extras (List-Unsubscribe, List-Unsubscribe-Post, X-…). Cada transporte os
   * valida com `validarCabecalhos` (lib/email/cabecalhos.ts) e recusa o envio se houver
   * quebra de linha ou nome fora da lista. Ausente, nada muda.
   */
  headers?: Record<string, string>;
  /** Só para o log de envios (`email_send_log`): tipo do e-mail e empresa. Sem `kind`, vale a tag "tipo" ou "outro". */
  kind?: string;
  organizationId?: string | null;
}

/**
 * Qual transporte atende agora. `resend` aqui NÃO afirma que a Resend está
 * configurada — afirma que ela é quem responde, inclusive para devolver
 * `not_configured` quando também não estiver.
 */
export async function transporteDeEmail(): Promise<TransporteDeEmail> {
  return isSmtpConfigured(await getSmtpConfig()) ? "smtp" : "resend";
}

/**
 * A Resend está configurada? Só leitura de estado (a tarja de `lib/email/estado.ts`);
 * mora aqui para que nenhum arquivo fora do roteador importe o módulo da Resend.
 */
export async function resendEstaConfigurada(): Promise<boolean> {
  return resendConfigurada();
}

/** Existe algum caminho capaz de entregar? Usado por tela, nunca por envio. */
export async function emailConfigurado(): Promise<boolean> {
  return (await transporteDeEmail()) === "smtp" ? true : await resendConfigurada();
}

/**
 * Quem está entregando DE FATO, para a tela poder dizê-lo.
 *
 * Diferente de `transporteDeEmail()`: aqui `resend` só é devolvido quando a
 * Resend está realmente configurada, e `nenhum` existe porque a alternativa
 * seria a tela de SMTP dizer "não está em uso" a uma instalação cujo e-mail
 * funciona pela Resend — verdade sobre o SMTP, e leitura errada sobre o
 * produto.
 */
export async function transporteEmVigor(): Promise<TransporteDeEmail | "nenhum"> {
  if ((await transporteDeEmail()) === "smtp") return "smtp";
  // `await` OBRIGATÓRIO: `isEmailConfigured` virou assíncrona quando a chave da
  // Resend passou a vir do banco (migration 0341). Sem ele a condição testa a
  // PROMESSA, que é sempre verdadeira — e a tela afirmaria "usando Resend" numa
  // instalação sem e-mail nenhum configurado. O compilador pega (TS2801); o
  // desfecho em tela seria silencioso.
  return (await resendConfigurada()) ? "resend" : "nenhum";
}

export async function sendEmail(args: SendArgs): Promise<EmailSendResult> {
  const via = await transporteDeEmail();
  const resultado = via === "smtp" ? await enviarPorSmtp(args) : await enviarPelaResend(args);
  // `not_configured` não é envio: nada saiu, então nada entra no log. O registro é fire-and-forget.
  if (resultado.error !== "not_configured") {
    const kind = args.kind ?? args.tags?.find((t) => t.name === "tipo")?.value;
    void registrarEnvio({
      to: args.to,
      kind,
      organizationId: args.organizationId,
      ok: resultado.ok,
      error: resultado.error,
      via,
    });
  }
  return { ...resultado, via };
}

/**
 * Ajudantes da Resend que a conta Resend da EMPRESA (`resend-da-organizacao.ts`)
 * reaproveita. Saem por aqui porque só o roteador importa o módulo da Resend
 * (cerca `tests/unit/email-so-pelo-roteador.test.ts`).
 */
export { classificarErroResend, fromAddress } from "@/lib/email/resend";
