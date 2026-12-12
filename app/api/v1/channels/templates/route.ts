import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
/**
 * GET   /api/v1/channels/templates — o espelho local + o CONTRATO derivado de cada um.
 * POST  /api/v1/channels/templates — sincroniza com a Graph API; e CRIA, EDITA ou APAGA
 *                                    uma definição pelo CRM (#3635).
 * PATCH /api/v1/channels/templates — salva (ou esquece) o link da mídia de um modelo.
 *
 * O contrato vai derivado no payload, e não guardado no banco, de propósito: guardar
 * o derivado criaria a segunda fonte da verdade que esta fase inteira existe para
 * eliminar. A tela e o montador de envio chamam a MESMA `deriveTemplateContract`.
 *
 * Nenhum campo aqui é "quantidade de parâmetros". O número é consequência dos slots;
 * se algum dia aparecer um campo editável com esse nome, o desenho vazou.
 *
 * ─── Criar/editar/apagar: o modelo pertence à CONTA (#3635) ─────────────────
 *
 * Até aqui quem usa o canal oficial DIRETO saía do CRM, criava no Gerenciador do
 * WhatsApp, esperava a aprovação e voltava para "Sincronizar" — enquanto o canal
 * de parceiro já fazia tudo pela tela. As três ações entram nesta rota pelo
 * mesmo motivo que o sync já está nela: terminam no espelho, e separá-las
 * obrigaria a tela a saber que criar também sincroniza.
 *
 * A plataforma é chamada pelo MESMO cliente do parceiro
 * (`lib/channels/templates-graph.ts`), parametrizado por host/token; o que muda
 * aqui é a credencial, que é a da SESSÃO oficial (`resolveMetaCreds`) e a WABA
 * dela (`metaWabaDoNumero`). Aprovação e sincronização não mudaram.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok, falhaInterna } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import {
  acaoApagarSchema,
  acaoEditarSchema,
  executarGestao,
  linhasDoModeloNaConexao,
  type EscopoDaGestao,
} from "@/lib/channels/gestao-de-modelos";
import { resolveMetaCreds } from "@/lib/channels/meta/credentials";
import { metaSessionForOrg } from "@/lib/channels/meta/session";
import { idDaConexaoNaQuery, recusaSeConexaoOficialAmbigua } from "@/lib/channels/meta/sessao-oficial-viva";
import { componentesDoModeloSchema } from "@/lib/channels/meta/modelo-json";
import { metaCloudTemplateOps } from "@/lib/channels/meta/templates";
import { normalizeRejectedReason } from "@/lib/channels/meta/webhook";
import { deriveTemplateContract, describeAddress } from "@/lib/channels/meta/template-contract";
import { slotKey } from "@/lib/channels/meta/build-components";
import { syncTemplates } from "@/lib/channels/meta/template-sync";
import { mesclarValoresSalvos } from "@/lib/channels/meta/valores-salvos";
import { ErroDeModelosDaGraph, erroDePermissaoDeGestao } from "@/lib/channels/templates-graph";
import { problemasDoModelo, textoDoProblema } from "@/lib/channels/limites-do-modelo";
import { lerConteudo } from "@/lib/channels/template-conteudo";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Um template pronto para a tela: o que a Meta diz + o contrato derivado. */
export interface TemplateView {
  name: string;
  language: string;
  status: string;
  category: string | null;
  rejectedReason: string | null;
  qualityScore: string | null;
  parameterFormat: string;
  contractHash: string;
  syncedAt: string;
  slots: Array<{
    key: string;
    expects: string;
    onde: string;
    /**
     * A chave de `template_values` para ESTE slot, montada por `slotKey` — a
     * mesma função que o montador do payload de envio usa.
     *
     * A `key` sozinha não endereça: um carrossel de dois cards tem dois slots
     * com a mesma `key`, e um cabeçalho de mídia colide com o `{{1}}` do corpo.
     * A tela teria de remontar o prefixo a partir de `onde`, que é rótulo
     * humano ("cabeçalho", "botão 1 (url)") e não sobrevive a isso. Montar a
     * chave de dois jeitos é o mismatch voltando pela porta dos fundos.
     */
    valueKey: string;
  }>;
  /**
   * Texto de cada componente que carrega parâmetro, INTEIRO e uma vez só.
   * Antes a tela mostrava o corpo repetido a cada slot, cada linha destacando o
   * seu e deixando o vizinho cru — correto e ilegível. A UI marca os `{{n}}`.
   */
  previews: Array<{ onde: string; text: string }>;
  /** A definição crua — de onde sai o texto que vai no corpo do envio. */
  components: unknown[];
  /**
   * Links de mídia que o operador salvou para este modelo, na chave de
   * `template_values`. O painel da janela fechada pré-preenche com eles.
   */
  savedValues: Record<string, string>;
  /**
   * O modelo é DA CONTA OFICIAL desta conexão — o único que esta tela pode
   * editar ou apagar. O espelho é da organização inteira: o modelo do parceiro
   * aparece na lista, mas editar/apagar aqui miraria a WABA oficial pelo nome.
   */
  daConexao: boolean;
}

