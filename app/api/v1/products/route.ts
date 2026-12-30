import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET  /api/v1/products — o catálogo da organização ativa. `?busca=` filtra no
 *      servidor; `?pagina=N` (opcional) devolve 50 por página com `meta.total`.
 *      `?ativos=1` tira os desativados; `?capa=1` (só sessão) acrescenta `capa_url`, a URL
 *      assinada de 1 h da primeira foto do próprio produto (`null` quando não há).
 *      Sessão OU chave `dsk_…` com `mcp:read` (só leitura; org da linha do token,
 *      e toda consulta filtra `organization_id` porque o client do token é service role).
 *      Abaixo de gerente (sessão ou chave), a resposta vem SEM `custo_cents`.
 * POST /api/v1/products — cadastra um produto. Sessão OU chave `dsk_…` com `role:manager`+ e
 *      `mcp:write` (decisão do dono do produto em 02/12/2026); aceita `Idempotency-Key` (UUID).
 *      Por CHAVE, `fotos` é recusado (403): baixar foto por URL segue só pela tela.
 *
 * `fotos` (lista de URLs, até 5, na ordem da capa) é aceita no corpo: o
 * servidor BAIXA cada uma e guarda o arquivo, e a URL deixa de ser a fonte —
 * o mesmo caminho da planilha (`lib/catalogo/fotos-por-url.ts`). O campo não é
 * coluna: sai do corpo antes do insert e entra como caminhos do bucket.
 *
 * Escrita exige `manager`: preço de venda não se altera com papel de leitura, e
 * é o motivo de este catálogo não morar na tabela da Nuvemshop, cuja policy é
 * org-flat sem checagem de papel.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { atorDoAudit, autorizarAdministracao, traducaoDe } from "@/lib/api/auth-dual-admin";
import { chaveDaRequisicao, comIdempotencia, identidadeDoAtor } from "@/lib/api/idempotency";
import { fail, ok } from "@/lib/api/wrappers";
import { roleAtLeast } from "@/lib/auth/types";
import {
  FAIXA_ALEM_DO_FIM,
  filtroDaBuscaDoCatalogo,
  intervaloDaPagina,
  paginaPedida,
  PRODUTOS_POR_PAGINA,
} from "@/lib/catalogo/busca-da-tela";
import { BUCKET_DAS_FOTOS, fotoPertenceAoProduto } from "@/lib/catalogo/fotos";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { guardarFotosPorUrl } from "@/lib/catalogo/fotos-por-url";
import { apagarDoBucket } from "@/lib/catalogo/fotos-no-bucket";
import { COLUNAS_DO_PRODUTO, COLUNAS_DO_PRODUTO_SEM_CUSTO, produtoCreateSchema } from "@/lib/schemas/produtos";
import { createAdminClient } from "@/lib/supabase/admin";
import { z } from "zod";

export const dynamic = "force-dynamic";

type LinhaComFotos = { id: string; fotos: string[] | null };

/**
 * A capa de cada produto como URL assinada. A assinatura é por service role e a coluna é gravável pelo
 * PostgREST: só caminho DESTE produto e DESTA organização é assinado (`fotoPertenceAoProduto`).
 * Falha do Storage não derruba a lista: o produto aparece sem miniatura.
 */
