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

import { isServiceRoleConfigured } from "@/lib/audit";
import { falhaInterna, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import { linhasDoFaturamento, montarCsv, type TotaisParaCsv } from "@/lib/faturamento/csv";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

export const dynamic = "force-dynamic";

/** Quantos dias um período pode cobrir — o mesmo limite da tela. */
const JANELA_MAXIMA_DIAS = 400;

const periodoSchema = z.object({
  de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inicial inválida."),
  ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data final inválida."),
});

type Relatorio = TotaisParaCsv & { por_moeda?: Record<string, TotaisParaCsv> };

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "reports" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const url = new URL(req.url);
  const hoje = new Date().toISOString().slice(0, 10);
  const lido = periodoSchema.safeParse({
    de: url.searchParams.get("de") ?? `${hoje.slice(0, 7)}-01`,
    ate: url.searchParams.get("ate") ?? hoje,
  });
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "período inválido", 422, { requestId });
  }
  const { de, ate } = lido.data;
  if (de > ate) {
    return fail("validation_failed", "A data inicial é depois da final.", 422, { requestId });
  }
  if ((Date.parse(ate) - Date.parse(de)) / 86_400_000 > JANELA_MAXIMA_DIAS) {
    return fail("validation_failed", "O período não pode passar de 400 dias.", 422, { requestId });
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("fn_relatorio_financeiro", {
    p_org: orgId,
    p_de: de,
    p_ate: ate,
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
      : porMoeda.sort(([a], [b]) => (a === moedaDaOrg ? -1 : b === moedaDaOrg ? 1 : a.localeCompare(b)));

  const todos = blocos.map(([, b]) => b);
  const idsDeContato = [...new Set(todos.flatMap((b) => b.por_cliente.map((c) => c.contact_id)))];
  const idsDeAtendente = [
    ...new Set(todos.flatMap((b) => b.por_profissional.map((p) => p.attendant_user_id).filter((id): id is string => !!id))),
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

  const atendentes = new Map<string, string | null>();
  if (idsDeAtendente.length > 0 && isServiceRoleConfigured()) {
    // Só ids que o relatório da organização da sessão devolveu — mesma
    // consulta de nomes de `/api/v1/team/assignable`.
    const admin = createAdminClient();
    await Promise.all(
      idsDeAtendente.map(async (id) => {
        const { data: u } = await admin.auth.admin.getUserById(id);
        atendentes.set(id, (u?.user?.user_metadata?.full_name as string | undefined) ?? null);
      }),
    );
  }

  const csv = montarCsv(
    linhasDoFaturamento({
      de,
      ate,
      blocos,
      rotulos: {
        cabecalho: [t("De"), t("Até"), t("Seção"), t("Moeda"), t("Item"), t("Quantidade"), t("Valor")],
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
        id ? rotuloDoMembro({ user_id: id, full_name: atendentes.get(id) ?? null }, t) : t("Sem responsável"),
    }),
  );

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
