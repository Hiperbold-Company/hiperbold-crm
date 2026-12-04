import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/contacts/export — baixa contatos em CSV (UTF-8 com BOM, vírgula). Hiperbold: seleção e filtros
 *   da tela de Contatos (CBEXS).
 * GET  /api/v1/contacts/export?formato=csv|vcf — a base de contatos DE VOLTA, do upstream (issue #2759):
 *   backup, migração e portabilidade (LGPD art. 18, V). Documentação completa junto do `GET`, abaixo.
 *
 * Corpo, um dos dois:
 *   { ids: [uuid, …] }       a seleção da tela
 *   { filtro: {…}, esperado?: N }   "todos do filtro", resolvido no servidor pela MESMA régua da lista;
 *                            com `esperado`, se o conjunto mudou desde que a pessoa viu → 409
 *
 * Por que POST e não GET: a seleção pode ter milhares de ids, que não cabem numa URL. A
 * guarda de suporte (`requireSupportWrite`) vale mesmo assim: um acompanhamento
 * administrativo somente-leitura não leva a base de contatos para fora.
 *
 * Papel: `manager` ou acima, só por sessão de navegador (a rota não está em `public-paths`: Bearer
 * é barrado no proxy). Não havia exportação de contatos antes desta; o piso é o de quem já
 * exporta a auditoria (`audit/export`). Teto de chamadas por usuário (rate limit).
 *
 * CPF: sai em claro só para gerente ou acima (o papel que o vê na ficha, decisão do dono do produto
 * em 04/11/2026); campo personalizado com chave de documento nunca sai. Contato anonimizado (LGPD)
 * não sai. Teto de 20.000 linhas, com mensagem clara. Audit `contacts.exported` com a contagem e o
 * resumo do filtro — sem dado pessoal.
 *
 * `colunas` (opcional, "Escolher colunas para exportar"): as colunas pedidas, NESTA ordem, validadas
 * contra a lista de `lib/contacts/colunas-da-exportacao.ts` (desconhecida ou repetida → 422). Campo
 * ou UTM não público some para quem não é administrador (o mesmo recorte do arquivo de sempre);
 * `cpf` pedido abaixo de gerente → 403. Sem `colunas`, o arquivo de sempre.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { ApiError } from "@/lib/api/types";
import { fail, MENSAGEM_DE_FALHA_INTERNA } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { roleAtLeast } from "@/lib/auth/types";
import { recusaDoFiltroPorCampoRestrito } from "@/lib/campos/filtro-restrito";
import { chavesRestritasDaOrganizacao } from "@/lib/campos/chaves-restritas";
import {
  chavesRestritasDosCampos,
  leitorVeCamposRestritos,
  recortarValores,
  unirChavesRestritas, chaveEhRestrita } from "@/lib/campos/recorte-por-papel";
import { cpfsDecifradosDosContatos, tiposDoDocumentoDosContatos } from "@/lib/contacts/cpf-do-contato";
import { perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";
import { exigirPermissao } from "@/lib/permissoes/servidor";
import { resolverAlvoDeLote } from "@/lib/contacts/alvo-de-lote";
import {
  csvDosContatos,
  nomeDoArquivo,
  vcardsDosContatos,
  type ContatoParaExportar,
  type FormatoDeExport,
} from "@/lib/contacts/exportar";
import { ehColunaDeCampo, exportacaoPedeUtm } from "@/lib/contacts/colunas-da-exportacao";
import { PREFIXO_DE_CAMPO } from "@/lib/contacts/colunas-da-lista";
import { montarCsvComColunas, montarCsvDeContatos, type ContatoParaCsv } from "@/lib/contacts/exportar-csv";
import {
  ehChaveDeUtm,
  lerNegociosComUtm,
  utmsMaisRecentesPorContato,
  type NegocioComUtm,
  type UtmsDoContato,
} from "@/lib/contacts/utm-dos-negocios";
import { campoDoFiltro, resumoDoFiltroParaAuditoria } from "@/lib/contacts/filtros";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  contactListQuerySchema,
  contactsExportSchema,
  TETO_DA_EXPORTACAO,
  validateRequest,
} from "@/lib/schemas";
import { createClient } from "@/lib/supabase/server";
import { listContactsHandler, type ContatoPublico } from "../_handler";

/** O país da organização tem seletor de tipo de documento (hoje, os EUA)? */
async function paisTemTipoDeDocumento(
  supabase: Parameters<typeof perfilDaOrganizacao>[0],
  orgId: string,
): Promise<boolean> {
  return ((await perfilDaOrganizacao(supabase, orgId)).tiposDeDocumento?.length ?? 0) > 0;
}

export const dynamic = "force-dynamic";

const COLUNAS =
  "id, name, display_name, email, phone_number, tags, source, created_at, last_activity_at, custom_fields, leads:crm_leads!crm_leads_contact_id_fkey(pipeline_id, stage_id)";
/** As colunas a mais que só a exportação com colunas escolhidas lê (aniversário e status). */
const COLUNAS_DA_ESCOLHA = `${COLUNAS}, birthdate, is_blocked, is_personal`;
const BLOCO_DE_IDS = 100;
/** Chamadas por usuário por janela: cada uma leva dado pessoal de até 20.000 contatos para fora. */
const CHAMADAS_POR_JANELA = 6;
const JANELA_EM_SEGUNDOS = 60;
const LEITURAS_EM_PARALELO = 5;

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await exigirPermissao("contatos.exportar", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const organizationId = authz.org.orgId;
  const timezone = authz.org.timezone ?? null;

  const limite = await checkRateLimit(`contacts:export:${authz.user.id}`, CHAMADAS_POR_JANELA, JANELA_EM_SEGUNDOS);
  if (!limite.allowed) {
    return fail("rate_limited", t("Muitas exportações em pouco tempo. Tente de novo em instantes."), 429, {
      requestId,
      headers: { "Retry-After": String(JANELA_EM_SEGUNDOS) },
    });
  }

  let corpo;
  try {
    corpo = await validateRequest(contactsExportSchema, req);
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, {
        details: err.details as Record<string, unknown> | undefined,
        requestId,
      });
    }
    throw err;
  }

  // `cpf` pedido por quem não vê o CPF na ficha: recusa explícita, antes de qualquer leitura.
  const colunasPedidas = corpo.colunas;
  if (colunasPedidas?.includes("cpf") && !podeVerCpf(authz.org.role)) {
    return fail("forbidden_role", t("Seu papel não permite exportar o CPF."), 403, { requestId });
  }

  const supabase = await createClient();
  const ctx = { organizationId, requestId, timezone };
  // 1015: filtro por campo não público é oráculo do valor — só administrador.
  if ("filtro" in corpo) {
    const recusaDoCampo = await recusaDoFiltroPorCampoRestrito(
      supabase,
      organizationId,
      campoDoFiltro(corpo.filtro),
      authz.org.role,
      requestId,
    );
    if (recusaDoCampo) return recusaDoCampo;
  }

  try {
    // Os dois modos passam pela MESMA resolução do lote: o filtro vira ids no servidor (com o teto e
    // a conferência de `esperado`) e só então se lê cada contato. Anonimizado e lápide ficam de fora.
    const alvo = await resolverAlvoDeLote(supabase, corpo, ctx, TETO_DA_EXPORTACAO, t);
    if (!alvo.ok) return fail(alvo.code, alvo.message, alvo.status, { requestId });

    const fatias: string[][] = [];
    for (let i = 0; i < alvo.ids.length; i += BLOCO_DE_IDS) fatias.push(alvo.ids.slice(i, i + BLOCO_DE_IDS));
    const contatos: Array<ContatoParaCsv & { id: string }> = [];
    for (let i = 0; i < fatias.length; i += LEITURAS_EM_PARALELO) {
      const lidas = await Promise.all(
        fatias.slice(i, i + LEITURAS_EM_PARALELO).map(async (fatia) => {
          const { data, error } = await supabase
            .from("contacts")
            .select(colunasPedidas ? COLUNAS_DA_ESCOLHA : COLUNAS)
            .eq("organization_id", organizationId)
            .is("is_merged_into", null)
            .eq("is_anonymized", false)
            .in("id", fatia);
          if (error) throw new ApiError(500, "internal_error", undefined, requestId, error.message);
          return (data ?? []) as unknown as Array<ContatoParaCsv & { id: string }>;
        }),
      );
      for (const l of lidas) contatos.push(...l);
    }

    if (contatos.length === 0) {
      return fail("not_found", t("Nenhum contato para exportar."), 404, { requestId });
    }

    // CPF em claro, pelo MESMO caminho da ficha (cliente de serviço + `fn_decrypt_oauth`, D-216) e o
    // MESMO papel mínimo dela (manager): a permissão de exportar é liberável até o Leitor, e o
    // Leitor não vê CPF na ficha. O audit abaixo registra se o CPF saiu — nunca o valor.
    // Com colunas escolhidas, o CPF só é decifrado se foi pedido: `cpf_incluido` diz o que SAIU.
    const comCpf = podeVerCpf(authz.org.role) && (colunasPedidas ? colunasPedidas.includes("cpf") : true);
    // EUA: o documento sai rotulado pelo TIPO (migration 1020), com a mesma visibilidade do número —
    // por isso o país só é lido para quem vê o documento.
    const comTipoDeDocumento =
      comCpf && (await paisTemTipoDeDocumento(supabase, organizationId));
    if (comCpf) {
      const cpfs = await cpfsDecifradosDosContatos(
        organizationId,
        contatos.map((c) => c.id),
      );
      for (const c of contatos) c.cpf = cpfs.get(c.id) ?? null;
      if (comTipoDeDocumento) {
        const tipos = await tiposDoDocumentoDosContatos(organizationId, contatos.map((c) => c.id));
        for (const c of contatos) c.document_type = tipos.get(c.id) ?? null;
      }
    }

    const [funis, etapas, definicoes] = await Promise.all([
      supabase.from("crm_pipelines").select("id, name, settings").eq("organization_id", organizationId),
      supabase.from("crm_stages").select("id, name").eq("organization_id", organizationId),
      // Rótulo do campo do CONTATO pela definição da organização (migration 1015) — só quando as
      // colunas foram escolhidas: o arquivo de sempre segue com o rótulo do funil, como antes.
      colunasPedidas?.some(ehColunaDeCampo)
        ? supabase
            .from("custom_field_definitions")
            .select("key, label")
            .eq("organization_id", organizationId)
            .eq("entidade", "contato")
        : Promise.resolve({ data: [] as Array<{ key: string; label: string }>, error: null }),
    ]);
    const erroDeLeitura = funis.error ?? etapas.error ?? definicoes.error;
    if (erroDeLeitura) {
      throw new ApiError(500, "internal_error", undefined, requestId, erroDeLeitura.message);
    }
    const rotulosDeCampo = new Map<string, string>();
    for (const d of (definicoes.data ?? []) as Array<{ key?: unknown; label?: unknown }>) {
      if (typeof d.key === "string" && typeof d.label === "string") rotulosDeCampo.set(d.key, d.label);
    }
    for (const f of funis.data ?? []) {
      const declarados = (f.settings as { fields?: Array<{ key?: unknown; label?: unknown }> } | null)?.fields;
      for (const c of declarados ?? []) {
        if (typeof c.key === "string" && typeof c.label === "string" && !rotulosDeCampo.has(c.key)) {
          rotulosDeCampo.set(c.key, c.label);
        }
      }
    }

    // 1015: campo não público (rótulo e valor) só sai na exportação de administrador.
    let ehRestritaParaOLeitor: (chave: string) => boolean = () => false;
    if (!leitorVeCamposRestritos(authz.org.role)) {
      const lidas = await chavesRestritasDaOrganizacao(supabase, organizationId, requestId);
      if (!lidas.ok) throw new ApiError(500, "internal_error", undefined, requestId, MENSAGEM_DE_FALHA_INTERNA);
      const restritas = unirChavesRestritas(
        lidas.chaves,
        ...(funis.data ?? []).map((f) => chavesRestritasDosCampos((f.settings as { fields?: unknown } | null)?.fields)),
      );
      for (const c of contatos) c.custom_fields = recortarValores(c.custom_fields, restritas, authz.org.role);
      const ehRestrita = chaveEhRestrita(restritas);
      for (const chave of [...rotulosDeCampo.keys()]) if (ehRestrita(chave)) rotulosDeCampo.delete(chave);
      ehRestritaParaOLeitor = ehRestrita;
    }

    // As colunas que de fato saem: campo ou UTM não público some INTEIRO (cabeçalho e valor) para
    // quem não é administrador — o UTM é chave de `custom_fields` do negócio, e o recorte é o mesmo.
    const colunasEfetivas = colunasPedidas?.filter((id) => {
      if (ehColunaDeCampo(id)) return !ehRestritaParaOLeitor(id.slice(PREFIXO_DE_CAMPO.length));
      if (ehChaveDeUtm(id)) return !ehRestritaParaOLeitor(id);
      return true;
    });

    if (colunasEfetivas && exportacaoPedeUtm(colunasEfetivas)) {
      const utms = await utmsDosContatos(supabase, organizationId, fatias, requestId);
      for (const c of contatos) c.utms = utms.get(c.id) ?? {};
    }

    const referencias = {
      timezone,
      funis: new Map((funis.data ?? []).map((f) => [f.id as string, f.name as string])),
      etapas: new Map((etapas.data ?? []).map((e) => [e.id as string, e.name as string])),
      rotulosDeCampo,
      comCpf,
      comTipoDeDocumento,
    };
    const csv = colunasEfetivas
      ? montarCsvComColunas(contatos, colunasEfetivas, referencias)
      : montarCsvDeContatos(contatos, referencias);

    await audit({
      action: "contacts.exported",
      actorUserId: authz.user.id,
      organizationId,
      resourceType: "contact",
      requestId,
      metadata: {
        modo: alvo.modo,
        linhas: contatos.length,
        cpf_incluido: comCpf,
        // As colunas que saíram (ids e chaves de campo, nunca valores); ausente = o arquivo de sempre.
        ...(colunasEfetivas ? { colunas: colunasEfetivas } : {}),
        ...("filtro" in corpo ? { filtro: resumoDoFiltroParaAuditoria(corpo.filtro) } : { pedidos: corpo.ids.length }),
      },
    });

    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        // Dado pessoal da organização: nunca em cache de navegador ou de proxy.
        "Cache-Control": "no-store, private",
        "Content-Disposition": `attachment; filename="contatos-${new Date().toISOString().slice(0, 10)}.csv"`,
        "X-Request-Id": requestId,
        "X-Contatos-Exportados": String(contatos.length),
      },
    });
  } catch (err) {
    if (err instanceof ApiError) return fail(err.code, err.message, err.status, { requestId });
    throw err;
  }
}

