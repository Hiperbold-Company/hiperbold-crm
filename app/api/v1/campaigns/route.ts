/**
 * GET /api/v1/campaigns — a lista.
 * POST /api/v1/campaigns — cria um rascunho.
 *
 * Papel: `manager` para tudo. Disparar para uma lista de gente não é gesto de
 * `viewer` nem de `agent`, e a RLS de `campaigns` (migration 0375) exige o mesmo
 * papel — a porta HTTP e a do PostgREST concordam.
 *
 * Paginação: keyset sobre (created_at DESC, id DESC), o mesmo formato de
 * `lead-captures`.
 *
 * O POST aceita `Idempotency-Key: <uuid>` (recibo em `idempotency_keys`, via
 * `lib/api/idempotency.ts`): o assistente da tela repete o pedido quando a
 * resposta se perde, e sem a chave a repetição criava uma segunda campanha.
 */
import { legendaDoTextoPassaDoTeto } from "@/lib/campanhas/imagem";
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { chaveDaRequisicao, comIdempotencia } from "@/lib/api/idempotency";
import { fail, ok, falhaInterna } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { FILTRO_VAZIO } from "@/lib/campanhas/audiencia";
import { decidirConteudo, decidirVelocidade, lerModoDoCanal } from "@/lib/campanhas/conteudo-do-canal";
import { gravarPool } from "@/lib/campanhas/pool-de-numeros";
import {
  codificarCursor,
  criarCampanhaSchema,
  decodificarCursor,
  listarCampanhasSchema,
} from "@/lib/campanhas/schemas";
import { MENSAGEM_DA_JANELA_INVALIDA, MENSAGEM_DA_MEIA_JANELA } from "@/lib/campanhas/janela";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const COLUNAS_DA_LISTA =
  "id, name, status, channel_session_id, snapshot_total, snapshot_eligible, snapshot_excluded, " +
  "scheduled_at, started_at, completed_at, cancelled_at, created_at, created_by, " +
  "pipeline_id, stage_id, agent_id, message_mode, provider_template_name";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "campaigns" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const params = Object.fromEntries(new URL(req.url).searchParams.entries());
  const parsed = listarCampanhasSchema.safeParse(params);
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const q = parsed.data;

  const supabase = await createClient();
  let query = supabase
    .from("campaigns")
    .select(COLUNAS_DA_LISTA)
    .eq("organization_id", authz.org.orgId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(q.limit + 1);

  if (q.status) query = query.eq("status", q.status);
  if (q.cursor) {
    const c = decodificarCursor(q.cursor);
    if (!c) return fail("invalid_cursor", t("Cursor inválido."), 400, { requestId });
    query = query.or(`created_at.lt.${c.created_at},and(created_at.eq.${c.created_at},id.lt.${c.id})`);
  }

  const { data, error } = await query;
  if (error) return falhaInterna("internal_error", error, { requestId });

  const linhas = data ?? [];
  const temMais = linhas.length > q.limit;
  const pagina = temMais ? linhas.slice(0, q.limit) : linhas;
  const ultima = pagina[pagina.length - 1] as { created_at: string; id: string } | undefined;

  return ok(pagina, {
    requestId,
    meta: {
      cursor: temMais && ultima ? codificarCursor(ultima) : null,
      has_more: temMais,
    },
  });
}

