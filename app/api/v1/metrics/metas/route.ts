/**
 * GET /api/v1/metrics/metas — a meta do mês e o progresso contra ela
 * (issue #3025, fatia 1).
 *
 * ─── A pergunta que a tela não sabia responder ──────────────────────────────
 * O Desempenho mostrava só o realizado. "Estamos em quantos por cento da meta?"
 * não tinha resposta porque não havia DENOMINADOR: o alvo vivia na cabeça de
 * quem cobra o time. Esta rota lê o alvo cadastrado (`crm_metas`, migration
 * 0756) e conta o realizado na MESMA janela — nunca em janelas diferentes, que
 * fechariam a conta errado na virada do mês.
 *
 * ─── O realizado é "negócio GANHO fechado dentro da janela" ─────────────────
 * `status = 'won'` e `closed_at` em `[from, to)` — o par que a tela chama de
 * venda. Não é `created_at` (o negócio pode ter nascido em julho e fechado em
 * setembro; a venda é de setembro) e não é `value_cents` (somar VALOR é a fatia
 * 2, declarada fora). A leitura é com o client de sessão, então a RLS escopa a
 * organização por si.
 *
 * ─── A venda REGISTRADA também é venda (migrations 1305 e 1306) ─────────────
 * As duas leituras são de `crm_ganhos`, não de `crm_leads`: o negócio GANHO sem
 * venda registrada, como acima, mais cada venda registrada, no dia dela, em
 * qualquer etapa. Negócio com venda registrada nunca entra também pelo
 * fechamento. Empresa que não registra venda recebe os números de antes.
 *
 * ─── Contagem por `count` exato, não por linhas ─────────────────────────────
 * `.select("id", { count: "exact", head: true })`: o PostgREST conta no banco e
 * devolve só o número. Trazer as linhas para contar daria 1000 no teto do
 * `max_rows` (`supabase/config.toml`) e um mês com 1.200 vendas apareceria como
 * 1.000 — o truncamento silencioso que a rota de funil documenta em `lerPaginado`.
 *
 * ─── Sem meta NÃO é zero ────────────────────────────────────────────────────
 * Sem linha em `crm_metas`, a resposta sai com `metas: []`, `motivo:
 * "sem_meta"` e uma `explicacao`. Zero significaria "realizou nada", que é uma
 * afirmação FALSA — a empresa pode ter vendido 30 e simplesmente não ter alvo.
 * A explicação sai no idioma de quem pediu (o `t` de sempre), porque quem a
 * escreveu foi o servidor.
 *
 * ─── As duas parcelas do período (fatia 2, item 1, da #3602) ────────────────
 * A meta continua contando VENDAS GANHAS, e valor não entra no percentual. Ao
 * lado dela a rota passa a devolver `valores_do_periodo`: "vendido único"
 * (`value_cents`) e "recorrência nova mensal" (`recurring_value_cents` dos
 * ganhos com `recurring_period = 'monthly'`), SEPARADOS, mais a contagem de
 * negócios com recorrência. Nada é somado entre as duas parcelas — a régua é
 * `lib/metrics/valores-do-periodo.ts`, a mesma que o funil usa. Aditivo e
 * retrocompatível: quem não preenche recorrência recebe zero nos dois números e
 * o resto da resposta é o de antes. Sai mesmo sem meta cadastrada: "não há
 * alvo" não é motivo para esconder quanto entrou no mês.
 *
 * ─── Meta por VENDEDOR (migration 1052, do repositório oficial) ────────────
 * `vendedor_id` preenchido é a meta de um vendedor, que SOMA à da empresa. O
 * realizado dele é a MESMA régua (ganho com `closed_at` na janela), recortada
 * por `owner_user_id`; a receita dele é a parcela "vendido único" dos ganhos
 * dele, pela mesma `separarValoresDoPeriodo`. Quem vê: o próprio vendedor e
 * manager+ (a policy da tabela cobra o mesmo). Meta de quem saiu da equipe
 * (revogado) ou virou leitor PARA DE CONTAR: não é lida aqui — a linha fica, e
 * volta se o acesso voltar.
 *
 * A org vem do cookie validado (`requireRole`), NUNCA do query. Read-only ⇒ sem
 * audit.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { projetarFimDaJanela } from "@/lib/metas/projecao";
import {
  progressoDaReceita,
  type ProgressoDaReceita,
  type ProgressoDaReceitaDoVendedor,
} from "@/lib/metas/receita";
import { nomesDasPessoas } from "@/lib/metrics/nomes";
import { type NegocioComValor, separarValoresDoPeriodo } from "@/lib/metrics/valores-do-periodo";
import { semMetaNoMes } from "@/lib/metrics/meta-do-mes";
import { lerPaginado } from "@/lib/supabase/pagina";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** O único indicador desta fatia: quantidade de vendas ganhas. */
const INDICADOR_DA_FATIA = "vendas_ganhas";

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

