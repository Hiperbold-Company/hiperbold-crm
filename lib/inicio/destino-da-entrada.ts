import { CAMINHO_DA_ASSINATURA, organizacaoSemPlano } from "@/lib/billing/assinatura/sem-plano";
import type { AuthUser, ActiveOrg } from "@/lib/auth/types";
import { carregarDadosDosPrimeirosPassos } from "@/lib/inicio/carregar";
import { CAMINHO_DO_INICIO, entrarNoInicio, papelRecebeOInicio } from "@/lib/inicio/entrada";
import { primeirosPassos } from "@/lib/inicio/primeiros-passos";
import { homeDaInterface } from "@/lib/navigation/interface";
import { compraPeloClienteDisponivel } from "@/lib/onboarding/precisa-pagar";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Para onde `/app` leva: assinatura (sem plano), Início (passo obrigatório faltando) ou a home da
 * interface. UMA decisão para os dois lugares que a usam, a página e o layout: se divergissem, uma
 * das entradas pularia a tela de assinatura.
 */
export async function destinoDaEntrada(user: AuthUser, org: ActiveOrg | null): Promise<string> {
  const admin = createAdminClient();
  // D-094: a entrada de /app também vale na navegação interna, em que o layout não roda de novo.
  if (org && !user.support && (await organizacaoSemPlano(admin, org.orgId))) return CAMINHO_DA_ASSINATURA;
  // Hiperbold (15/10/2026): com a compra pelo cliente ligada, pago o plano, o CRM abre no Início
  // enquanto faltar um passo OBRIGATÓRIO (`lib/inicio/entrada.ts`). Só o admin da empresa passa por
  // aqui (a leitura só roda para quem pode receber o Início); compra desligada: nada muda.
  if (org && !user.support && papelRecebeOInicio(org.role) && (await compraPeloClienteDisponivel(admin))) {
    const dados = await carregarDadosDosPrimeirosPassos(admin, org.orgId, user.id, true);
    const { contagem } = primeirosPassos(dados);
    if (
      entrarNoInicio({
        compraLigada: dados.compraLigada,
        papel: org.role,
        suporte: false,
        obrigatoriosFaltando: contagem.obrigatoriosFaltando,
      })
    ) {
      return CAMINHO_DO_INICIO;
    }
  }
  return homeDaInterface(org?.interface_settings, user.is_platform_admin && !user.support, org?.role ?? null);
}
