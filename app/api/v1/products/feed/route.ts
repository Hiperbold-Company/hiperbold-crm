import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/products/feed — a revenda publica o estoque, o catálogo acompanha.
 *
 * ─── O que esta rota é ──────────────────────────────────────────────────────
 *
 * A INTERFACE da fonte de catálogo (issue #3587, fatia 2). Ela recebe o feed de
 * três jeitos, e essa é a diferença entre conferir e sincronizar:
 *
 *  - `url`  — o endereço que a revenda publica. A rota busca, planeja e (se
 *             `dry_run: false`) aplica. É também o que o cron `catalog-feed-sync`
 *             passa a rodar sozinho: a fonte fica gravada em
 *             `catalog_feed_sources`, uma por organização.
 *  - `conteudo` — o texto do feed, colado ou vindo de um teste da integração.
 *  - `itens`    — a lista já parseada, para quem integra pelo ERP.
 *
 * `dry_run` é o PADRÃO (`true`), porque a operação mexe no preço que o agente de
 * IA responde ao cliente: quem chama vê o plano ANTES, e só quem manda
 * `dry_run: false` escreve. No `dry_run` não há INSERT, UPDATE nem DELETE — nem
 * da fonte.
 *
 * ─── O que NUNCA acontece aqui ──────────────────────────────────────────────
 *
 * Nada é APAGADO. O item que saiu do feed vira `ativo = false` (ver
 * `lib/catalogo/feed-aplicacao.ts`): histórico de conversa e proposta apontam
 * para a linha do produto, e apagar deixaria a proposta apontando para o nada.
 *
 * ─── A organização vem do COOKIE ────────────────────────────────────────────
 *
 * `requireRole("manager")` resolve a organização ativa do cookie validado
 * contra o membership — nunca do corpo. Um `organization_id` no corpo é
 * descartado pelo schema (zod), e é assim que tem de ser: aceitar o do corpo
 * seria escrever no catálogo de outra loja com o papel de `manager` da própria.
 *
 * `manager` e não `viewer` porque isto é preço de venda: papel de leitura não
 * altera catálogo (a mesma régua de `POST /api/v1/products` e da planilha).
 *
 * ─── Módulo opcional de TABELA (ADR-0002, migration 1140) ───────────────────
 *
 * Sem `catalogo_por_feed` instalado e ativo na instância (o padrão), a rota
 * responde 404 antes de qualquer leitura ou busca de URL, como as rotas dos
 * outros módulos — e a tabela `catalog_feed_sources` nem existe.
 *
 * A pergunta é feita DUAS vezes: a primeira sem empresa, que é o TETO da
 * instalação (responde antes do `requireRole`); a segunda com a organização que
 * o COOKIE resolveu, que precisa estar OPERANTE (`catalogoPorFeedLigado`). O fork
 * não tem a camada por empresa do oficial (`organization_modules`, #4871); a
 * mesma régua é a que o cron aplica a cada fonte.
 *
 * ─── A fonte é só do servidor ───────────────────────────────────────────────
 *
 * `catalog_feed_sources` não tem grant para `authenticated` (a URL costuma levar
 * o token do sistema da revenda). A gravação da fonte é pelo service role, com o
 * `organization_id` da sessão — nunca do corpo.
 *
 * ─── Tetos da rodada ────────────────────────────────────────────────────────
 *
 * A rota sai para a internet (o feed e cada foto) dentro do mesmo processo que
 * atende as conversas. Por isso: `MAXIMO_POR_HORA` rodadas por organização
 * (inclusive o `dry_run`, que também busca a URL), `MAXIMO_DE_ITENS` para os
 * três jeitos de entrada (acima dele a rodada é RECUSADA, nunca cortada: cortar
 * faria o excedente parecer "saiu do feed" e ser desativado),
 * `MAXIMO_DE_FOTOS_POR_RODADA` downloads e `PRAZO_DA_RODADA_MS` para a busca do
 * feed e as fotos juntas. O que não coube fica adiado para a próxima rodada.
 *
 * ─── DELETE: desligar o feed ────────────────────────────────────────────────
 *
 * O gerente apaga a fonte (a URL com o token sai do banco) e o cron para de
 * buscá-la. Nenhum produto é tocado: o que veio do feed continua no catálogo,
 * como estava, e pode ser editado à mão.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import {
  FORMATOS_DO_FEED,
  type FormatoDoFeed,
  lerFeed,
  MAXIMO_DE_ITENS,
  motivoDeItensDemais,
  planejarRodada,
  type PlanoDaRodada,
  resumoDoPlano,
} from "@/lib/catalogo/feed";
import { aplicarPlano, type BancoDoFeed, type CamposDoUpdate, type LinhaDoProduto } from "@/lib/catalogo/feed-aplicacao";
import { buscarFeedDaUrl } from "@/lib/catalogo/feed-remoto";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { lerProdutosDoFeed } from "@/lib/catalogo/produtos-do-feed";
import { REF_DO_AVISO, urlMascarada } from "@/lib/catalogo/fonte-do-feed";
import { catalogoPorFeedInstalado, catalogoPorFeedLigado } from "@/lib/catalogo/modulo-do-feed";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

/** Rodadas por organização por hora, `dry_run` incluído (ele também busca a URL). */
export const MAXIMO_POR_HORA = 10;
const JANELA_SEGUNDOS = 3600;

/** Downloads de foto numa rodada pela tela; o resto fica para o cron ou a próxima rodada. */
export const MAXIMO_DE_FOTOS_POR_RODADA = 100;

/** A rodada inteira: a busca do feed e as fotos juntas. */
export const PRAZO_DA_RODADA_MS = 90_000;

/**
 * Campo do produto → chave do item no feed. Explicitamente listado (e não
 * derivado de `CAMPOS_DO_FEED`) porque o schema é a fronteira: campo novo no
 * domínio não deve entrar na API sem alguém decidir que entra.
 */
const mapeamentoSchema = z
  .object({
    id_externo: z.string().trim().min(1).max(80),
    nome: z.string().trim().min(1).max(80),
    preco: z.string().trim().min(1).max(80),
    descricao: z.string().trim().min(1).max(80),
    fotos: z.string().trim().min(1).max(80),
    quantidade: z.string().trim().min(1).max(80),
  })
  .partial();

const corpoSchema = z
  .object({
    // Olhar antes de escrever é o padrão: a rodada mexe no preço que o agente
    // responde ao cliente.
    dry_run: z.boolean().default(true),
    formato: z.enum(FORMATOS_DO_FEED).default("json"),
    url: z.string().trim().url().max(2000).optional(),
    conteudo: z.string().min(1).max(8 * 1024 * 1024).optional(),
    itens: z.array(z.record(z.string(), z.unknown())).min(1).max(MAXIMO_DE_ITENS).optional(),
    mapeamento: mapeamentoSchema.optional(),
    /** `false` mantém a fonte fora do cron (rodada avulsa pela URL). */
    salvar_fonte: z.boolean().optional(),
  })
  .refine(
    (corpo) => [corpo.url, corpo.conteudo, corpo.itens].filter((v) => v !== undefined).length === 1,
    { message: "Envie `url`, `conteudo` ou `itens` — e só um deles." },
  );

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const admin = createAdminClient();

  // ─── O TETO: a INSTALAÇÃO, antes de qualquer leitura ──────────────────────
  // Desligada, a rota responde 404 antes até de saber de quem é a requisição —
  // a mesma ordem do cron (`sincronizarFontes`), e o motivo de `requireRole` não
  // ser chamado aqui: quem não tem o módulo no servidor não recebe nem 401.
  if (!(await catalogoPorFeedInstalado(admin))) {
    return fail("not_found", "Not found", 404, { requestId });
  }

  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("manager", { requestId, resource: "catalog_products" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  // ─── A EMPRESA: operante (#4871, adaptado) ─────────────────────────────────
  // Empresa parada não publica pela tela o que o cron recusaria. O MESMO 404 da
  // instalação sem o módulo, e nada lido nem buscado antes disto.
  if (!(await catalogoPorFeedLigado(admin, orgId))) {
    return fail("not_found", "Not found", 404, { requestId });
  }

  // Por organização, antes de ler o corpo: cada rodada pode sair para a internet.
  const balde = await checkRateLimit(`catalog-feed:${orgId}`, MAXIMO_POR_HORA, JANELA_SEGUNDOS);
  if (!balde.allowed) {
    return fail(
      "rate_limited",
      t("Limite de leituras do feed nesta hora atingido. Tente de novo mais tarde."),
      429,
      {
        requestId,
        headers: {
          "Retry-After": String(JANELA_SEGUNDOS),
          "X-RateLimit-Limit": String(balde.limit),
          "X-RateLimit-Remaining": String(Math.max(0, balde.limit - balde.count)),
        },
      },
    );
  }
  const prazoFinal = Date.now() + PRAZO_DA_RODADA_MS;

  const parsed = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const corpo = parsed.data;
  const formato: FormatoDoFeed = corpo.formato;

  // ─── O TEXTO do feed ──────────────────────────────────────────────────────
  let registros: Record<string, unknown>[];
  /** O formato que o TEXTO tinha — lista inline não vem de feed nenhum. */
  let formatoLido: FormatoDoFeed | undefined;
  if (corpo.itens) {
    registros = corpo.itens;
  } else {
    let conteudo = corpo.conteudo;
    if (corpo.url) {
      const remoto = await buscarFeedDaUrl(corpo.url, { sinal: AbortSignal.timeout(PRAZO_DA_RODADA_MS) });
      if (!remoto.ok) {
        // 422 e não 500: quem lê é quem integrou, e o endereço é dele.
        return fail("validation_failed", remoto.motivo, 422, { requestId, details: { url: [remoto.motivo] } });
      }
      conteudo = remoto.texto;
    }
    const leitura = lerFeed(conteudo!, formato);
    if (!leitura.ok) {
      return fail("validation_failed", leitura.motivo, 422, { requestId, details: { feed: [leitura.motivo] } });
    }
    registros = leitura.registros;
    formatoLido = leitura.formato;
  }

  // Recusa, nunca corte: o item cortado pareceria "saiu do feed" e seria desativado.
  if (registros.length > MAXIMO_DE_ITENS) {
    const motivo = motivoDeItensDemais(t);
    return fail("validation_failed", motivo, 422, { requestId, details: { feed: [motivo] } });
  }

  const supabase = await createClient();

  const leitura = await lerProdutosDoFeed(supabase, orgId);
  if (!leitura.ok) {
    return fail("internal_error", t("Erro ao ler o catálogo."), 500, { requestId });
  }

  const moeda = await moedaDaOrganizacao(supabase, orgId);

  const plano: PlanoDaRodada = planejarRodada(registros, {
    existentes: leitura.produtos,
    mapeamento: corpo.mapeamento,
    t,
    formato: formatoLido,
    moeda,
  });
  const resumo = resumoDoPlano(plano);

  if (corpo.dry_run) {
    return ok(
      {
        aplicado: false,
        formato,
        resumo,
        plano: {
          criar: plano.criar.map((item) => ({ id_externo: item.id_externo, nome: item.nome, preco_cents: item.preco_cents })),
          atualizar: plano.atualizar.map((item) => ({ id_externo: item.id_externo, mudou: item.mudou })),
          desativar: plano.desativar.map((item) => ({ id_externo: item.id_externo, nome: item.nome })),
          inalterados: plano.inalterados,
          errosPorItem: plano.errosPorItem,
        },
        recusa: plano.recusa,
      },
      { requestId },
    );
  }

  // A mesma trava do cron: a rodada recusada não aplica nada, nem pela tela.
  if (plano.recusa) {
    return fail("validation_failed", plano.recusa, 422, { requestId, details: { feed: [plano.recusa] } });
  }

  /**
   * O banco da aplicação. Cada método devolve `null` quando deu certo: o
   * desfecho é por ITEM, e um produto que o banco recusou (código repetido numa
   * linha manual, por exemplo) não pode abortar a rodada dos outros.
   */
  const banco: BancoDoFeed = {
    criar: async (linha: LinhaDoProduto) => {
      const { error } = await supabase.from("catalog_products").insert(linha);
      return error ? error.message : null;
    },
    atualizar: async (id: string, campos: CamposDoUpdate) => {
      const { error } = await supabase
        .from("catalog_products")
        .update(campos)
        .eq("id", id)
        .eq("organization_id", orgId);
      return error ? error.message : null;
    },
    desativar: async (ids: readonly string[]) => {
      // UPDATE, nunca DELETE: a linha continua para o histórico e a proposta.
      const { error } = await supabase
        .from("catalog_products")
        .update({ ativo: false })
        .in("id", [...ids])
        .eq("organization_id", orgId);
      return error ? error.message : null;
    },
  };

  const resultado = await aplicarPlano(banco, plano, {
    orgId,
    moeda,
    t,
    requestId,
    prazoFinal,
    maximoDeFotos: MAXIMO_DE_FOTOS_POR_RODADA,
  });

  const resumoDaAplicacao = {
    ...resumo,
    criados: resultado.criados.length,
    atualizados: resultado.atualizados.length,
    desativados: resultado.desativados.length,
    falhas: resultado.falhas.length,
    adiados: resultado.adiados.length,
  };

  // ─── A fonte fica gravada para o cron ─────────────────────────────────────
  // Só quando a rodada APLICOU e só quando veio por URL: um `dry_run` que
  // gravasse a fonte deixaria o cron sincronizando o que ninguém conferiu.
  let fonteSalva: boolean | null = null;
  if (corpo.url && corpo.salvar_fonte !== false) {
    // Service role (a tabela é só do servidor), com o `organization_id` da SESSÃO.
    const { error } = await admin.from("catalog_feed_sources").upsert(
      {
        organization_id: orgId,
        url: corpo.url,
        formato,
        mapeamento: corpo.mapeamento ?? {},
        ativo: true,
        ultima_leitura_em: new Date().toISOString(),
        ultimo_resumo: resumoDaAplicacao,
        // Quem acabou de aplicar pela tela viu dar certo: a conta de falhas recomeça.
        falhas_seguidas: 0,
        ultimo_erro: null,
      },
      { onConflict: "organization_id" },
    );
    fonteSalva = error === null;
    if (fonteSalva) {
      // A conta de falhas recomeçou: o aviso de "não está sincronizando" da Central
      // deixa de ser verdade. Service role, filtrado pela organização do COOKIE.
      await admin
        .from("agent_inbox_items")
        .update({ status: "resolved", resolved_at: new Date().toISOString() })
        .eq("organization_id", orgId)
        .eq("ref_kind", REF_DO_AVISO)
        .eq("status", "open");
    }
  }

  await audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "catalog_products.synced_from_feed",
    resourceType: "catalog_products",
    requestId,
    metadata: {
      origem: corpo.url ? "url" : corpo.itens ? "itens" : "conteudo",
      ...resumoDaAplicacao,
      // Fonte salva/trocada: o host (nunca a URL inteira) entra na trilha.
      ...(fonteSalva && corpo.url ? { host: urlMascarada(corpo.url), fonte_salva: true } : {}),
    },
  });

  return ok(
    {
      aplicado: true,
      formato,
      resumo: resumoDaAplicacao,
      fonte_salva: fonteSalva,
      itens: {
        criados: resultado.criados,
        atualizados: resultado.atualizados,
        desativados: resultado.desativados,
        inalterados: plano.inalterados,
        erros: [...plano.errosPorItem, ...resultado.falhas],
        adiados: resultado.adiados,
      },
    },
    { requestId },
  );
}

/** O DELETE não leva parâmetro: a fonte é UMA por organização, e a organização vem do cookie. */
const corpoDoDeleteSchema = z.object({}).strict();

/**
 * DELETE /api/v1/products/feed — desliga e apaga a fonte desta organização.
 *
 * Mesma ordem de guardas do POST. Apaga só a linha de `catalog_feed_sources`
 * (service role, filtrada pela organização do COOKIE); nenhum produto muda. O
 * aviso de "não está sincronizando" da Central deixa de fazer sentido e é
 * resolvido. A auditoria leva só o host: a URL inteira pode ter o token.
 */
export async function DELETE(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const admin = createAdminClient();

  if (!(await catalogoPorFeedInstalado(admin))) {
    return fail("not_found", "Not found", 404, { requestId });
  }

  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("manager", { requestId, resource: "catalog_products" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const orgId = authz.org.orgId;

  if (!(await catalogoPorFeedLigado(admin, orgId))) {
    return fail("not_found", "Not found", 404, { requestId });
  }

  const texto = await req.text().catch(() => "");
  let bruto: unknown = {};
  if (texto.trim() !== "") {
    try {
      bruto = JSON.parse(texto);
    } catch {
      bruto = null;
    }
  }
  const parsed = corpoDoDeleteSchema.safeParse(bruto);
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const { data, error } = await admin
    .from("catalog_feed_sources")
    .delete()
    .eq("organization_id", orgId)
    .select("id,url");
  if (error) {
    return fail("internal_error", t("Não foi possível desligar o feed."), 500, { requestId });
  }
  const removidas = (data ?? []) as { id: string; url: string }[];
  if (removidas.length === 0) {
    return fail("not_found", t("Nenhum feed cadastrado nesta empresa."), 404, { requestId });
  }

  await admin
    .from("agent_inbox_items")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("ref_kind", REF_DO_AVISO)
    .eq("status", "open");

  await audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "catalog_feed_source.deleted",
    resourceType: "catalog_feed_sources",
    resourceId: removidas[0]!.id,
    requestId,
    metadata: { host: urlMascarada(removidas[0]!.url) },
  });

  return ok({ removida: true }, { requestId });
}
