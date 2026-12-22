/**
 * GET /api/v1/reports/financeiro/exportar — o Faturamento do período, em CSV.
 *
 * Os números são os de `fn_relatorio_financeiro` (a MESMA função que alimenta a
 * tela): esta rota não soma nada, só formata (`lib/faturamento/csv.ts`).
 *
 * - A organização sai da SESSÃO (`requireRole`), nunca da query nem do corpo: o
 *   parâmetro `organization_id`, se vier, é ignorado. Pedir o CSV de outra
 *   empresa não tem caminho — a função recebe só a organização da sessão, e a
 *   função é INVOKER, então a RLS continua decidindo.
 * - Papel: o da tela (`viewer`).
 * - Nomes de clientes e de quem atendeu são resolvidos aqui, de novo com a
 *   organização da sessão no filtro; o relatório devolve só ids.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { audit, isServiceRoleConfigured } from "@/lib/audit";
import { falhaInterna, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { lerRecorte } from "@/lib/faturamento/recorte";
import { linhasDoFaturamento, montarCsv, type TotaisParaCsv } from "@/lib/faturamento/csv";
import { idsComVinculoComAEmpresa } from "@/lib/financeiro/membro-da-empresa";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { fusoDaOrganizacao } from "@/lib/propostas/data-no-fuso";
import { mesAteHoje } from "@/lib/relatorios/mes-da-empresa";
import { createClient } from "@/lib/supabase/server";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

export const dynamic = "force-dynamic";

/** Quantos dias um período pode cobrir — o mesmo limite da tela. */
const JANELA_MAXIMA_DIAS = 400;

/** A régua da exportação de contatos: cada chamada leva dado da empresa para fora. */
const CHAMADAS_POR_JANELA = 6;
const JANELA_EM_SEGUNDOS = 60;

const periodoSchema = z.object({
  de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inicial inválida."),
  ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data final inválida."),
});

type Relatorio = TotaisParaCsv & { por_moeda?: Record<string, TotaisParaCsv> };