/**
 * Os UTMs de cada contato exportado, pelo negócio mais recente que tem cada chave — a MESMA conta da
 * coluna da tela (`utmsMaisRecentesPorContato`). Uma consulta por bloco de ids (não uma para os
 * 20.000: o teto de linhas por consulta cortaria em silêncio), com a organização da sessão e a RLS
 * de `crm_leads` limitando aos negócios que o usuário enxerga. Só as 5 chaves voltam, nunca o JSON.
 */
async function utmsDosContatos(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  fatias: string[][],
  requestId: string,
): Promise<Map<string, UtmsDoContato>> {
  const negocios: NegocioComUtm[] = [];
  for (let i = 0; i < fatias.length; i += LEITURAS_EM_PARALELO) {
    const lidas = await Promise.all(
      fatias.slice(i, i + LEITURAS_EM_PARALELO).map(async (fatia) => {
        const lido = await lerNegociosComUtm(supabase, organizationId, fatia);
        if (lido.error) throw new ApiError(500, "internal_error", undefined, requestId, lido.error);
        return lido.negocios;
      }),
    );
    for (const l of lidas) negocios.push(...l);
  }
  return utmsMaisRecentesPorContato(negocios);
}

/** O CPF sai só para quem o vê na ficha do contato (manager+, `getContactHandler`). */
function podeVerCpf(role: string | null | undefined): boolean {
  return roleAtLeast(role, "manager");
}