/** Textos com placeholder, achatados (inclui os de dentro de card de carrossel). */
function textPreviews(components: unknown): Array<{ onde: string; text: string }> {
  const out: Array<{ onde: string; text: string }> = [];
  const visita = (lista: unknown, prefixo: string) => {
    if (!Array.isArray(lista)) return;
    for (const c of lista as Array<Record<string, unknown>>) {
      const tipo = String(c.type ?? "").toUpperCase();
      if (Array.isArray(c.cards)) {
        (c.cards as Array<Record<string, unknown>>).forEach((card, i) =>
          visita(card.components, `card ${i + 1} › `),
        );
        continue;
      }
      const texto = typeof c.text === "string" ? c.text : "";
      if (!texto.includes("{{")) continue;
      out.push({ onde: `${prefixo}${tipo === "HEADER" ? "cabeçalho" : "corpo"}`, text: texto });
    }
  };
  visita(components, "");
  return out;
}

type OrgGate =
  /** `userId` só é usado no audit das ações de escrita (#3635). */
  | { autorizado: true; orgId: string; userId: string; idioma: Idioma }
  | { autorizado: false; resposta: NextResponse };

/**
 * Quem pode ──────────────────────────────────────────────────────────────────
 *
 * Ler (`agent`): esta lista é a que alimenta o seletor da janela fechada no
 * inbox, e quem atende é quem precisa dela — a rota do canal intermediado já
 * funciona assim (`partner/templates`: "Ler (agent): é a lista que o seletor do
 * inbox usa"). Aqui ela pedia `admin` em TODOS os métodos, e o `agent` levava
 * `403 forbidden_role`: o `useQuery` do painel ficava sem `data`, a lista
 * filtrada por `APPROVED` virava `[]` e o seletor aparecia VAZIO — a #2328.
 *
 * Escrever (`manager`, Hiperbold: gerente vê e mexe em Conexões desde 03/11/2026): sincronizar modelos e gravar link de mídia mexem na
 * configuração do canal da empresa (e por isso seguem bloqueados em sessão de
 * suporte). Mesmo recorte do canal intermediado.
 */
async function orgOrFail(requestId: string, papel: "agent" | "manager"): Promise<OrgGate> {
  const authz = await requireRole(papel, { requestId, resource: "channels_templates" });
  if (!authz.ok) return { autorizado: false, resposta: authz.response };
  return { autorizado: true, orgId: authz.org.orgId, userId: authz.user.id, idioma: authz.user.idioma };
}

/**
 * QUAL conta oficial (17/11/2026, várias por organização). Duas portas, a mesma regra:
 * `?channel_session_id=` na query, nos dois métodos (tela em cartões), ou `channel_session_id` no
 * corpo do POST (painel de mensagens do chat, que fala pela conexão DA CONVERSA). A query vence.
 * Id de outra organização, de outro canal ou excluído = 404, sem dizer qual. Sem id, a oficial mais
 * antiga, como antes da fase B — exceto na rota que ESCREVE (`mutante`) com mais de uma conexão
 * oficial viva: aí 422 `conexao_oficial_ambigua`, porque sincronizar ou gerir modelo na conta errada
 * não se desfaz. Leitura (GET) segue na mais antiga.
 */
