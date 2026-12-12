/**
 * POST /api/v1/campaigns/preview — quantos, quem, e quem fica de fora.
 *
 * Não grava nada. Usa as MESMAS funções da preparação (`preverAudiencia` chama a
 * mesma consulta e a mesma classificação): prévia que mede por outro caminho é
 * prévia que mente, e a mentira só aparece depois do envio.
 *
 * É POST porque o filtro é um objeto — não porque muda alguma coisa.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { conferirModeloDaCampanha } from "@/lib/campanhas/modelo-da-conexao";
import { preverAudiencia, type ModeloPreparado } from "@/lib/campanhas/preparacao";
import { TETO_DA_LEGENDA } from "@/lib/campanhas/imagem";
import { previaSchema } from "@/lib/campanhas/schemas";
import { TEXTO_DA_EXCLUSAO } from "@/lib/campanhas/tipos";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<Response> {
  // Guarda de suporte num handler que NÃO escreve: o gate
  // `tests/unit/suporte-cobertura-de-efeitos.test.ts` mede por MÉTODO, não por
  // efeito, e a exceção custaria mais que a restrição — uma sessão de suporte
  // não poder contar a prévia é um incômodo; um POST sem guarda por engano é
  // escrita em nome de outra pessoa.
  const negado = await requireSupportWrite();
  if (negado) return negado;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "campaigns" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const parsed = previaSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Escolha pelo menos um critério de público."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  // Admin client com filtro explícito de organização (resolvida do papel, nunca
  // do corpo): a prévia varre contatos da organização inteira, inclusive os que
  // o usuário não veria por outro caminho — e é isso que ela precisa contar.
  const admin = createAdminClient();
  try {
    // Com modelo, quem sai por "falta um dado" é decidido pelo MAPA de variáveis
    // — a mesma conferência de salvar e de preparar. Modelo que ainda não serve
    // (mapa incompleto) não derruba a prévia: ela conta pelo público, e a tela
    // já mostra o que falta no mapa.
    let modelo: ModeloPreparado | undefined;
    if (parsed.data.modelo) {
      const m = parsed.data.modelo;
      // Migration 1091: a imagem SALVA da campanha é o cabeçalho de imagem do
      // modelo, e o mapa não precisa de origem para ele.
      // A imagem ainda por subir (criação, ou edição antes de salvar) vem pelo
      // aviso: a prévia só conta, e preparar confere de novo com a gravada.
      let cabecalhoPelaImagemDaCampanha = parsed.data.imagem_a_seguir === true;
      if (!cabecalhoPelaImagemDaCampanha && parsed.data.campaign_id) {
        const { data: daCampanha } = await admin
          .from("campaigns")
          .select("media_storage_path")
          .eq("organization_id", authz.org.orgId)
          .eq("id", parsed.data.campaign_id)
          .maybeSingle();
        cabecalhoPelaImagemDaCampanha = Boolean((daCampanha as { media_storage_path?: string | null } | null)?.media_storage_path);
      }
      const conferencia = await conferirModeloDaCampanha(
        admin,
        {
          organizationId: authz.org.orgId,
          channelSessionId: m.channel_session_id,
          name: m.name,
          language: m.language,
        },
        m.variables,
        { cabecalhoPelaImagemDaCampanha },
      );
      if (conferencia.ok) {
        modelo = {
          definicao: conferencia.definicao,
          contrato: conferencia.contrato,
          variaveis: m.variables,
          cabecalhoPelaImagemDaCampanha,
        };
      }
    }
    const resumo = await preverAudiencia(admin, {
      organizationId: authz.org.orgId,
      filtro: parsed.data.audience_filter,
      corpo: parsed.data.message_body,
      agora: new Date(),
      campanhaId: parsed.data.campaign_id,
      ...(modelo ? { modelo } : {}),
      // D-251: campanha de texto com imagem — a mesma régua da legenda da preparação.
      ...(!parsed.data.modelo && parsed.data.com_imagem === true
        ? { tetoDoTexto: TETO_DA_LEGENDA, dividir: parsed.data.dividir === true }
        : {}),
    });
    return ok(
      {
        ...resumo,
        // O motivo vai junto com a frase: a tela mostra "12 pediram para não
        // receber", não "12 opt_out".
        legenda: TEXTO_DA_EXCLUSAO,
      },
      { requestId },
    );
  } catch (err) {
    // O texto real do erro sobe (Regra nº 1): "falha na operação" mandaria o
    // operador adivinhar qual filtro está errado.
    return fail("internal_error", err instanceof Error ? err.message : String(err), 500, {
      requestId,
    });
  }
}