/** A página da lista é esta: é o teto do `limit` do `contactListQuerySchema`. */
const TAMANHO_DA_PAGINA = 100;
/** Mesmo teto do export de auditoria — cabe na memória do processo que serve o CRM. */
const TETO_DO_EXPORT = 10_000;
const FORMATOS: readonly FormatoDeExport[] = ["csv", "vcf"];

/**
 * GET /api/v1/contacts/export — a base de contatos DE VOLTA para quem opera
 * (issue #2759).
 *
 * A tela de Contatos só importava: `POST /api/v1/contacts/import` existia desde
 * o PR #313 e não tinha porta de saída, então backup, migração entre
 * instalações e pedido de portabilidade (LGPD art. 18, V; GDPR art. 20) se
 * atendiam com SSH + psql — o terminal que o produto existe para eliminar.
 * Excluir já era possível (fila de redação/anonimização de `target_kind=
 * 'contact'`), devolver os dados ao titular, não.
 *
 * ─── O fluxo é o do export que já existe ────────────────────────────────────
 *
 * Mesma forma de `app/api/v1/audit/export/route.ts`:
 *
 *   - papel ANTES de qualquer leitura (`requireRole`, aqui `manager` — ver
 *     abaixo), Zod na query, paginação em BLOCOS porque o PostgREST corta
 *     resposta em `max_rows` (a lição da #2561: `.limit(10_000)` devolvia
 *     1.000 linhas caladas e o arquivo saía pela metade);
 *   - `Content-Type` próprio + `Content-Disposition: attachment;
 *     filename="contatos-YYYY-MM-DD[-parcial].csv|vcf"` — o mesmo envelope do
 *     export de auditoria, com o prefixo do recurso; `-parcial` quando o teto
 *     corta a seleção (a tela baixa pelo navegador e não vê o
 *     `X-Export-Truncado`).
 *
 * Nem um formato a mais: CSV é o que a própria tela importa (`lib/contacts/
 * csv.ts`), vCard é o que o celular importa e o produto já lê (#2712).
 *
 * ─── Papel ──────────────────────────────────────────────────────────────────
 *
 * Hiperbold: a permissão por perfil `contatos.exportar` (padrão `manager`, a
 * mesma do POST). O CPF sai só para manager+ (o mesmo papel que abre o CPF na
 * ficha), decifrado no servidor por `cpfsDecifradosDosContatos` (D-216: a
 * sessão do usuário não lê `cpf_encrypted`, e a lista não traz `cpf_hash`).
 * Rate limit por usuário igual ao do POST.
 *
 * ─── LGPD ───────────────────────────────────────────────────────────────────
 *
 * O audit registra QUEM, QUANDO e QUANTOS registros saíram — nunca o termo de
 * busca nem o conteúdo (mesma régua do export de conversa em PDF, #1982), e
 * se o CPF foi incluído (`cpf_incluido`), nunca o valor.
 */
