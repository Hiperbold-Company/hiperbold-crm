/**
 * NO "SÓ OS SEUS", O NEGÓCIO QUE O ATENDENTE CRIA É DELE (#2547): a regra única da tela, da
 * importação e da retomada.
 *
 * Em `visibility_mode = 'own'` a policy de `crm_leads` recusa (403) ao atendente a linha que chega
 * sem dono: ele não a enxergaria depois. Sem responsável pedido, o responsável é quem cria. Vale só
 * para a SESSÃO de um atendente; gerente e administrador enxergam a empresa inteira, e o token cria
 * como sempre. O modo e a carteira vêm do banco, pela organização da sessão, nunca do corpo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ApiError } from "@/lib/api/types";
import { somenteOProprio, type VisibilityMode } from "@/lib/auth/types";
import { carteiraDoContato } from "@/lib/carteira/dono";
import { MOTIVO_DA_RECUSA, recusaNegocioNaCarteiraDeOutro } from "@/lib/carteira/negocio-novo";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { EU_NAO_RECEBO_NEGOCIO, naoRecebeAtendimento } from "@/lib/team/recebe-atendimento";

export interface CriadorNoModoOwn {
  /** A pessoa está marcada para não receber atendimento (migration 1322). */
  naoRecebe: boolean;
  /**
   * O dono do negócio novo deste contato: quem cria. Lança 403 quando o cliente é da carteira de um
   * colega (#2591, regra 4), 422 quando quem cria não recebe atendimento e 500 quando a carteira não pôde ser lida.
   */
  donoPara(contactId: string | null | undefined): Promise<string>;
}

function carteiraIlegivel(p: { requestId: string; idioma?: Idioma }): ApiError {
  return new ApiError(
    500,
    "internal_error",
    undefined,
    p.requestId,
    traduzir("Não foi possível conferir a carteira do cliente. Tente de novo.", p.idioma ?? "pt-BR"),
  );
}

/**
 * `null` = a regra não vale (outro papel ou outro modo): crie como sempre.
 *
 * `admin` é service-role: a organização vai em todo filtro. Leitura do modo que falha RECUSA
 * (500): a RLS confere o dono do negócio, não a carteira, e seguir sem a regra abriria o cliente de um colega.
 */
export async function criadorNoModoOwn(
  admin: SupabaseClient,
  p: { organizationId: string; userId: string; papel: string; requestId: string; idioma?: Idioma },
): Promise<CriadorNoModoOwn | null> {
  if (p.papel !== "agent") return null;
  const { data, error } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", p.organizationId)
    .maybeSingle();
  if (error) {
    logger.error("leads.create: leitura do modo de visibilidade falhou; negócio recusado", {
      requestId: p.requestId,
      orgId: p.organizationId,
      error: error.message,
    });
    throw carteiraIlegivel(p);
  }
  const modo = (data?.settings as { visibility_mode?: VisibilityMode } | null | undefined)?.visibility_mode;
  if (!somenteOProprio(modo)) return null;

  const idioma = p.idioma ?? "pt-BR";
  const naoRecebe = await naoRecebeAtendimento(admin, p.organizationId, p.userId);
  return {
    naoRecebe,
    async donoPara(contactId) {
      // Dono que não conta mais (saiu, virou viewer, não recebe) vale como cliente sem carteira.
      const carteira = await carteiraDoContato(admin, p.organizationId, contactId).catch((err: unknown) => {
        logger.error("leads.create: leitura da carteira do cliente falhou; negócio recusado", {
          requestId: p.requestId,
          orgId: p.organizationId,
          error: err instanceof Error ? err.message : "erro",
        });
        throw carteiraIlegivel(p);
      });
      if (
        recusaNegocioNaCarteiraDeOutro({
          modo,
          criadorId: p.userId,
          donoDaCarteira: carteira.qualificado ? carteira.dono : null,
        })
      ) {
        throw new ApiError(
          403,
          "carteira_de_outro_vendedor",
          undefined,
          p.requestId,
          traduzir(MOTIVO_DA_RECUSA, idioma),
        );
      }
      // Quem não recebe atendimento não vira o dono, e sem dono ele não enxergaria o negócio.
      if (naoRecebe) {
        throw new ApiError(422, "validation_failed", undefined, p.requestId, traduzir(EU_NAO_RECEBO_NEGOCIO, idioma));
      }
      return p.userId;
    },
  };
}