async function sessaoDaRequisicao(
  req: NextRequest,
  orgId: string,
  idioma: Idioma,
  requestId: string,
  mutante = false,
  idDoCorpo?: unknown,
): Promise<{ sessao: Awaited<ReturnType<typeof metaSessionForOrg>>; filtrada: boolean } | { resposta: NextResponse }> {
  const naoEncontrada = () => ({
    resposta: fail("not_found", traduzir("Conexão não encontrada.", idioma), 404, { requestId }),
  });
  let id = idDaConexaoNaQuery(new URL(req.url));
  if (id === undefined && idDoCorpo !== undefined && idDoCorpo !== null && idDoCorpo !== "") {
    const doCorpo = z.string().uuid().safeParse(idDoCorpo);
    id = doCorpo.success ? doCorpo.data : null;
  }
  if (id === null) return naoEncontrada();
  if (mutante) {
    const ambigua = await recusaSeConexaoOficialAmbigua({
      admin: createAdminClient(),
      organizationId: orgId,
      channelSessionId: id,
      idioma,
      requestId,
    });
    if (ambigua) return { resposta: ambigua };
  }
  const sessao = await metaSessionForOrg(orgId, id);
  if (id && !sessao) return naoEncontrada();
  return { sessao, filtrada: Boolean(id) };
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const r = await orgOrFail(requestId, "agent");
  if (!r.autorizado) return r.resposta;

  const escolhida = await sessaoDaRequisicao(req, r.orgId, r.idioma, requestId);
  if ("resposta" in escolhida) return escolhida.resposta;
  const { sessao, filtrada } = escolhida;
  const admin = createAdminClient();
  let consulta = admin
    .from("meta_templates")
    .select(
      "name, language, status, category, rejected_reason, quality_score, parameter_format, contract_hash, components, synced_at, saved_values, channel_session_id, waba_id",
    )
    .eq("organization_id", r.orgId);
  // Pedida a conexão, só os modelos DA CONTA dela (linha oficial = sem conexão e
  // com a WABA desta sessão, a régua de `linhasDoModeloNaConexao`). Conexão sem
  // WABA gravada não tem modelo nenhum para oferecer.
  if (filtrada) {
    consulta = consulta.is("channel_session_id", null).eq("waba_id", sessao?.wabaId ?? "__sem_waba__");
  }
  const { data, error } = await consulta.order("status").order("name");

  if (error) return falhaInterna("internal_error", error, { requestId });

  const templates: TemplateView[] = (data ?? []).map((row) => {
    const contrato = deriveTemplateContract({
      name: row.name,
      language: row.language,
      parameter_format: row.parameter_format,
      components: row.components as never,
    });
    return {
      name: row.name,
      language: row.language,
      status: row.status,
      category: row.category,
      // Normaliza na LEITURA também: o "NONE" da Meta pode ter sido gravado por
      // uma versão anterior ao conserto, e um clone atualizado ainda o carrega.
      rejectedReason: normalizeRejectedReason(row.rejected_reason),
      qualityScore: row.quality_score,
      parameterFormat: contrato.parameterFormat,
      contractHash: row.contract_hash,
      syncedAt: row.synced_at,
      slots: contrato.slots.map((s) => ({
        key: s.key,
        expects: s.expects,
        onde: describeAddress(s.address),
        valueKey: slotKey(s.address, s.key),
      })),
      previews: textPreviews(row.components),
      // A DEFINIÇÃO crua, como a rota do canal intermediado já devolve.
      //
      // `previews` não serve para isto: ele filtra por `{{` (só interessa
      // mostrar o que tem variável), então um modelo SEM variável sai com a
      // lista vazia — e são exatamente esses que o operador consegue disparar
      // sem preencher nada. O seletor da janela fechada monta o corpo da
      // mensagem a partir daqui; sem o campo, ele caía no NOME TÉCNICO do
      // modelo e era isso que o cliente recebia.
      components: (row.components as unknown[]) ?? [],
      // Filtrado pelo contrato de HOJE: link salvo para um cabeçalho que deixou
      // de ser mídia não pode pré-preencher nada.
      savedValues: (() => {
        const r = mesclarValoresSalvos(contrato, (row.saved_values ?? {}) as Record<string, unknown>, {});
        return r.ok ? r.valores : {};
      })(),
      // A mesma régua de `linhasDoModeloNaConexao`: linha oficial = sem conexão
      // e com a WABA desta sessão.
      daConexao: !!sessao?.wabaId && row.channel_session_id === null && row.waba_id === sessao.wabaId,
    };
  });

  return ok({
    // `null` aqui não é "erro": é o estado de quem não tem canal oficial ATIVO —
    // nunca conectou, ou conectou e excluiu —, e a tela precisa distingui-lo de
    // "conectado, porém sem template".
    waba: sessao?.wabaId ?? null,
    templates,
  });
}

