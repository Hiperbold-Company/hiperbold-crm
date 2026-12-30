import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/conversations/[id]/produtos — manda um ou mais produtos do catálogo com foto.
 *
 * O texto é montado AQUI, dos dados do banco, pela mesma função que a tela usa na prévia. Cada mensagem
 * sai pelo `sendMessageHandler`, com a autorização, a visibilidade da conversa e a auditoria dele.
 *
 * Só sessão: o caminho não está em `lib/auth/public-paths.ts`, então chave `dsk_…` não chega aqui.
 *
 * `Idempotency-Key` é obrigatório: um clique repetido devolve o resultado do primeiro.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import {
  copiarFotoNoStorage,
  copiarFotosDoProduto,
  LIMITE_DA_LEGENDA,
} from "@/lib/agent-engine/agent/fotos-do-produto";
import { chaveDaRequisicao, comIdempotencia, identidadeDoAtor } from "@/lib/api/idempotency";
import type { Actor } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { fail, ok } from "@/lib/api/wrappers";
import { knobsDoCanal } from "@/lib/automation/janela-do-canal";
import { pausaEntreBaloes } from "@/lib/campanhas/baloes";
import { enviarProdutos, idDaMensagemDoProduto } from "@/lib/catalogo/enviar-produtos";
import { montarMensagemDoProduto } from "@/lib/catalogo/mensagem-do-produto";
import { anexosOferecidos } from "@/lib/channels/capabilities";
import { estadoDaJanela } from "@/lib/channels/janela";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { assumirConversaAposEnvio } from "@/lib/inbox/assumir-conversa-apos-envio";
import { motivoDoContato } from "@/lib/inbox/motivo-do-envio-bloqueado";
import { logger } from "@/lib/logger";
import { configAssinatura, linhaDeAssinatura } from "@/lib/messaging/assinatura";
import { reenvioDaMensagem } from "@/lib/messaging/reenvio";
import { exigirPermissao } from "@/lib/permissoes/servidor";
import {
  envioDeProdutosSchema,
  type FotosDoEnvio,
  type ResultadoDoEnvioDeProdutos,
} from "@/lib/schemas/envio-de-produtos";
import type { Produto } from "@/lib/schemas/produtos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";

export const dynamic = "force-dynamic";

const ENDPOINT = "POST /api/v1/conversations/[id]/produtos";

/** Quantas fotos de cada produto, na ordem da tela. `undefined` = todas. */
const QUANTAS_FOTOS: Record<FotosDoEnvio, number | undefined> = { nenhuma: 0, capa: 1, todas: undefined };

type ProdutoLido = Pick<
  Produto,
  "id" | "nome" | "codigo" | "descricao" | "preco_cents" | "moeda" | "origem" | "fotos"
>;

