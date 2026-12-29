/**
 * POST /pagar/<código>/checkout: o "Pagar" da página do link de pagamento (migration 1266). Formulário HTML,
 * sem login (público no proxy, `lib/auth/public-paths.ts`): a organização sai do LINK, e a compra é a mesma
 * do "Assinar" (`pagarPeloLink` → `iniciarCheckoutStripe`). Responde 303: para o Checkout da Stripe, ou de
 * volta à página, que explica (link inválido e revogado voltam iguais). `no-referrer` em toda resposta: o
 * código está na URL de onde o navegador sai para a Stripe.
 */
import { audit } from "@/lib/audit";
import { codigoBemFormado } from "@/lib/billing/link-de-pagamento/codigo";
import { dependenciasDoLink } from "@/lib/billing/link-de-pagamento/dependencias";
import { pagarPeloLink } from "@/lib/billing/link-de-pagamento/link";
import { emailDoAdminDaEmpresa } from "@/lib/cobranca/emails";
import { env } from "@/lib/env";
import { ipDoCliente, ipDoClienteParaInet } from "@/lib/http/ip-do-cliente";
import { termosDoPais } from "@/lib/legal/termos-do-pais";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function para(destino: string): Response {
  return new Response(null, {
    status: 303,
    headers: { Location: destino, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export async function POST(request: Request, contexto: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await contexto.params;
  if (!codigoBemFormado(token)) return new Response(null, { status: 404, headers: { "Referrer-Policy": "no-referrer" } });
  const pagina = `/pagar/${token}`;
  const requestId = request.headers.get("x-request-id") ?? undefined;
  // O limite usa o IP como chave (sem IP: o balde `sem-ip` de teto alto, em `pagarPeloLink`); a auditoria
  // grava numa coluna `inet`, e só recebe IP válido ou `null`, nunca o texto do balde.
  const ip = ipDoCliente(request.headers);
  const form = await request.formData().catch(() => null);
  const termos = form?.get("termos");

  const admin = createAdminClient();
  try {
    const r = await pagarPeloLink(
      {
        ...dependenciasDoLink(admin),
        urlDoApp: env.NEXT_PUBLIC_APP_URL,
        emailDoAdmin: (orgId) => emailDoAdminDaEmpresa(admin, orgId),
        termosVigentes: (pais) => termosDoPais(pais).versao,
      },
      { codigo: token, ip, termosAceitos: typeof termos === "string" ? termos : null },
    );
    if (r.tipo === "checkout") {
      await audit({
        action: "billing.payment_link_checkout_started",
        actorUserId: null,
        organizationId: r.organizationId,
        resourceType: "organization",
        resourceId: r.organizationId,
        // Nunca o código nem o hash: só o id da linha do link.
        metadata: { link_id: r.linkId, plan_code: r.planCode, ciclo: r.ciclo, modo: r.modo, termos_versao: r.termosVersao },
        requestId,
        ip: ipDoClienteParaInet(request.headers),
        userAgent: request.headers.get("user-agent"),
      });
      return para(r.url);
    }
    if (r.tipo === "termos") return para(`${pagina}?erro=termos`);
    if (r.tipo === "limitado") return para(`${pagina}?erro=limitado`);
    if (r.tipo === "sem_admin") {
      logger.warn("pagar_link_sem_admin", { requestId, organization_id: r.organizationId });
      return para(`${pagina}?erro=sem_admin`);
    }
    if (r.tipo === "recusado") {
      // Assinatura viva ou período pago: a página já mostra "Assinatura em dia" na volta.
      if (r.codigo === "assinatura_ativa" || r.codigo === "periodo_ou_cobranca_em_aberto") return para(pagina);
      logger.warn("pagar_link_checkout_recusado", { requestId, codigo: r.codigo });
      return para(`${pagina}?erro=falhou`);
    }
    return para(pagina);
  } catch (e) {
    logger.error("pagar_link_checkout_falhou", { requestId, erro: (e instanceof Error ? e.message : "desconhecido").slice(0, 120) });
    return para(`${pagina}?erro=falhou`);
  }
}