async function comCapaAssinada<T extends LinhaComFotos>(
  orgId: string,
  linhas: T[],
): Promise<Array<T & { capa_url: string | null }>> {
  const capas = linhas.map((p) => (p.fotos ?? []).find((c) => fotoPertenceAoProduto(c, orgId, p.id)) ?? null);
  const caminhos = capas.filter((c): c is string => c !== null);
  const urls = new Map<string, string>();
  if (caminhos.length > 0) {
    const { data } = await createAdminClient().storage.from(BUCKET_DAS_FOTOS).createSignedUrls(caminhos, 3600);
    for (const a of data ?? []) if (a.path && a.signedUrl) urls.set(a.path, a.signedUrl);
  }
  return linhas.map((p, i) => ({ ...p, capa_url: urls.get(capas[i] ?? "") ?? null }));
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  // Sessão OU token (`viewer`+ e `mcp:read`). Catálogo não tem dono por atendente: sem `comDono`.
  const authz = await autorizarAdministracao(req, {
    requestId,
    resource: "catalog_products",
    role: "viewer",
    escrita: false,
  });
  if (!authz.ok) return authz.response;
  const orgId = authz.organizationId;
  // Custo é margem: só gerente+ o recebe, pela tela ou pela chave. Papel ausente conta como abaixo.
  const papel = "role" in authz.actor ? authz.actor.role : undefined;
  const veCusto = roleAtLeast(papel, "manager");
  const colunas = veCusto ? COLUNAS_DO_PRODUTO : COLUNAS_DO_PRODUTO_SEM_CUSTO;

  const params = req.nextUrl.searchParams;
  const filtro = filtroDaBuscaDoCatalogo(params.get("busca"));
  // Paginação é OPCIONAL: sem `pagina`, a resposta é a de sempre (até 500
  // linhas, sem `meta`) — o seletor de produtos da proposta lê esta rota assim.
  // `?pagina=` inválido (`0`, `abc`) conta como ausente: responder `meta.pagina:
  // 1` para uma URL que pediu outra coisa seria a resposta mentir sobre a pergunta.
  const pedida = paginaPedida(params.get("pagina"));
  const paginado = pedida !== null;
  const pagina = pedida ?? 1;
  const soAtivos = params.get("ativos") === "1";
  const comCapa = params.get("capa") === "1" && authz.via === "session";

  // Termo digitado abaixo do piso (`"c"`, `", ,"`, `"()"`) NÃO vai ao banco e
  // devolve lista vazia — o desfecho da busca de contatos
  // (`app/api/v1/contacts/_handler.ts`). Sem esta guarda, `filtro === null`
  // consultava SEM filtro, e o seletor de produtos da proposta, que busca a
  // cada tecla, mostrava até 500 produtos sem relação com a primeira letra.
  if (filtro === null && (params.get("busca")?.trim() ?? "") !== "") {
    if (!paginado) return ok([], { requestId });
    return ok([], { requestId, meta: { total: 0, pagina, por_pagina: PRODUTOS_POR_PAGINA, has_more: false } });
  }

  // O banco não entrega `custo_cents` a `authenticated` (migration 1068): o gerente o
  // recebe pelo client de serviço, depois da checagem de papel acima, e toda consulta
  // abaixo filtra `organization_id` da fonte confiável. Abaixo de gerente fica o client
  // da sessão, com a RLS no caminho. (Pela chave `dsk_…` o client já é de serviço.)
  const supabase = veCusto ? createAdminClient() : authz.supabase;

  let q = supabase
    .from("catalog_products")
    .select(colunas, paginado ? { count: "exact" } : undefined)
    .eq("organization_id", orgId);

  // A régua do termo (vírgula, parêntese, `%`, termo só de pontuação) mora em
  // `filtroDaBuscaDoCatalogo` — a mesma que a tela usa.
  if (filtro) q = q.or(filtro);
  if (soAtivos) q = q.eq("ativo", true);

  q = q.order("ativo", { ascending: false }).order("nome").order("id");
  const { data, error, count } = paginado ? await q.range(...intervaloDaPagina(pagina)) : await q.limit(500);

  if (paginado && error?.code === FAIXA_ALEM_DO_FIM) {
    // Página além da última: o PostgREST responde 416, não lista vazia. A
    // resposta diz quantos há, para quem chamou voltar a uma página que existe.
    let contagem = supabase
      .from("catalog_products")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId);
    if (filtro) contagem = contagem.or(filtro);
    if (soAtivos) contagem = contagem.eq("ativo", true);
    const { count: agora } = await contagem;
    return ok([], {
      requestId,
      meta: { total: agora ?? null, pagina, por_pagina: PRODUTOS_POR_PAGINA, has_more: false },
    });
  }
  if (error) return fail("internal_error", "Erro ao listar os produtos.", 500, { requestId });
  const linhas = comCapa ? await comCapaAssinada(orgId, (data ?? []) as unknown as LinhaComFotos[]) : (data ?? []);
  if (!paginado) return ok(linhas, { requestId });
  const total = count ?? null;
  return ok(linhas, {
    requestId,
    meta: {
      total,
      pagina,
      por_pagina: PRODUTOS_POR_PAGINA,
      has_more: total !== null && pagina * PRODUTOS_POR_PAGINA < total,
    },
  });
}

/** Recusa que sai de dentro do efeito idempotente: libera a reserva e vira a resposta. */
class RecusaDoProduto extends Error {
  constructor(readonly resposta: Response) {
    super("recusa do produto");
  }
}

