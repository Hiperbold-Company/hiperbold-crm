import "server-only";

/** As dependências reais do link de pagamento: as mesmas peças do "Assinar" da Stripe, com a org do link. */
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { criarClienteStripePlanos } from "@/lib/billing/stripe/cliente";
import { dbDaStripePlanos } from "@/lib/billing/stripe/db-supabase";
import { vendaPelaStripe } from "@/lib/billing/stripe/rota";
import type { createAdminClient } from "@/lib/supabase/admin";

import { dbDoLink } from "./db-supabase";
import { JANELA_DO_LIMITE_S, type DependenciasDoLink } from "./link";

export function dependenciasDoLink(admin: ReturnType<typeof createAdminClient>): DependenciasDoLink {
  return {
    db: dbDoLink(admin),
    stripe: dbDaStripePlanos(admin),
    async venda(organizationId) {
      const v = await vendaPelaStripe(admin, organizationId);
      if (!v.ok) return v;
      return { ok: true, modo: v.config.modo, cliente: criarClienteStripePlanos({ chave: v.config.chave }) };
    },
    async limitar(chave, teto) {
      return (await checkRateLimit(chave, teto, JANELA_DO_LIMITE_S)).allowed;
    },
  };
}
