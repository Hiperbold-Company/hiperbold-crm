import "server-only";

/** As dependências reais do link de pagamento: as mesmas peças do "Assinar" da Stripe, com a org do link. */
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { criarClienteStripePlanos } from "@/lib/billing/stripe/cliente";
import { dbDaStripePlanos } from "@/lib/billing/stripe/db-supabase";
import { vendaPelaStripe } from "@/lib/billing/stripe/rota";
import type { createAdminClient } from "@/lib/supabase/admin";

import { dbDoLink } from "./db-supabase";
import {
  JANELA_DO_LIMITE_S,
  LIMITE_DA_PAGINA_POR_IP,
  LIMITE_DO_PAGAMENTO_POR_IP,
  LIMITE_DO_PAGAMENTO_POR_ORG,
  type DependenciasDoLink,
} from "./link";

function tetoDaChave(chave: string): number {
  if (chave.startsWith("pagar-link-checkout-org:")) return LIMITE_DO_PAGAMENTO_POR_ORG;
  if (chave.startsWith("pagar-link-checkout:")) return LIMITE_DO_PAGAMENTO_POR_IP;
  return LIMITE_DA_PAGINA_POR_IP;
}

export function dependenciasDoLink(admin: ReturnType<typeof createAdminClient>): DependenciasDoLink {
  return {
    db: dbDoLink(admin),
    stripe: dbDaStripePlanos(admin),
    async venda(organizationId) {
      const v = await vendaPelaStripe(admin, organizationId);
      if (!v.ok) return v;
      return { ok: true, modo: v.config.modo, cliente: criarClienteStripePlanos({ chave: v.config.chave }) };
    },
    async limitar(chave) {
      return (await checkRateLimit(chave, tetoDaChave(chave), JANELA_DO_LIMITE_S)).allowed;
    },
  };
}