const ENDPOINT_DA_CRIACAO = "POST /api/v1/products";

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  // Sessão OU chave: o MESMO piso da tela (gerente). Por chave, `mcp:write`, teto de escrita e
  // recusa da chave de agente de IA (`autorizarAdministracao`). Catálogo não tem dono por atendente.
  const authz = await autorizarAdministracao(req, {
    requestId,
    resource: "catalog_products",
    role: "manager",
    escrita: true,
  });
  if (!authz.ok) return authz.response;
  const t = traducaoDe(authz);
  const orgId = authz.organizationId;

  const idempotencyKey = chaveDaRequisicao(req);
  if (idempotencyKey !== null && !z.string().uuid().safeParse(idempotencyKey).success) {
    return fail("validation_failed", "Idempotency-Key deve ser UUID", 400, { requestId });
  }

  const parsed = produtoCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  if (authz.via === "token" && parsed.data.fotos !== undefined) {
    return fail("forbidden", "API keys cannot send product photos.", 403, { requestId });
  }

  const criar = async (): Promise<{ resposta: unknown; status: number }> => {
    const resultado = await criarProduto();
    if (resultado instanceof Response) throw new RecusaDoProduto(resultado);
    return { resposta: resultado, status: 201 };
  };

  const criarProduto = async (): Promise<Response | unknown> => {
    // A gravação vai pelo client de serviço: `authenticated` não grava nem lê `custo_cents`
    // (migration 1068), e o papel `manager` já foi cobrado acima. `organization_id` vem da
    // sessão ou da linha do token, e o schema não aceita `id`/`organization_id` do corpo.
    const admin = createAdminClient();
    // A moeda vem da organização, nunca do corpo — ver `moedaDaOrganizacao()`.
    const moeda = await moedaDaOrganizacao(authz.supabase, orgId);

    // `fotos` é URL de ENTRADA e NÃO é coluna: sai do corpo antes do insert, como
    // a moeda sai antes de qualquer decisão. Ver o comentário do campo em
    // `lib/schemas/produtos.ts`.
    const { fotos, ...campos } = parsed.data;
    const urls = fotos ?? [];

    /**
     * ─── A foto é baixada ANTES de o produto existir na tabela ────────────────
     *
     * O caminho no bucket é `<org>/<produto>/<uuid>.<ext>`, então o id precisa
     * existir antes do download — daí o `id` gerado aqui e enviado no insert.
     * É o mesmo desenho da planilha (`import/route.ts`, grupo `novo+foto`), e
     * pelo mesmo motivo: gravar primeiro e baixar depois produziria o pior
     * desfecho, um 201 para um produto que ENTROU sem a foto que quem chamou
     * pediu. Baixar antes faz a recusa ser inteira.
     *
     * O downloader é o MESMO da planilha (teto por item, assinatura dos bytes,
     * guarda anti-SSRF, limpeza do que já subiu quando uma falha): um segundo
     * baixador aqui divergiria do primeiro na primeira correção de segurança.
     */
    const produtoId = urls.length > 0 ? randomUUID() : undefined;
    let caminhos: string[] | undefined;
    if (produtoId) {
      const guardadas = await guardarFotosPorUrl({ orgId, produtoId, urls, t });
      if (!guardadas.ok) {
        // 422 e não 500: o corpo é que está errado (link morto, arquivo que não é
        // foto, acima de 5 MB), e quem lê é quem integrou.
        return fail("validation_failed", guardadas.motivo, 422, {
          requestId,
          details: { fotos: [guardadas.motivo] },
        });
      }
      caminhos = guardadas.caminhos;
    }

    const { data, error } = await admin
      .from("catalog_products")
      .insert({
        ...campos,
        ...(produtoId ? { id: produtoId } : {}),
        ...(caminhos ? { fotos: caminhos } : {}),
        moeda,
        organization_id: orgId,
        origem: "manual",
      })
      .select(COLUNAS_DO_PRODUTO)
      .single();

    if (error) {
      // Os arquivos já subiram e a linha não existe: sem esta limpeza, um código
      // repetido deixaria fotos órfãs no bucket pagas por ninguém.
      if (produtoId && caminhos?.length) {
        await apagarDoBucket(orgId, produtoId, caminhos, requestId);
      }
      // 23505 = já existe produto com este código nesta organização. A recusa
      // nomeia o campo porque quem lê é quem digitou.
      if (error.code === "23505") {
        return fail("conflict", t("Já existe um produto com esse código."), 409, { requestId });
      }
      return fail("internal_error", "Erro ao salvar o produto.", 500, { requestId });
    }

    await audit({
      organizationId: orgId,
      ...atorDoAudit(authz),
      action: "catalog_product.created",
      resourceType: "catalog_products",
      resourceId: (data as unknown as { id: string }).id,
      requestId,
    });
    return data;
  };

  try {
    if (idempotencyKey === null) {
      const { resposta } = await criar();
      return ok(resposta, { requestId, status: 201 });
    }
    const desfecho = await comIdempotencia({
      db: createAdminClient(),
      organizationId: orgId,
      endpoint: ENDPOINT_DA_CRIACAO,
      chave: idempotencyKey,
      ator: identidadeDoAtor(authz.actor),
      corpo: parsed.data,
      executar: criar,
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
        t("A mesma criação ainda está em curso. Tente de novo em instantes."),
        409,
        { requestId },
      );
    }
    return ok(desfecho.resposta, { requestId, status: desfecho.status as 200 | 201 });
  } catch (err) {
    if (err instanceof RecusaDoProduto) return err.resposta;
    throw err;
  }
}