export async function POST(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "campaigns" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org } = authz;

  const parsed = criarCampanhaSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    // A recusa da janela já vem com a frase da tela; o resto segue genérico.
    const daJanela = parsed.error.issues.find(
      (i) => i.message === MENSAGEM_DA_MEIA_JANELA || i.message === MENSAGEM_DA_JANELA_INVALIDA,
    );
    return fail("validation_failed", t(daJanela?.message ?? "Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const entrada = parsed.data;
  const chave = chaveDaRequisicao(req);
  if (chave !== null && !z.string().uuid().safeParse(chave).success) {
    return fail("validation_failed", t("Idempotency-Key deve ser um UUID."), 400, { requestId });
  }

  // Client ADMIN na escrita, e não o da sessão: a migration 0375 concede ao
  // papel `authenticated` apenas SELECT (a tela lê; só o servidor escreve), e o
  // PostgREST com o JWT do usuário recebe "permission denied for table
  // campaigns" — medido na VPS em 19/09/2026, pela tela. O isolamento não se
  // perde: `org.orgId` vem do `requireRole()` acima, nunca do corpo, e entra
  // explicitamente em toda consulta abaixo.
  const supabase = createAdminClient();
  // A conexão é conferida CONTRA A ORGANIZAÇÃO: a FK composta da 0375 recusaria
  // o número de outro tenant, mas a recusa do banco chegaria como erro genérico.
  const canal = await lerModoDoCanal(supabase, org.orgId, entrada.channel_session_id);
  if (!canal.existe) {
    return fail(
      "campanha_canal_indisponivel",
      t("Escolha uma conexão de WhatsApp desta organização."),
      409,
      { requestId },
    );
  }
  // O conteúdo segue o que o número aceita: texto livre no QR, modelo aprovado
  // no oficial (migration 0710). O modelo escolhido é conferido inteiro aqui.
  const conteudo = await decidirConteudo(supabase, {
    organizationId: org.orgId,
    channelSessionId: entrada.channel_session_id,
    extras: entrada.channel_session_ids ?? [],
    modoDoCanal: canal.modo,
    // A imagem sobe depois da criação: o aviso deixa o cabeçalho de imagem sem
    // origem no rascunho. Preparar confere de novo com a imagem gravada.
    imagemDaCampanha: entrada.imagem_a_seguir === true,
    pedido: entrada,
  });
  if (!conteudo.ok) {
    return fail(conteudo.codigo, t(conteudo.mensagem), conteudo.status, { requestId });
  }
  // Com imagem a caminho, o texto vira legenda e a legenda do WhatsApp vai até
  // 1024 caracteres (D-251). Sem imagem o teto segue 4096 (schema). Mesma régua
  // do PATCH; no modelo aprovado não há texto livre para medir.
  if (
    entrada.imagem_a_seguir === true &&
    conteudo.modo !== "template" &&
    legendaDoTextoPassaDoTeto(entrada.message_body ?? "", entrada.split_messages === true)
  ) {
    return fail(
      "campanha_conteudo_invalido",
      t("Com imagem, o texto vira legenda e vai até 1024 caracteres."),
      422,
      { requestId, details: { motivo: "legenda_longa" } },
    );
  }
  // Rápida só com modelo aprovado (migration 0711).
  const velocidade = decidirVelocidade({ pedida: entrada.velocidade, atual: "gradual", modo: conteudo.modo });
  if (!velocidade.ok) {
    return fail(velocidade.codigo, t(velocidade.mensagem), velocidade.status, { requestId });
  }

  // A faixa do intervalo (migration 1091), mesma regra do PATCH: só no texto
  // livre e com mínimo de 1 minuto. Conferida aqui para o CHECK do banco nunca
  // virar 500.
  const variacao = entrada.intervalo_variacao_segundos ?? 0;
  if (variacao > 0 && conteudo.modo !== "text") {
    return fail(
      "validation_failed",
      t("O intervalo aleatório é só do número por QR. Tire a variação para usar modelo aprovado."),
      422,
      { requestId, details: { motivo: "variacao_no_modelo" } },
    );
  }
  if (variacao > 0 && (entrada.intervalo_segundos == null || entrada.intervalo_segundos < 60)) {
    return fail(
      "validation_failed",
      t("O intervalo aleatório precisa de um mínimo de pelo menos 1 minuto."),
      422,
      { requestId, details: { motivo: "variacao_sem_intervalo" } },
    );
  }

  // Só a ESCRITA entra no recibo: as conferências acima são leitura, e uma
  // recusa delas não pode virar resposta gravada por 24h para a mesma chave.
  const executar = async (): Promise<{ resposta: Record<string, unknown>; status: number }> => {
    const { data, error } = await supabase
      .from("campaigns")
      .insert({
        organization_id: org.orgId,
        name: entrada.name,
        description: entrada.description ?? null,
        channel_session_id: entrada.channel_session_id,
        message_body: conteudo.modo === "template" ? null : (entrada.message_body ?? null),
        ...conteudo.colunas,
        base_legal: entrada.base_legal,
        lia_ref: entrada.lia_ref ?? null,
        audience_filter: entrada.audience_filter ?? FILTRO_VAZIO,
        intervalo_segundos: entrada.intervalo_segundos ?? null,
        intervalo_variacao_segundos: variacao,
        janela_inicio_hora: entrada.janela_inicio_hora ?? null,
        janela_fim_hora: entrada.janela_fim_hora ?? null,
        teto_diario: entrada.teto_diario ?? null,
        teto_horario: entrada.teto_horario ?? null,
        velocidade: velocidade.velocidade,
        split_messages: entrada.split_messages ?? false,
        pipeline_id: entrada.pipeline_id ?? null,
        stage_id: entrada.stage_id ?? null,
        agent_id: entrada.agent_id ?? null,
        created_by: user.id,
      })
      .select(COLUNAS_DA_LISTA)
      .single();
    // Lança, e não responde: dentro do recibo de idempotência, lançar LIBERA a
    // reserva — a retentativa com a mesma chave cria de novo, em vez de 409.
    if (error || !data) throw new FalhaNaCriacao(error ?? "campanha_nao_criada");

    const criada = data as unknown as { id: string };
    if ((entrada.channel_session_ids ?? []).length > 0) {
      // Falha do pool NÃO derruba a criação: a campanha existe e fala pelo número
      // principal. Devolver erro aqui faria o operador achar que nada foi criado
      // e criar de novo.
      try {
        await gravarPool(supabase, {
          organizationId: org.orgId,
          campanhaId: criada.id,
          principal: entrada.channel_session_id,
          extras: entrada.channel_session_ids ?? [],
        });
      } catch {
        // O texto real já foi para o log do Supabase; a tela mostra o pool salvo
        // quando recarrega, que é a fonte da verdade.
      }
    }

    void audit({
      action: "campaign.created",
      actorUserId: user.id,
      organizationId: org.orgId,
      resourceType: "campaign",
      resourceId: criada.id,
      requestId,
      metadata: {
        base_legal: entrada.base_legal,
        numeros: 1 + (entrada.channel_session_ids ?? []).length,
        modo: conteudo.modo,
        ...(conteudo.colunas.provider_template_name ? { modelo: conteudo.colunas.provider_template_name } : {}),
      },
    });

    return { resposta: data as unknown as Record<string, unknown>, status: 201 };
  };

  try {
    if (chave === null) {
      const criada = await executar();
      return ok(criada.resposta, { requestId, status: 201 });
    }
    const desfecho = await comIdempotencia<Record<string, unknown>>({
      // Servidor, não a sessão: `idempotency_keys` não é legível nem gravável por `authenticated`.
      db: supabase,
      organizationId: org.orgId,
      endpoint: "/api/v1/campaigns",
      chave,
      ator: `user:${user.id}`,
      corpo: entrada,
      executar,
    });
    if (desfecho.tipo === "conflito") {
      return fail(
        "idempotency_conflict",
        t("Esta chave de idempotência já foi usada com outro conteúdo."),
        409,
        { requestId },
      );
    }
    if (desfecho.tipo === "em_curso") {
      return fail(
        "idempotency_in_progress",
        t("A mesma requisição ainda está em curso. Tente de novo em instantes."),
        409,
        { requestId },
      );
    }
    // Replay: a MESMA resposta da primeira execução (e o mesmo 201), sem criar de novo.
    return ok(desfecho.resposta, { requestId, status: 201 });
  } catch (erro) {
    if (erro instanceof FalhaNaCriacao) return falhaInterna("internal_error", erro.causa, { requestId });
    throw erro;
  }
}

/** O insert da campanha falhou — lançado de dentro do recibo para liberar a reserva. */
class FalhaNaCriacao extends Error {
  constructor(readonly causa: unknown) {
    super("campanha_nao_criada");
  }
}