export async function GET(req: NextRequest): Promise<Response> {
  // Suporte somente-leitura não leva a base para fora — a mesma guarda do POST.
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  // Hiperbold: a mesma permissão por perfil do POST (`contatos.exportar`), não só o papel.
  const authz = await exigirPermissao("contatos.exportar", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  // O MESMO balde do POST: as duas portas levam a base para fora.
  const limite = await checkRateLimit(`contacts:export:${authz.user.id}`, CHAMADAS_POR_JANELA, JANELA_EM_SEGUNDOS);
  if (!limite.allowed) {
    return fail("rate_limited", t("Muitas exportações em pouco tempo. Tente de novo em instantes."), 429, {
      requestId,
      headers: { "Retry-After": String(JANELA_EM_SEGUNDOS) },
    });
  }

  const url = new URL(req.url);
  // 422 em formato desconhecido, igual ao export de conversa: silenciar o
  // pedido errado aqui é como quem integra descobre que a URL mudou.
  const bruto = (url.searchParams.get("formato") ?? "csv").toLowerCase();
  if (!FORMATOS.includes(bruto as FormatoDeExport)) {
    return fail(
      "validation_failed",
      t("Formato não suportado: use ?formato=csv ou ?formato=vcf."),
      422,
      { requestId },
    );
  }
  const formato = bruto as FormatoDeExport;

  const filtros = contactListQuerySchema.safeParse({
    search: url.searchParams.get("search") ?? undefined,
    // `getAll` (#1274): a repetição na URL sóe viva por aqui, como na lista.
    tag: url.searchParams.getAll("tag"),
    modo: url.searchParams.get("modo") ?? undefined,
    source: url.searchParams.get("source") ?? undefined,
    pessoais: url.searchParams.get("pessoais") ?? undefined,
    blocked: url.searchParams.get("blocked") ?? undefined,
    order_by: url.searchParams.get("order_by") ?? undefined,
    order_dir: url.searchParams.get("order_dir") ?? undefined,
    limit: String(TAMANHO_DA_PAGINA),
  });
  if (!filtros.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      details: filtros.error.flatten().fieldErrors as Record<string, unknown>,
      requestId,
    });
  }

  const supabase = await createClient();
  // O MESMO handler da tela: é ele que garante que exportar é exportar o que a
  // lista mostra — escopo da org ATIVA, `kind='person'`, lápide de fusão, piso
  // de busca, etiquetas em E/OU. Reescrever o WHERE aqui seria uma SEGUNDA
  // resposta para a mesma pergunta, pronta para divergir da primeira.
  const ctx = {
    organization_id: authz.org.orgId,
    actor: { type: "user" as const, id: authz.user.id },
    requestId,
    idioma: authz.user.idioma,
  };

  const lidos: ContatoPublico[] = [];
  let cursor: string | undefined;
  let truncado = false;

  try {
    for (;;) {
      const { contacts, cursor: proximo, has_more } = await listContactsHandler(
        supabase,
        ctx,
        { ...filtros.data, cursor },
      );
      if (contacts.length === 0) break;
      lidos.push(...contacts);
      if (lidos.length >= TETO_DO_EXPORT) {
        truncado = has_more || lidos.length > TETO_DO_EXPORT;
        break;
      }
      if (!has_more || !proximo) break;
      cursor = proximo;
    }
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, { requestId });
    }
    throw err;
  }

  const exportados = lidos.slice(0, TETO_DO_EXPORT);
  const comCpf = podeVerCpf(authz.org.role);
  const comTipoDeDocumento = comCpf && (await paisTemTipoDeDocumento(supabase, authz.org.orgId));
  let cpfs = new Map<string, string>();
  let tipos = new Map<string, string>();
  if (comCpf) {
    const comDocumento = exportados.filter((c) => c.cpf_available).map((c) => c.id);
    cpfs = await cpfsDecifradosDosContatos(authz.org.orgId, comDocumento);
    if (comTipoDeDocumento) tipos = await tiposDoDocumentoDosContatos(authz.org.orgId, comDocumento);
  }
  const contatos: ContatoParaExportar[] = exportados.map((c) => ({
    name: c.name,
    display_name: c.display_name,
    email: c.email,
    phone_number: c.phone_number,
    cpf: cpfs.get(c.id) ?? null,
    document_type: tipos.get(c.id) ?? null,
    birthdate: c.birthdate,
    tags: c.tags,
  }));

  const corpo = formato === "csv" ? csvDosContatos(contatos, { comTipoDeDocumento }) : vcardsDosContatos(contatos);

  await audit({
    action: "contacts.exported",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "contact",
    resourceId: null,
    requestId,
    metadata: {
      actor_type: "user",
      formato,
      total: contatos.length,
      truncado,
      // Se o CPF foi incluído (papel manager+), nunca o valor.
      cpf_incluido: comCpf,
      // O FILTRO, nunca o TEXTO do filtro: termo de busca é dado de quem foi
      // buscado, e o audit de export existe para provar que saiu QUANTO, não
      // para guardar quem a pessoa estava procurando.
      filtros: {
        busca: filtros.data.search !== undefined,
        etiquetas: filtros.data.tag?.length ?? 0,
        origem: filtros.data.source ?? null,
        pessoais: filtros.data.pessoais,
      },
    },
  });

  return new Response(corpo, {
    status: 200,
    headers: {
      "Content-Type": formato === "csv" ? "text/csv; charset=utf-8" : "text/vcard; charset=utf-8",
      "Content-Disposition": `attachment; filename="${nomeDoArquivo(formato, new Date(), truncado)}"`,
      "Cache-Control": "no-store",
      "X-Request-Id": requestId,
      ...(truncado ? { "X-Export-Truncado": "true" } : {}),
    },
  });
}