/**
 * O corpo do POST. Sem `acao` é SINCRONIZAR — é o contrato que a tela já usava
 * (`{}`) desde antes desta fatia, e mudá-lo quebraria o botão "Sincronizar" de
 * toda instalação. `components` viaja cru até a plataforma: ela é quem valida o
 * formato e devolve o motivo; aqui só se garante a forma e o vocabulário fechado
 * da categoria.
 */
const corpoSchema = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("sincronizar") }),
  z.object({
    acao: z.literal("criar"),
    name: z.string().trim().min(1).max(512),
    language: z.string().trim().min(2).max(15),
    category: z.enum(["AUTHENTICATION", "MARKETING", "UTILITY"]).default("UTILITY"),
    components: z.array(z.record(z.string(), z.unknown())).min(1).max(10),
  }),
  acaoEditarSchema,
  acaoApagarSchema,
]);

export async function POST(req: NextRequest): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const r = await orgOrFail(requestId, "manager");
  if (!r.autorizado) return r.resposta;
  const t = (texto: string) => traduzir(texto, r.idioma);

  // O corpo é lido uma vez, aqui: dele pode sair a conexão pedida e, adiante, a ação.
  const cru = (await req.json().catch(() => null)) as unknown;
  const idDoCorpo =
    cru && typeof cru === "object" && !Array.isArray(cru)
      ? (cru as Record<string, unknown>).channel_session_id
      : undefined;
  const escolhida = await sessaoDaRequisicao(req, r.orgId, r.idioma, requestId, true, idDoCorpo);
  if ("resposta" in escolhida) return escolhida.resposta;
  const { sessao } = escolhida;
  if (!sessao?.wabaId) {
    return fail("invalid_request", "no_meta_channel", 400, { requestId });
  }

  // A credencial vem da SESSÃO que o operador conectou na tela, com o ambiente só
  // como RESERVA — a mesma porta que `send`, `checkHealth` e `fetchInboundMedia` já
  // usam. Antes disto este 400 olhava só `META_SYSTEM_USER_TOKEN`: numa instalação que
  // conectou o número pela TELA, "Sincronizar modelos" respondia
  // `400 missing_meta_token` a quem tinha credencial salva e visível na própria tela,
  // e o 2º número oficial da instalação nunca sincronizava um modelo.
  //
  // A ORDEM dos desfechos NÃO muda: sem canal oficial a resposta continua
  // `no_meta_channel`; com canal e sem credencial nenhuma (nem na sessão, nem no
  // ambiente) continua `missing_meta_token` 400 — o que muda é só de ONDE a
  // credencial sai quando existe.
  const creds = await resolveMetaCreds(createAdminClient(), {
    organizationId: r.orgId,
    phoneNumberId: sessao.phoneNumberId ?? "",
  });
  if (!creds) return fail("invalid_request", "missing_meta_token", 400, { requestId });

  // O corpo é validado ANTES de falar com a plataforma: um `acao` inventado não
  // pode virar "sincronizar por omissão" nem tocar a conta.
  const parsed = corpoSchema.safeParse(
    // Sem corpo é SINCRONIZAR: era o contrato da rota antes da #3635 (o POST
    // nem lia o corpo), e integração que chama sem corpo não pode virar 422.
    cru === null
      ? { acao: "sincronizar" }
      : typeof cru === "object" && !Array.isArray(cru)
        ? { acao: "sincronizar", ...cru }
        : {},
  );
  if (!parsed.success) {
    return fail("validation_failed", t("Faltam nome, idioma ou conteúdo."), 422, { requestId });
  }
  const corpo = parsed.data;

  /**
   * OS LIMITES E O EXEMPLO DE CADA VARIÁVEL SÃO CONFERIDOS AQUI (#3635).
   *
   * Antes disto `components` viajava cru até a plataforma. Um corpo de 1500
   * caracteres e um `{{2}}` sem amostra saíam daqui como se estivessem bons, e a
   * recusa voltava horas depois com um erro genérico — sem dizer qual campo
   * estourou nem qual variável ficou sem exemplo. Cada tentativa de adivinhar
   * custa um ciclo de revisão inteiro.
   *
   * O 422 sai NOMEANDO o campo (e o número da variável), no mesmo formato de
   * erro do resto da rota; a plataforma não é chamada. Só criar e editar têm
   * componentes — sincronizar não passa por aqui.
   */
  if (corpo.acao === "criar" || corpo.acao === "editar") {
    const conteudo = lerConteudo(corpo.components);
    const problema = problemasDoModelo({
      corpo: conteudo.body,
      cabecalhoTexto: conteudo.header?.texto ?? null,
      rodape: conteudo.footer,
      botoes: conteudo.botoes,
      exemplos: conteudo.exemplos,
    })[0];
    if (problema) {
      return fail("validation_failed", textoDoProblema(problema, t), 422, {
        requestId,
        details: {
          campo: problema.campo,
          atual: problema.atual,
          limite: problema.limite,
          excesso: problema.excesso,
          ...(problema.botao !== undefined ? { botao: problema.botao } : {}),
          ...(problema.variavel !== undefined ? { variavel: problema.variavel } : {}),
        },
      });
    }
    // A FORMA dos componentes, com a mesma régua da importação de JSON do chat
    // (`componentesDoModeloSchema`): tipo conhecido, um corpo só, botões dentro
    // dos tetos da Meta. Vem DEPOIS dos limites acima, que dizem o número do
    // campo culpado. Só valida: o que vai para a Meta é o corpo recebido.
    const forma = componentesDoModeloSchema.safeParse(corpo.components);
    if (!forma.success) {
      const primeira = forma.error.issues[0];
      return fail("validation_failed", t(primeira?.message ?? "Faltam nome, idioma ou conteúdo."), 422, {
        requestId,
        details: { campo: "components", caminho: (primeira?.path ?? []).map(String).join(".") || null },
      });
    }
  }

  try {
    // A gestão (editar/apagar) precisa do `sessionRef` desta conexão: no canal
    // oficial ele é o `phone_number_id`, e é por ele que a credencial e a WABA
    // são resolvidas. Sem número gravado não há conta a alcançar.
    if (corpo.acao !== "sincronizar" && !sessao.phoneNumberId) {
      return fail("failed_precondition", t("A conexão oficial não tem número gravado."), 409, {
        requestId,
      });
    }

    if (corpo.acao === "editar" || corpo.acao === "apagar") {
      const escopo: EscopoDaGestao = {
        orgId: r.orgId,
        sessionId: sessao.id,
        sessionRef: sessao.phoneNumberId ?? "",
        wabaOficial: sessao.wabaId,
      };
      // A plataforma acha o modelo pelo NOME dentro da WABA oficial. Um homônimo
      // de outra conexão (o parceiro) listado no espelho não pode virar edição —
      // ou apagamento, que é irreversível — na conta oficial.
      if ((await linhasDoModeloNaConexao(createAdminClient(), escopo, corpo)).length === 0) {
        return fail("not_found", t("Este modelo não é da conta oficial desta conexão."), 404, { requestId });
      }
      const gestao = await executarGestao(metaCloudTemplateOps, createAdminClient(), escopo, corpo);
      if (!gestao.ok) {
        // Apagar um modelo em uso faria o passo do follow-up pular e o agente
        // errar o envio, em silêncio. A tela mostra ONDE e pede a confirmação.
        return fail("template_in_use", t("Este modelo está em uso. Confirme para apagar assim mesmo."), 409, {
          requestId,
          details: {
            usos: gestao.usos.map((u) => `${u.tipo === "fluxo" ? t("Follow-up") : t("Agente")} «${u.nome}»`),
          },
        });
      }
      await audit({
        action: gestao.acao === "editar" ? "template.updated" : "template.deleted",
        actorUserId: r.userId,
        organizationId: r.orgId,
        resourceType: "channel_session",
        resourceId: sessao.id,
        requestId,
        metadata: { name: corpo.name, language: corpo.language },
      });
    }

    if (corpo.acao === "criar") {
      // A plataforma valida o formato do nome e devolve o motivo com código. Não
      // duplicamos a regra: regra copiada envelhece separado da fonte.
      await metaCloudTemplateOps.create({
        organizationId: r.orgId,
        sessionRef: sessao.phoneNumberId ?? "",
        draft: {
          name: corpo.name,
          language: corpo.language,
          category: corpo.category,
          components: corpo.components,
        },
      });
      await audit({
        action: "template.created",
        actorUserId: r.userId,
        organizationId: r.orgId,
        resourceType: "channel_session",
        resourceId: sessao.id,
        requestId,
        metadata: { name: corpo.name, language: corpo.language },
      });
    }

    // Sincroniza sempre — inclusive depois de criar: a definição nasce em
    // revisão, e o operador precisa VER que ela existe e está pendente. Sem
    // isso ele criaria a mesma de novo, achando que não salvou. Depois de
    // editar, é isso que traz o estado de volta para PENDING; depois de apagar,
    // a linha já saiu do espelho (a plataforma não a devolve).
    const counts = await syncTemplates({
      organizationId: r.orgId,
      wabaId: sessao.wabaId,
      token: creds.token,
      graphVersion: creds.graphVersion,
    });
    // Gerente também sincroniza desde 03/11/2026: a mutação deixa trilha.
    void audit({
      action: "template.updated",
      actorUserId: r.userId,
      organizationId: r.orgId,
      resourceType: "channel_session",
      resourceId: sessao.id ?? null,
      requestId,
      metadata: { origem: "sincronizacao", waba_id: sessao.wabaId },
    });
    return ok(counts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "sync_failed";
    // Permissão de gestão de modelo (`whatsapp_business_management`) é problema
    // ACIONÁVEL e não pode sair como "não deu": a conta precisa do escopo, e
    // quem lê isso tem de saber a quem pedir.
    if (erroDePermissaoDeGestao(err)) {
      return fail(
        "forbidden",
        t(
          "A conta do WhatsApp não permite gerenciar modelos por esta conexão. Falta a permissão whatsapp_business_management no app da Meta.",
        ),
        403,
        { requestId },
      );
    }
    // Conexão sem conta/token não é falha da plataforma, é PRECONDIÇÃO da nossa
    // configuração: 409 com o motivo, e não 502 pedindo para tentar de novo.
    if (msg.startsWith("meta_modelo_sem_waba")) {
      return fail(
        "failed_precondition",
        t("Esta conexão oficial não tem conta do WhatsApp (WABA) gravada. Reconecte o número."),
        409,
        { requestId },
      );
    }
    if (msg.startsWith("meta_modelo_sem_credencial")) {
      return fail(
        "failed_precondition",
        t("Esta conexão oficial não tem token para gerenciar modelos. Reconecte o número."),
        409,
        { requestId },
      );
    }
    // Link de imagem do cabeçalho que não é do nosso storage (desta organização)
    // nem do CDN da Meta: o servidor não busca URL qualquer vinda do corpo.
    if (msg.startsWith("meta_modelo_imagem_recusada")) {
      return fail(
        "unprocessable_entity",
        t("A imagem do cabeçalho precisa ser enviada por esta tela."),
        422,
        { requestId },
      );
    }
    // A Meta RECUSOU o pedido (4xx): o motivo dela vai inteiro para a tela, com
    // 422. Não 502 — o Cloudflare na frente da produção troca o corpo de um 502
    // da origem pela página dele, e o operador só via "HTTP 502".
    if (err instanceof ErroDeModelosDaGraph && err.status !== null && err.status >= 400 && err.status < 500) {
      return fail("unprocessable_entity", msg, 422, { requestId });
    }
    // Falha da plataforma (5xx, rede): 502 com a mensagem — o operador precisa
    // saber se é a Meta fora do ar ou a rede.
    return fail("internal_error", msg, 502, {
      requestId,
    });
  }
}