export async function GET(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "reports" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const limite = await checkRateLimit(
    `reports:financeiro:export:${authz.user.id}`,
    CHAMADAS_POR_JANELA,
    JANELA_EM_SEGUNDOS,
  );
  if (!limite.allowed) {
    return fail(
      "rate_limited",
      t("Muitas exportações em pouco tempo. Tente de novo em instantes."),
      429,
      {
        requestId,
        headers: { "Retry-After": String(JANELA_EM_SEGUNDOS) },
      },
    );
  }

  const url = new URL(req.url);
  const supabase = await createClient();
  const padrao =
    url.searchParams.get("de") && url.searchParams.get("ate")
      ? null
      : mesAteHoje(await fusoDaOrganizacao(supabase, orgId));
  const lido = periodoSchema.safeParse({
    de: url.searchParams.get("de") ?? padrao?.de,
    ate: url.searchParams.get("ate") ?? padrao?.ate,
  });
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "período inválido", 422, {
      requestId,
    });
  }
  const { de, ate } = lido.data;
  // Mesmo recorte da tela: o CSV tem de bater com o que ela mostra.
  const recorte = lerRecorte(url, { userId: authz.user.id, role: authz.org.role }, requestId);
  if (!recorte.ok) return recorte.response;
  if (de > ate) {
    return fail("validation_failed", "A data inicial é depois da final.", 422, { requestId });
  }
  if ((Date.parse(ate) - Date.parse(de)) / 86_400_000 > JANELA_MAXIMA_DIAS) {
    return fail("validation_failed", "O período não pode passar de 400 dias.", 422, { requestId });
  }

  const { data, error } = await supabase.rpc("fn_relatorio_financeiro", {
    p_org: orgId,
    p_de: de,
    p_ate: ate,
    p_pipeline: recorte.recorte.pipelineId,
    p_owner: recorte.recorte.ownerUserId,
  });
  if (error) return falhaInterna("internal_error", error, { requestId });
  const r = data as Relatorio;

  // Um bloco por moeda: a da organização primeiro, as demais em ordem alfabética.
  // Sem `por_moeda` (período vazio), um bloco só com o topo na moeda da organização.
  const moedaDaOrg = await moedaDaOrganizacao(supabase, orgId);
  const porMoeda = Object.entries(r.por_moeda ?? {});
  const blocos: Array<[string, TotaisParaCsv]> =
    porMoeda.length === 0
      ? [[moedaDaOrg, r]]
      : porMoeda.sort(([a], [b]) =>
          a === moedaDaOrg ? -1 : b === moedaDaOrg ? 1 : a.localeCompare(b),
        );

  const todos = blocos.map(([, b]) => b);
  const idsDeContato = [...new Set(todos.flatMap((b) => b.por_cliente.map((c) => c.contact_id)))];
  const idsDeAtendente = [
    ...new Set(
      todos.flatMap((b) =>
        b.por_profissional.map((p) => p.attendant_user_id).filter((id): id is string => !!id),
      ),
    ),
  ];

  const contatos = new Map<string, { display_name: string | null; name: string | null }>();
  if (idsDeContato.length > 0) {
    const res = await supabase
      .from("contacts")
      .select("id, display_name, name")
      .eq("organization_id", orgId)
      .in("id", idsDeContato);
    if (res.error) return falhaInterna("internal_error", res.error, { requestId });
    for (const c of res.data ?? []) contatos.set(c.id, c);
  }

  // O nome só é resolvido para quem tem vínculo (ativo ou revogado) COM ESTA
  // empresa. O id em `commissions` pode ter sido gravado por qualquer uuid; quem
  // não é da empresa vira "Atendente xxxx" e o nome dele não sai daqui.
  const atendentes = new Map<string, string | null>();
  // Nome de quem atende só para agent ou acima, como `/team/assignable`: para
  // viewer, a tela também mostra "Atendente xxxx".
  if (roleAtLeast(authz.org.role, "agent") && idsDeAtendente.length > 0 && isServiceRoleConfigured()) {
    const admin = createAdminClient();
    let daEmpresa: Set<string>;
    try {
      daEmpresa = await idsComVinculoComAEmpresa(admin, orgId, idsDeAtendente);
    } catch (e) {
      return falhaInterna("internal_error", e, { requestId });
    }
    await Promise.all(
      idsDeAtendente
        .filter((id) => daEmpresa.has(id))
        .map(async (id) => {
          const { data: u } = await admin.auth.admin.getUserById(id);
          atendentes.set(id, (u?.user?.user_metadata?.full_name as string | undefined) ?? null);
        }),
    );
  }

  const linhas = linhasDoFaturamento({
    de,
    ate,
    blocos,
    rotulos: {
      cabecalho: [
        t("De"),
        t("Até"),
        t("Seção"),
        t("Moeda"),
        t("Item"),
        t("Quantidade"),
        t("Valor"),
      ],
      secoes: {
        resumo: t("Resumo"),
        forma: t("Por forma de pagamento"),
        servico: t("Serviços que mais faturaram"),
        cliente: t("Clientes que mais gastaram"),
        comissao: t("Comissão por pessoa"),
      },
      resumo: {
        entrou: t("Entrou"),
        saiu: t("Saiu"),
        saldo: t("Saldo"),
        faturado: t("Faturado"),
        comandas: t("Comandas finalizadas"),
        estornadas: t("Comandas estornadas"),
        ticket: t("Ticket médio"),
      },
      semResponsavel: t("Sem responsável"),
    },
    nomeDoContato: (id) => rotuloDoContato(contatos.get(id), t),
    nomeDoAtendente: (id) =>
      id
        ? rotuloDoMembro({ user_id: id, full_name: atendentes.get(id) ?? null }, t)
        : t("Sem responsável"),
  });
  const csv = montarCsv(linhas);

  // Só período e contagem: nome de cliente ou de atendente nunca vai para o audit.
  await audit({
    action: "reports.financeiro_exported",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "report",
    requestId,
    metadata: {
      de,
      ate,
      moedas: blocos.length,
      linhas: linhas.length - 1,
    },
  });

  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="faturamento-${de}-${ate}.csv"`,
      "Cache-Control": "no-store",
      "X-Request-Id": requestId,
    },
  });
}
