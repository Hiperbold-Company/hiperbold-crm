/**
 * GET  /api/v1/leads/:id/vendas — as vendas registradas do negócio, da mais recente para a mais antiga.
 * POST /api/v1/leads/:id/vendas { valor_cents, data, observacao? } — registra uma venda, em qualquer etapa.
 *
 * O VALOR do negócio passa a ser a soma das vendas (gatilho, migration 1305); a resposta do POST traz o
 * número que o banco guardou.
 *
 * Quem pode: leitura `viewer`; escrita na permissão `negocios.registrar` (piso `agent`), e só em negócio
 * que a pessoa enxerga: ele é lido pela SESSÃO (RLS) antes de o admin gravar, porque a tabela não dá
 * INSERT a `authenticated`. A organização sai da sessão, nunca do corpo.
 *
 * Primeira venda em negócio já Ganho e com valor: o banco grava junto o valor do fechamento, na data dele, e
 * a auditoria guarda esse valor (`valor_original_cents`).
 *
 * EXIGE `Idempotency-Key` (400 sem ela): venda em dobro é receita em dobro. Reenviar a mesma tentativa devolve
 * a venda já gravada. O recibo não guarda a observação (texto livre fica só na venda, onde a LGPD o alcança).
 * A chave mora também na própria venda, única por empresa: quando o banco gravou e a resposta se perdeu não há
 * recibo, e é por ela que a nova tentativa acha a venda e completa a auditoria e a linha do tempo que faltaram.
 *
 * FUNÇÃO OPCIONAL da empresa (`settings.crm.registrar_venda`, desligada de fábrica): desligada, a venda nova é
 * 403 `registrar_venda_desligado`. A tentativa cuja venda já estava gravada continua recebendo a venda, e não
 * conseguir ler a chave é erro interno, nunca "desligado". GET e DELETE não dependem dela.
 *
 * A venda é de quem é dono do negócio neste momento (`owner_user_id`, gravado pelo banco).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { diaLocalISO } from "@/lib/agenda/fuso";
import { chaveDaRequisicao, comIdempotencia, identidadeDoAtor } from "@/lib/api/idempotency";
import { fail, falhaInterna, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  fechamentoGravadoJunto,
  registrarAtividadeDeVenda,
  rastroDaVenda,
  valorDoNegocioDepoisDaVenda,
} from "@/lib/leads/vendas-do-negocio";
import { exigirPermissao } from "@/lib/permissoes/servidor";
import { ehUuid } from "@/lib/query/cursor-seguro";
import {
  COLUNAS_DA_VENDA,
  MAXIMO_DE_VENDAS_POR_NEGOCIO,
  vendaDoNegocioCreateSchema,
} from "@/lib/schemas/lead-vendas";
import { registrarVendaLigado } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

export const dynamic = "force-dynamic";

const ENDPOINT = "POST /api/v1/leads/:id/vendas";

type Contexto = { params: Promise<{ id: string }> };
type VendaGravada = { id: string; data: string; valor_cents: number; lead_value_cents: number | null };

/** O banco recusou por regra de negócio (teto de vendas, valor fora do limite): 422, nunca 500. */
class VendaRecusada extends Error {
  constructor(readonly codigo: string) {
    super("venda_recusada");
  }
}

/** "Registrar venda" está desligado na empresa e a chave não é de venda já gravada: 403. */
class RegistroDesligado extends Error {}

/** A chave já é de uma venda diferente desta (outro negócio, valor, dia, texto ou pessoa): 409. */
class ChaveDeOutraVenda extends Error {}

type VendaDaChave = {
  id: string;
  created_at: string;
  lead_id: string;
  valor_cents: number;
  data: string;
  observacao: string | null;
  created_by: string | null;
};