const esperar = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  // A mesma capacidade de `POST /api/v1/messages`.
  const authz = await exigirPermissao("chat.responder", { requestId, resource: "messages" });
  if (!authz.ok) return authz.response;
  const { user, org } = authz;
  const orgId = org.orgId;
  const t = (texto: string) => traduzir(texto, user.idioma);
  const naoEncontrada = () => fail("not_found", t("Conversa não encontrada."), 404, { requestId });

  const { id: conversationId } = await params;
  if (!z.string().uuid().safeParse(conversationId).success) return naoEncontrada();

  const chave = chaveDaRequisicao(req);
  if (!z.string().uuid().safeParse(chave).success || chave === null) {
    return fail("validation_error", t("Idempotency-Key deve ser UUID"), 400, { requestId });
  }

  const parsed = envioDeProdutosSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const input = parsed.data;

  // A conversa pela SESSÃO (RLS), antes de qualquer cópia: a cópia da foto é por service role.
  const supabase = await createClient();
  const { data: linha, error: erroDaConversa } = await supabase
    .from("conversations")
    .select("id, channel_session_id, last_inbound_at, contacts:contact_id(is_blocked), channel_sessions:channel_session_id(provider)")
    .eq("organization_id", orgId)
    .eq("id", conversationId)
    .maybeSingle();
  if (erroDaConversa) {
    return fail("internal_error", t("Erro inesperado. Tente novamente."), 500, { requestId });
  }
  if (!linha) return naoEncontrada();
  const conversa = linha as unknown as {
    channel_session_id: string;
    last_inbound_at: string | null;
    contacts: { is_blocked: boolean } | null;
    channel_sessions: { provider: string | null } | null;
  };

  const actor: Actor = { type: "user", id: user.id, role: org.role };

  const executar = async (): Promise<{ resposta: ResultadoDoEnvioDeProdutos; status: number }> => {
    // As travas que a tela de envio já mostra, conferidas antes de copiar foto. Ficam aqui dentro para a
    // repetição de um pedido que já saiu receber o resultado dele, e não a recusa de agora.
    const bloqueio = motivoDoContato({ is_blocked: conversa.contacts?.is_blocked }, t);
    if (bloqueio) throw new ApiError(403, "forbidden", undefined, requestId, bloqueio);
    if (estadoDaJanela(conversa.channel_sessions?.provider, conversa.last_inbound_at, new Date()).tipo === "fechada") {
      throw new ApiError(
        422,
        "janela_fechada",
        undefined,
        requestId,
        t("A janela de 24 horas fechou. Envie um modelo aprovado ou aguarde o cliente escrever."),
      );
    }

    const { data, error } = await supabase
      .from("catalog_products")
      .select("id, nome, codigo, descricao, preco_cents, moeda, origem, fotos")
      .eq("organization_id", orgId)
      .eq("ativo", true)
      .in("id", input.product_ids);
    if (error) {
      throw new ApiError(500, "internal_error", undefined, requestId, t("Erro inesperado. Tente novamente."));
    }
    const lidos = new Map(((data ?? []) as unknown as ProdutoLido[]).map((p) => [p.id, p]));
    if (input.product_ids.some((id) => !lidos.has(id))) {
      throw new ApiError(
        422,
        "produto_nao_encontrado",
        undefined,
        requestId,
        t("Um dos produtos não está mais disponível no catálogo. Nada foi enviado."),
      );
    }

    const admin = createAdminClient();
    const aceitaImagem = anexosOferecidos(conversa.channel_sessions?.provider).imagem;
    const maximo = aceitaImagem ? QUANTAS_FOTOS[input.fotos] : 0;
    const [knobs, limiteDaLegenda] = await Promise.all([
      knobsDoCanal(admin, orgId, conversa.channel_session_id),
      tetoDaLegenda(),
    ]);
    const noStorage = copiarFotoNoStorage(logger);
    // Storage fora do ar também é "a foto não copiou": o texto sai e a tela avisa.
    const copiar = (origem: string, destino: string) => noStorage(origem, destino).catch(() => false);
    const locale = tagDeIdioma(user.idioma);
    let assumiu = false;

    const produtos = await enviarProdutos(
      input.product_ids.map((id) => {
        const p = lidos.get(id)!;
        return { id, nome: p.nome, texto: montarMensagemDoProduto(p, input.quantidade ?? 1, locale, t) };
      }),
      {
        limiteDaLegenda,
        pausa: () => pausaEntreBaloes(knobs),
        sleep: esperar,
        agora: Date.now,
        prepararFotos: ({ id }) =>
          copiarFotosDoProduto(copiar, {
            tenantId: orgId,
            conversationId,
            produtoId: id,
            fotos: lidos.get(id)!.fotos,
            maximo,
          }),
        enviar: async ({ id }, { texto, foto }) => {
          const mensagem = await sendMessageHandler(
            supabase,
            {
              organization_id: orgId,
              actor,
              requestId,
              idioma: user.idioma,
              internalMessageId: idDaMensagemDoProduto([
                orgId,
                user.id,
                conversationId,
                chave,
                id,
                texto || (foto?.storagePath ?? ""),
              ]),
            },
            {
              conversation_id: conversationId,
              type: foto ? "image" : "text",
              ...(foto ? { media_storage_path: foto.storagePath, media_mime: foto.mime } : {}),
              ...(texto !== "" ? { body: texto } : {}),
            },
            // A sessão não escreve em `messages` (migration 1269), como na rota de mensagens.
            admin,
          );
          if (!assumiu && mensagem.status !== "failed") {
            assumiu = true;
            await assumirConversaAposEnvio({
              supabase,
              organizationId: orgId,
              actor,
              requestId,
              via: "session",
              conversationId,
              status: mensagem.status,
            });
          }
          // Falha (ou espera sem motivo) que a régua do reenvio não dá por segura: pode ter chegado.
          const semDesfecho = mensagem.status === "failed" || mensagem.status === "queued";
          const seguro =
            reenvioDaMensagem(mensagem, { userId: user.id, podeReenviarDeOutros: false }) === "seguro";
          return { status: mensagem.status, incerta: semDesfecho && !seguro };
        },
      },
    );
    return { resposta: { canal_sem_imagem: !aceitaImagem, produtos }, status: 201 };
  };

  /** O nome do atendente entra na legenda pelo handler: desconta do teto do WhatsApp. */
  const tetoDaLegenda = async (): Promise<number> => {
    const { data } = await supabase.from("organizations").select("settings").eq("id", orgId).maybeSingle();
    const config = configAssinatura((data as { settings?: unknown } | null)?.settings);
    if (!config.humanos) return LIMITE_DA_LEGENDA;
    const nome = (await nomesDosAtendentes([user.id])).get(user.id) ?? null;
    return LIMITE_DA_LEGENDA - (linhaDeAssinatura(config, "user", nome)?.length ?? 0);
  };

  try {
    const desfecho = await comIdempotencia<ResultadoDoEnvioDeProdutos>({
      db: createAdminClient(),
      organizationId: orgId,
      endpoint: ENDPOINT,
      chave,
      ator: identidadeDoAtor(actor),
      corpo: { conversation_id: conversationId, ...input },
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
    return ok(desfecho.resposta, { status: 201, requestId });
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, { requestId, details: err.details });
    }
    throw err;
  }
}
