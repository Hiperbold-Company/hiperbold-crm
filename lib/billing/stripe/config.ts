/**
 * Configuração da Stripe dos planos (D-253). Lida a cada chamada de
 * `lib/env.ts`; nunca devolve a chave para a tela nem para log: só o servidor
 * que vai chamar a Stripe recebe `chave`.
 *
 * Disponível SÓ com `STRIPE_PLANOS_ENABLED=true` e chave secreta/restrita
 * (`sk_`/`rk_`, teste ou produção). Fora disso, `habilitado: false` com o
 * motivo, e quem chama não faz nenhuma chamada de rede.
 */
import { env } from "@/lib/env";
import { modoDaChaveStripe, type ModoDaChaveStripe } from "@/lib/stripe/comum";

export interface FonteDaConfigStripePlanos {
  STRIPE_PLANOS_ENABLED: boolean;
  STRIPE_PLANOS_SECRET_KEY: string;
  STRIPE_PLANOS_WEBHOOK_SECRET: string;
}

export type ConfigStripePlanos =
  | { habilitado: true; chave: string; modo: ModoDaChaveStripe; segredoDoWebhook: string }
  | { habilitado: false; motivo: "desligada" | "sem_chave" | "chave_invalida" };

export function configDaStripePlanos(fonte: FonteDaConfigStripePlanos = env): ConfigStripePlanos {
  if (!fonte.STRIPE_PLANOS_ENABLED) return { habilitado: false, motivo: "desligada" };
  const chave = fonte.STRIPE_PLANOS_SECRET_KEY.trim();
  if (chave === "") return { habilitado: false, motivo: "sem_chave" };
  const modo = modoDaChaveStripe(chave);
  if (modo === null) return { habilitado: false, motivo: "chave_invalida" };
  return { habilitado: true, chave, modo, segredoDoWebhook: fonte.STRIPE_PLANOS_WEBHOOK_SECRET.trim() };
}

/**
 * A configuração só pela chave, sem exigir `ENABLED`: o portal (trocar cartão, cancelar) de quem já
 * assina segue aberto com a venda desligada (mesma decisão 18 do cancelar do Asaas).
 */
export function configDaChaveStripePlanos(fonte: FonteDaConfigStripePlanos = env): ConfigStripePlanos {
  return configDaStripePlanos({ ...fonte, STRIPE_PLANOS_ENABLED: true });
}

/** O modo pela chave, sem exigir `ENABLED`: o webhook precisa autenticar mesmo com a venda desligada. */
export function modoDaStripePlanos(fonte: FonteDaConfigStripePlanos = env): ModoDaChaveStripe | null {
  return modoDaChaveStripe(fonte.STRIPE_PLANOS_SECRET_KEY.trim());
}