interface MetaCrua {
  id: string;
  periodo: string;
  indicador: string;
  pipeline_id: string | null;
  vendedor_id?: string | null;
  alvo: number | string;
}

type NegocioDaLeitura = NegocioComValor & { owner_user_id?: string | null };

interface LinhaCrua {
  id: string;
  name: string;
}

/**
 * O 1º dia do mês da janela pedida, como `YYYY-MM-01`.
 *
 * Sai do TEXTO da ISO, não do instante convertido para UTC: a string carrega o
 * fuso de quem pediu (`2026-09-01T00:00:00-03:00`), e é o mês DELE que a meta
 * precisa casar. Converter para UTC faria quem está em UTC+13 pedir setembro e
 * receber a meta de agosto.
 */
function primeiroDiaDoMes(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

/** Empresa (0), funil (1), vendedor (2): a ordem em que o painel lista. */
function ordemDoEscopo(meta: MetaCrua): number {
  return meta.vendedor_id ? 2 : meta.pipeline_id ? 1 : 0;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  // Piso agent: o atendente vê a meta da empresa — é o número que a tela dele
  // mostra. A escrita é que exige manager (policy da tabela + Server Action).
  const authz = await requireRole("agent", { requestId, resource: "metrics" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org: activeOrg } = authz;
  // A mesma régua de `crm_metas_select` (fn_orgs_com_visao_total): viewer, manager e
  // admin veem a meta de todo vendedor; o atendente, só a própria.
  const veTodas = (["viewer", "manager", "admin"] as string[]).includes(activeOrg.role);
  const euMesmo = authz.user.id;

  const url = new URL(req.url);
  const parsed = querySchema.safeParse({
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
  });
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
      requestId,
    });
  }

  const to = parsed.data.to ? new Date(parsed.data.to) : new Date();
  const from = parsed.data.from
    ? new Date(parsed.data.from)
    : new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 1));
  if (from.getTime() >= to.getTime()) {
    return fail("validation_failed", t("Janela inválida: 'from' deve ser anterior a 'to'."), 422, {
      requestId,
    });
  }
  const de = from.toISOString();
  const ate = to.toISOString();
  // O mês vem do TEXTO da janela quando ela foi pedida (a string carrega o fuso
  // de quem pediu); sem `from`, cai no mês corrente do servidor.
  const periodo = parsed.data.from
    ? primeiroDiaDoMes(parsed.data.from)
    : `${de.slice(0, 7)}-01`;

  const supabase = await createClient();
  const orgId = activeOrg.orgId;

  // As metas do MÊS (o da janela) na organização ativa. `pipeline_id is null` é
  // a meta da empresa e vem primeiro; metas por funil (fatia seguinte) também
  // são lidas se existirem — mostrar o que está gravado é mais honesto do que
  // esconder por causa do recorte da fatia.
  const { data: metasCruas, error: erroMetas } = await supabase
    .from("crm_metas")
    .select("id, periodo, indicador, pipeline_id, vendedor_id, alvo")
    .eq("organization_id", orgId)
    .eq("periodo", periodo)
    .eq("indicador", INDICADOR_DA_FATIA);
  if (erroMetas) {
    return fail("internal_error", `crm_metas: ${erroMetas.message}`, 500, { requestId });
  }

  // As metas de RECEITA do mês (empresa e vendedores), lidas aqui para que a
  // checagem de equipe valha para as duas. Falha não derruba a meta de vendas:
  // vira `null` + aviso, como antes.
  type MetaReceitaCrua = {
    id: string;
    pipeline_id: string | null;
    vendedor_id?: string | null;
    alvo_cents: number | string | null;
    currency: string | null;
  };
  let metasReceitaCruas: MetaReceitaCrua[] | null = null;
  {
    const { data, error } = await supabase
      .from("crm_metas")
      .select("id, pipeline_id, vendedor_id, alvo_cents, currency")
      .eq("organization_id", orgId)
      .eq("periodo", periodo)
      .eq("indicador", "receita_ganha");
    if (error) {
      logger.warn("metas.meta_receita_indisponivel", { err: error.message });
    } else {
      metasReceitaCruas = (data ?? []) as MetaReceitaCrua[];
    }
  }

  // Quem pode aparecer como dono de meta: o próprio (abaixo de manager) ou todos.
  const visivel = (vendedorId: string | null | undefined) =>
    !vendedorId || veTodas || vendedorId === euMesmo;
  const donos = Array.from(
    new Set(
      [...((metasCruas ?? []) as MetaCrua[]), ...(metasReceitaCruas ?? [])]
        .map((m) => m.vendedor_id ?? null)
        .filter((v): v is string => Boolean(v) && visivel(v)),
    ),
  );
  // Meta de quem saiu da equipe (revogado) ou virou leitor para de contar: só
  // conta o dono que ainda é membro ativo agent+ (a mesma régua da action).
  let naEquipe = new Set<string>();
  let nomesDosDonos = new Map<string, string | null>();
  if (donos.length > 0) {
    const { data: membros, error } = await supabase
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", orgId)
      .in("user_id", donos)
      .is("revoked_at", null)
      .neq("role", "viewer");
    if (error) return fail("internal_error", `user_organizations: ${error.message}`, 500, { requestId });
    naEquipe = new Set(((membros ?? []) as Array<{ user_id: string }>).map((m) => m.user_id));
    nomesDosDonos = await nomesDasPessoas([...naEquipe]);
  }
  const conta = (vendedorId: string | null | undefined) =>
    !vendedorId || (visivel(vendedorId) && naEquipe.has(vendedorId));

  const metas = ((metasCruas ?? []) as MetaCrua[])
    .filter((m) => conta(m.vendedor_id))
    // Empresa primeiro, depois funil, depois vendedores.
    .sort((a, b) => ordemDoEscopo(a) - ordemDoEscopo(b));
  const agora = new Date();
  const janela = { from: de, to: ate };

  const funisComMeta = metas.map((m) => m.pipeline_id).filter((p): p is string => Boolean(p));
  let nomesDeFunil = new Map<string, string>();
  if (funisComMeta.length > 0) {
    const { data: funis, error } = await supabase
      .from("crm_pipelines")
      .select("id, name")
      .eq("organization_id", orgId);
    if (error) return fail("internal_error", `crm_pipelines: ${error.message}`, 500, { requestId });
    nomesDeFunil = new Map(((funis ?? []) as LinhaCrua[]).map((f) => [f.id, f.name]));
  }

  const saida: Array<Record<string, unknown>> = [];
  for (const meta of metas) {
    const alvo = Number(meta.alvo);
    // Linha impossível pelo schema (`crm_metas_alvo_positivo`, `alvo > 0`):
    // se chegar aqui, NÃO se inventa percentual nem se mostra 0% — a resposta
    // é uma falha de dados, não uma medida.
    if (!Number.isInteger(alvo) || alvo <= 0) {
      return fail(
        "internal_error",
        `crm_metas: alvo inválido (${String(meta.alvo)}) na meta ${meta.id}`,
        500,
        { requestId },
      );
    }

    let consulta = supabase
      .from("crm_ganhos")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("conta_venda", true)
      .gte("closed_at", de)
      .lt("closed_at", ate);
    if (meta.pipeline_id) consulta = consulta.eq("pipeline_id", meta.pipeline_id);
    if (meta.vendedor_id) consulta = consulta.eq("owner_user_id", meta.vendedor_id);

    const { count, error } = await consulta;
    if (error) return fail("internal_error", `crm_ganhos: ${error.message}`, 500, { requestId });
    const realizado = count ?? 0;

    const vendedorId = meta.vendedor_id ?? null;
    saida.push({
      id: meta.id,
      escopo: vendedorId ? "vendedor" : meta.pipeline_id ? "funil" : "empresa",
      pipeline_id: meta.pipeline_id,
      pipeline_nome: meta.pipeline_id ? (nomesDeFunil.get(meta.pipeline_id) ?? null) : null,
      vendedor_id: vendedorId,
      vendedor_nome: vendedorId ? (nomesDosDonos.get(vendedorId) ?? null) : null,
      // Ritmo medido até agora projetado ao fim da janela; `null` fora dela.
      projecao: projetarFimDaJanela({ realizado, janela, agora }),
      alvo,
      realizado,
      percentual: Math.round((realizado / alvo) * 100),
      // "Quanto falta" nunca é negativo: passar da meta não vira dívida.
      falta: Math.max(0, alvo - realizado),
      atingida: realizado >= alvo,
    });
  }

  // ─── Os ganhos da janela, em LINHAS, para as duas parcelas (#3602) ────────
  //
  // Depois do laço de propósito: a PRIMEIRA leitura de `crm_ganhos` desta rota
  // continua sendo a contagem `head: true` do realizado, que não traz linha
  // nenhuma e por isso não serve para somar valor. Esta leitura é própria, e é
  // PAGINADA: sem `.range()` o PostgREST corta a resposta em `max_rows` (1000)
  // sem erro nenhum, e um mês com 1.200 vendas apareceria como se fossem 1.000.
  // `truncado` viaja na resposta para ninguém ler um piso como se fosse o total.
  const leituraDeValores = await lerPaginado<NegocioDaLeitura>((inicio, fim, contar) =>
    supabase
      .from("crm_ganhos")
      .select(
        "status, closed_at, owner_user_id, currency, value_cents, recurring_value_cents, recurring_period, conta_venda",
        contar ? { count: "exact" } : undefined,
      )
      .eq("organization_id", orgId)
      .eq("status", "won")
      .gte("closed_at", de)
      .lt("closed_at", ate)
      .order("closed_at", { ascending: false })
      .order("id", { ascending: false })
      .range(inicio, fim),
  );
  if (leituraDeValores.erro) {
    return fail("internal_error", `crm_ganhos: valores do período: ${leituraDeValores.erro}`, 500, {
      requestId,
    });
  }
  const valoresDoPeriodo = separarValoresDoPeriodo({
    negocios: leituraDeValores.linhas,
    janela: { from: de, to: ate },
    moedaDaOrganizacao: activeOrg.currency ?? null,
    truncado: leituraDeValores.truncado,
  });

  // ─── A meta de RECEITA do mês (migration 1029) ───────────────────────────
  // Meta em dinheiro da EMPRESA (`receita_ganha`, pipeline nulo). O realizado é
  // a parcela "vendido único" que a conta acima já fez, na moeda da meta — a
  // mesma régua, sem uma segunda apuração. Acessório: falha vira `null` + aviso
  // e nunca derruba a meta de vendas nem a tela.
  let metaReceita: ProgressoDaReceita | null = null;
  const metasReceitaVendedores: ProgressoDaReceitaDoVendedor[] = [];
  try {
    const linhas = metasReceitaCruas ?? [];
    const daEmpresa = linhas.find((m) => m.pipeline_id === null && !m.vendedor_id);
    // A receita de cada vendedor: a MESMA régua ("vendido único" na moeda da
    // meta), sobre os ganhos da janela cujo dono é ele.
    for (const m of linhas) {
      const vendedorId = m.vendedor_id ?? null;
      if (!vendedorId || !conta(vendedorId)) continue;
      const moeda = m.currency ?? activeOrg.currency ?? null;
      const dele = separarValoresDoPeriodo({
        negocios: leituraDeValores.linhas.filter((l) => l.owner_user_id === vendedorId),
        janela,
        moedaDaOrganizacao: activeOrg.currency ?? null,
        truncado: leituraDeValores.truncado,
      });
      const realizadoCents = dele.por_moeda.find((b) => b.moeda === moeda)?.unico_centavos ?? 0;
      const progresso = progressoDaReceita({
        alvoCents: Number(m.alvo_cents),
        realizadoCents,
        moeda,
        parcial: leituraDeValores.truncado,
      });
      if (!progresso) continue;
      metasReceitaVendedores.push({
        ...progresso,
        id: m.id,
        vendedor_id: vendedorId,
        vendedor_nome: nomesDosDonos.get(vendedorId) ?? null,
        projecao_cents: projetarFimDaJanela({ realizado: progresso.realizado_cents, janela, agora }),
      });
    }
    if (daEmpresa) {
      const moeda = daEmpresa.currency ?? activeOrg.currency ?? null;
      const balde = valoresDoPeriodo.por_moeda.find((b) => b.moeda === moeda);
      metaReceita = progressoDaReceita({
        alvoCents: Number(daEmpresa.alvo_cents),
        realizadoCents: balde?.unico_centavos ?? 0,
        moeda,
        parcial: valoresDoPeriodo.truncado,
      });
    }
  } catch (e) {
    logger.warn("metas.meta_receita_indisponivel", { err: e instanceof Error ? e.message : String(e) });
  }

  const semMeta = semMetaNoMes({
    metasDeVendas: saida,
    metaReceita,
    metasReceitaVendedores,
  });

  return ok(
    {
      window: { from: de, to: ate },
      periodo,
      indicador: INDICADOR_DA_FATIA,
      metas: saida,
      // Duas parcelas SEPARADAS (nunca um total): o painel mostra as duas lado
      // a lado, e a org sem recorrência recebe zero nos dois sem nada mudar.
      valores_do_periodo: valoresDoPeriodo,
      // Meta de receita em R$ (ausente = sem meta de receita neste mês).
      meta_receita: metaReceita,
      // Metas de receita por vendedor (migration 1052); vazio = nenhuma visível.
      metas_receita_vendedores: metasReceitaVendedores,
      motivo: semMeta ? "sem_meta" : null,
      explicacao: semMeta
        ? t(
            "A empresa ainda não definiu a meta deste mês. Quem administra pode cadastrá-la em Configurações › Meta de vendas — a partir daí esta tela mostra o quanto já foi feito e o quanto falta.",
          )
        : null,
    },
    { requestId },
  );
}