export async function GET(_req: NextRequest, ctx: Contexto): Promise<Response> {
  const requestId = randomUUID();
  const { id: leadId } = await ctx.params;
  const authz = await requireRole("viewer", { requestId, resource: "crm_lead_vendas" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma ?? "pt-BR");
  if (!ehUuid(leadId)) return fail("not_found", t("Negócio não encontrado."), 404, { requestId });

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("crm_lead_vendas")
    .select(COLUNAS_DA_VENDA)
    .eq("organization_id", authz.org.orgId)
    .eq("lead_id", leadId)
    .order("data", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(MAXIMO_DE_VENDAS_POR_NEGOCIO);
  if (error) return falhaInterna("internal_error", error, { requestId });
  return ok(data ?? [], { requestId });
}

export async function POST(req: NextRequest, ctx: Contexto): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id: leadId } = await ctx.params;
  const authz = await exigirPermissao("negocios.registrar", { requestId, resource: "crm_lead_vendas" });
  if (!authz.ok) return authz.response;
  const { user, org } = authz;
  const t = (texto: string) => traduzir(texto, user.idioma ?? "pt-BR");
  if (!ehUuid(leadId)) return fail("not_found", t("Negócio não encontrado."), 404, { requestId });

  const chave = chaveDaRequisicao(req);
  if (chave === null) {
    return fail("missing_idempotency_key", t("Header Idempotency-Key é obrigatório."), 400, { requestId });
  }
  if (!ehUuid(chave)) {
    return fail("validation_failed", t("Idempotency-Key deve ser UUID"), 422, { requestId });
  }

  const hoje = diaLocalISO(new Date(), fusoUtilizavel(org.timezone));
  const parsed = vendaDoNegocioCreateSchema(hoje).safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t(parsed.error.issues[0]?.message ?? "Dados inválidos."), 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }
  const venda = parsed.data;
  const supabase = await createClient();
  const { data: lead, error: leadErr } = await supabase
    .from("crm_leads")
    .select("id, contact_id")
    .eq("organization_id", org.orgId)
    .eq("id", leadId)
    .maybeSingle();
  if (leadErr) return falhaInterna("internal_error", leadErr, { requestId });
  if (!lead) return fail("not_found", t("Negócio não encontrado."), 404, { requestId });

  /**
   * A venda que ESTA chave já gravou, ou `null`. LANÇA quando a chave é de outra venda e quando a leitura
   * falha. Observação nula na gravada vale como igual: o banco a descarta quando o contato foi anonimizado.
   */
  async function vendaDaChave(): Promise<VendaDaChave | null> {
    const { data, error } = await createAdminClient()
      .from("crm_lead_vendas")
      .select("id, created_at, lead_id, valor_cents, data, observacao, created_by")
      .eq("organization_id", org.orgId)
      .eq("chave_idempotencia", chave)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const gravada = data as VendaDaChave;
    const mesma =
      gravada.lead_id === leadId &&
      Number(gravada.valor_cents) === venda.valor_cents &&
      gravada.data === venda.data &&
      gravada.created_by === user.id &&
      (gravada.observacao === null || gravada.observacao === venda.observacao);
    if (!mesma) throw new ChaveDeOutraVenda();
    return gravada;
  }

  /** LANÇA quando não consegue ler: "não sei" não pode virar "desligado". */
  async function registroLigado(admin: ReturnType<typeof createAdminClient>): Promise<boolean> {
    const { data, error } = await admin.from("organizations").select("settings").eq("id", org.orgId).maybeSingle();
    if (error || !data) throw error ?? new Error("organização não lida");
    return registrarVendaLigado((data as { settings: unknown }).settings);
  }

  /** LANÇA quando o banco recusa: tentativa que falhou não deixa recibo. */
  async function gravar(): Promise<{ resposta: VendaGravada; status: number }> {
    const admin = createAdminClient();
    let criada: { id: string; created_at: string } | null = null;
    let repetida: VendaDaChave | null = null;
    if (await registroLigado(admin)) {
      const { data, error } = await admin
        .from("crm_lead_vendas")
        .insert({
          organization_id: org.orgId,
          lead_id: leadId,
          valor_cents: venda.valor_cents,
          data: venda.data,
          observacao: venda.observacao,
          created_by: user.id,
          chave_idempotencia: chave,
        })
        .select("id, created_at")
        .single();
      criada = error ? null : data;
      // Qualquer recusa, e não só a do índice único da chave: com 200 vendas, a repetição da última esbarra
      // no teto antes de chegar ao índice.
      if (!criada) repetida = await vendaDaChave();
      if (!criada && !repetida) {
        if (error && (error.code === "PT422" || error.code === "23514")) throw new VendaRecusada(error.code);
        throw error ?? new Error("insert sem retorno");
      }
    } else {
      repetida = await vendaDaChave();
      if (!repetida) throw new RegistroDesligado();
    }
    const { id: vendaId, created_at: criadaEm } = (repetida ?? criada)!;
    const jaTem = repetida
      ? await rastroDaVenda(admin, org.orgId, leadId, vendaId)
      : { atividade: false, auditoria: false };
    const fechamento = await fechamentoGravadoJunto(supabase, org.orgId, leadId, criadaEm);

    if (!jaTem.atividade) {
      await registrarAtividadeDeVenda(supabase, {
        tipo: "lead_sale_registered",
        organizationId: org.orgId,
        leadId,
        contactId: (lead as { contact_id: string | null }).contact_id,
        userId: user.id,
        vendaId,
        data: venda.data,
        requestId,
      });
    }
    if (!jaTem.auditoria) {
      await audit({
        organizationId: org.orgId,
        actorUserId: user.id,
        action: "lead.sale_registered",
        resourceType: "crm_lead",
        resourceId: leadId,
        requestId,
        metadata: {
          venda_id: vendaId,
          valor_cents: venda.valor_cents,
          data: venda.data,
          ...(fechamento
            ? {
                negocio_ja_ganho: true,
                valor_original_cents: fechamento.valor_cents,
                data_do_fechamento: fechamento.data,
              }
            : {}),
        },
      });
    }
    return {
      status: 201,
      resposta: {
        id: vendaId,
        data: venda.data,
        valor_cents: venda.valor_cents,
        lead_value_cents: await valorDoNegocioDepoisDaVenda(supabase, org.orgId, leadId),
      },
    };
  }

  const chaveEmConflito = () =>
    fail("idempotency_conflict", t("Esta chave de idempotência já foi usada com outro conteúdo."), 409, { requestId });

  try {
    const desfecho = await comIdempotencia<VendaGravada>({
      // O recibo é só do servidor (0969): `idempotency_keys` não dá acesso à sessão.
      db: createAdminClient(),
      organizationId: org.orgId,
      endpoint: ENDPOINT,
      chave,
      ator: identidadeDoAtor({ type: "user", id: user.id }),
      corpo: { lead_id: leadId, ...venda },
      executar: gravar,
    });
    if (desfecho.tipo === "conflito") return chaveEmConflito();
    if (desfecho.tipo === "em_curso") {
      return fail(
        "idempotency_in_progress",
        t("A mesma requisição ainda está em curso. Tente de novo em instantes."),
        409,
        { requestId },
      );
    }
    return ok(desfecho.resposta, { requestId, status: 201 });
  } catch (erro) {
    if (erro instanceof ChaveDeOutraVenda) return chaveEmConflito();
    if (erro instanceof RegistroDesligado) {
      return fail(
        "registrar_venda_desligado",
        t("Registrar venda está desligado nesta empresa. Um administrador liga em Configurações › Recursos opcionais."),
        403,
        { requestId },
      );
    }
    if (erro instanceof VendaRecusada) {
      return fail(
        "validation_failed",
        erro.codigo === "PT422" ? t("Esse negócio já tem o máximo de vendas.") : t("Dados inválidos."),
        422,
        { requestId },
      );
    }
    return falhaInterna("internal_error", erro, { requestId });
  }
}