/**
 * Salva o link da mídia de um modelo, para o painel da janela fechada
 * pré-preencher no próximo disparo. Valor vazio esquece o link.
 *
 * Só slot de mídia e só `https://` — ver `lib/channels/meta/valores-salvos.ts`.
 * Mesmo papel do sync (`manager`), e bloqueado em sessão de suporte, porque
 * escreve na configuração do canal.
 *
 * Grava em TODAS as linhas do mesmo nome e idioma da organização: a tela lista
 * o modelo uma vez só, e dois números oficiais com a mesma definição
 * divergiriam em silêncio se só um recebesse o link.
 */
export async function PATCH(req: NextRequest): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const r = await orgOrFail(requestId, "manager");
  if (!r.autorizado) return r.resposta;

  const body = (await req.json().catch(() => null)) as {
    name?: unknown;
    language?: unknown;
    values?: unknown;
  } | null;
  const valores = body?.values;
  if (
    typeof body?.name !== "string" ||
    typeof body?.language !== "string" ||
    !valores ||
    typeof valores !== "object" ||
    Array.isArray(valores) ||
    !Object.values(valores).every((v) => typeof v === "string")
  ) {
    return fail("validation_failed", "esperado { name, language, values: { chave: link } }", 422, {
      requestId,
    });
  }

  // Com `channel_session_id`, grava SÓ nas linhas daquela conta oficial (WABA da sessão escolhida);
  // sem id, em todas as linhas do mesmo nome e idioma da organização, como antes.
  const id = idDaConexaoNaQuery(new URL(req.url));
  if (id === null) return fail("not_found", traduzir("Conexão não encontrada.", r.idioma), 404, { requestId });
  let wabaDaConta: string | null = null;
  if (id) {
    const sessao = await metaSessionForOrg(r.orgId, id);
    if (!sessao?.wabaId) return fail("not_found", traduzir("Conexão não encontrada.", r.idioma), 404, { requestId });
    wabaDaConta = sessao.wabaId;
  }

  const admin = createAdminClient();
  const consulta = admin
    .from("meta_templates")
    .select("id, name, language, parameter_format, components, saved_values")
    .eq("organization_id", r.orgId)
    .eq("name", body.name)
    .eq("language", body.language);
  const { data: linhas, error } = wabaDaConta
    ? await consulta.eq("waba_id", wabaDaConta).is("channel_session_id", null)
    : await consulta;
  if (error) return falhaInterna("internal_error", error, { requestId });
  if (!linhas || linhas.length === 0) {
    return fail("not_found", "modelo não encontrado", 404, { requestId });
  }

  // Confere TUDO antes de escrever qualquer linha: recusar a segunda depois de
  // gravar a primeira deixaria os números divergindo.
  const planos: Array<{ id: string; valores: Record<string, string> }> = [];
  for (const linha of linhas) {
    const contrato = deriveTemplateContract({
      name: linha.name,
      language: linha.language,
      parameter_format: linha.parameter_format,
      components: linha.components as never,
    });
    const m = mesclarValoresSalvos(
      contrato,
      (linha.saved_values ?? {}) as Record<string, unknown>,
      valores as Record<string, string>,
    );
    if (!m.ok) {
      return fail("validation_failed", m.motivo, 422, { requestId, details: { chave: m.chave } });
    }
    planos.push({ id: linha.id, valores: m.valores });
  }

  for (const plano of planos) {
    const { error: erro } = await admin
      .from("meta_templates")
      .update({ saved_values: plano.valores })
      .eq("organization_id", r.orgId)
      .eq("id", plano.id);
    if (erro) return falhaInterna("internal_error", erro, { requestId });
  }

  void audit({
    action: "template.updated",
    actorUserId: r.userId,
    organizationId: r.orgId,
    resourceType: "meta_template",
    resourceId: planos[0]?.id ?? null,
    requestId,
    metadata: { origem: "valores_salvos", modelos: planos.length },
  });
  return ok({ savedValues: planos[0]!.valores });
}
