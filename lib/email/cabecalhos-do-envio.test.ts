import { beforeEach, describe, expect, it, vi } from "vitest";
import nodemailer from "nodemailer";

const mocks = vi.hoisted(() => ({ resendSend: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://cadencias.test" } }));
vi.mock("@/lib/email/config", () => ({
  getSmtpConfig: async () => ({ host: "smtp.test", port: 587, security: "none", username: "", password: "", fromEmail: "a@cadencias.test", fromName: "A" }),
}));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: async () => ({ valor: "sintetico@cadencias.test" }) }));
vi.mock("resend", () => ({ Resend: class { emails = { send: mocks.resendSend }; } }));

const URL_LONGA = `https://cadencias.test/api/v1/webhooks/cadencia-descadastro/${"a".repeat(380)}.${"b".repeat(43)}`;
const headers = { "List-Unsubscribe": `<${URL_LONGA}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
const envio = { to: "p@cadencias.test", subject: "s", html: "<p>x</p>", headers };

describe("cabeçalhos do envio chegam aos dois transportes", () => {
  beforeEach(() => mocks.resendSend.mockReset().mockResolvedValue({ data: { id: "1" }, error: null }));
  it("SMTP: a mensagem crua leva a URL inteira, mesmo dobrada", async () => {
    const real = nodemailer.createTransport({ streamTransport: true, buffer: true });
    vi.spyOn(nodemailer, "createTransport").mockReturnValue(real);
    const { sendEmail } = await import("./smtp");
    const espiao = vi.spyOn(real, "sendMail");
    expect((await sendEmail(envio)).ok).toBe(true);
    const bruta = String((await espiao.mock.results[0]!.value as { message: Buffer }).message);
    const desdobrada = bruta.replace(/\r\n[ \t]+/g, " ");
    expect(desdobrada).toContain(`List-Unsubscribe: <${URL_LONGA}>`);
    expect(desdobrada).toContain("List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  });
  it("Resend: os cabeçalhos vão na chamada", async () => {
    const { sendEmail } = await import("./resend");
    expect((await sendEmail(envio)).ok).toBe(true);
    expect(mocks.resendSend.mock.calls[0]![0].headers).toEqual(headers);
  });
});

describe("cabeçalho perigoso não sai por nenhum transporte", () => {
  beforeEach(() => mocks.resendSend.mockReset().mockResolvedValue({ data: { id: "1" }, error: null }));
  const perigosos: Record<string, [Record<string, string>, string]> = {
    "CR/LF no valor": [{ "List-Unsubscribe": "<https://x.test>\r\nBcc: terceiro@fora.test" }, "cabecalho_valor_invalido"],
    "LF sozinho no valor": [{ "X-Cadencia": "a\nBcc: terceiro@fora.test" }, "cabecalho_valor_invalido"],
    "nome fora da lista": [{ Bcc: "terceiro@fora.test" }, "cabecalho_nao_permitido"],
    "nome que sobrescreve o remetente": [{ From: "outro@fora.test" }, "cabecalho_nao_permitido"],
    "nome com dois-pontos": [{ "X-A: b\r\nBcc": "c" }, "cabecalho_nome_invalido"],
    "nome repetido sem diferenciar maiúscula": [{ "x-a": "1", "X-A": "2" }, "cabecalho_repetido"],
  };
  for (const [caso, [headers, motivo]] of Object.entries(perigosos)) {
    it(`Resend recusa: ${caso}`, async () => {
      const { sendEmail } = await import("./resend");
      const r = await sendEmail({ ...envio, headers });
      expect(r).toMatchObject({ ok: false, error: "send_failed", details: motivo });
      expect(mocks.resendSend).not.toHaveBeenCalled();
    });
    // O transporte SMTP fica em cache no módulo (o do primeiro caso), então o espião de
    // `sendMail` não serve de controle aqui: a recusa é provada pelo motivo, que só sai
    // do ramo que devolve ANTES de chamar o transporte.
    it(`SMTP recusa: ${caso}`, async () => {
      const { sendEmail } = await import("./smtp");
      const r = await sendEmail({ ...envio, headers });
      expect(r).toMatchObject({ ok: false, error: "send_failed", details: motivo });
    });
  }
  it("sem headers, a chamada da Resend não ganha a chave", async () => {
    const { sendEmail } = await import("./resend");
    const { headers: _h, ...semCabecalhos } = envio;
    void _h;
    expect((await sendEmail(semCabecalhos)).ok).toBe(true);
    expect("headers" in mocks.resendSend.mock.calls[0]![0]).toBe(false);
  });
  it("X- e List-Id são aceitos", async () => {
    const { sendEmail } = await import("./resend");
    const extra = { "X-Cadencia-Id": "abc", "List-Id": "<cadencia.exemplo.test>" };
    expect((await sendEmail({ ...envio, headers: extra })).ok).toBe(true);
    expect(mocks.resendSend.mock.calls[0]![0].headers).toEqual(extra);
  });
});
