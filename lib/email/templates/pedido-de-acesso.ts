/**
 * "Fulano pediu acesso a uma tela" — o e-mail que acompanha o aviso da Central
 * para os administradores. Estilo inline, sem asset externo, como os irmãos.
 */
import { NEUTROS_DE_SAIDA, type MarcaDeSaida } from "@/lib/branding/saida";

export interface PedidoDeAcessoEmailOptions {
  quem: string;
  tela: string;
  motivo: string | null;
  orgName: string;
  permissoesUrl: string;
  marca: MarcaDeSaida;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function buildPedidoDeAcessoEmail(opts: PedidoDeAcessoEmailOptions): { subject: string; html: string; text: string } {
  const subject = `${opts.quem} pediu acesso a uma tela — ${opts.orgName}`;
  const motivo = opts.motivo
    ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:${NEUTROS_DE_SAIDA.suave}">Motivo: ${escapeHtml(opts.motivo)}</p>`
    : "";
  const html = `<!doctype html>
<html lang="pt-BR">
<body style="margin:0;padding:0;background:${NEUTROS_DE_SAIDA.fundo};font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:${NEUTROS_DE_SAIDA.texto}">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px">
    <h1 style="font-size:22px;line-height:1.3;margin:0 0 16px">${escapeHtml(opts.quem)} pediu acesso a uma tela</h1>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.5">
      Na ${escapeHtml(opts.orgName)}, a pessoa tentou abrir <strong>${escapeHtml(opts.tela)}</strong> e o perfil dela não libera.
    </p>
    ${motivo}
    <p style="margin:24px 0">
      <a href="${escapeHtml(opts.permissoesUrl)}" style="display:inline-block;padding:12px 24px;background:${opts.marca.accent};color:${opts.marca.accentFg};border-radius:6px;text-decoration:none;font-weight:600">Abrir Equipe</a>
    </p>
    <p style="margin:24px 0 0;font-size:13px;color:${NEUTROS_DE_SAIDA.suave}">Enviado pelo ${escapeHtml(opts.marca.nome)}. Cada pessoa pede uma vez por tela a cada 24 horas.</p>
  </div>
</body>
</html>`;
  const text = [
    `${opts.quem} pediu acesso a uma tela`,
    `Na ${opts.orgName}, a pessoa tentou abrir ${opts.tela} e o perfil dela não libera.`,
    opts.motivo ? `Motivo: ${opts.motivo}` : null,
    `Abrir Equipe: ${opts.permissoesUrl}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject, html, text };
}
