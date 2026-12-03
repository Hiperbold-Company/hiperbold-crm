/**
 * GET /api/v1/ai/runs — as execuções de IA, com o que deu errado.
 *
 * A tela de uso (`/app/ai/usage`) responde "quanto gastei". Esta responde "o que
 * aconteceu, e por que falhou" — que é outra pergunta e não tinha lugar nenhum.
 *
 * Filtros: ponto (`purpose`), status, provedor. O eixo principal é o ponto,
 * porque é assim que o operador pensa depois de configurar o painel: "troquei o
 * modelo do classificador de estágio, está funcionando?".
 */
import { FUSO_PADRAO } from "@/lib/mensagens-agendadas/horario";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { z } from "zod";
import type { NextRequest } from "next/server";

import { fail, ok, falhaInterna } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { PROVEDOR_DO_JEV } from "@/lib/ai/decisao/credencial";
import { CONFERENCIA_DE_CAMPO, PEDIDOS_DO_CLIENTE, rotuloDaChamadaDoJev } from "@/lib/ai/decisao/tarefas";
import {
  JEV_FALHOU_AO_LADO,
  JEV_FALHOU_E_A_IA_COBRIU,
  JEV_FALHOU_SEM_RESERVA,
  O_QUE_FAZER_DO_JEV,
} from "@/lib/ai/decisao/textos";
import { rotuloDoProvedor } from "@/lib/ai/pontos/provedores";
import { PONTO_POR_ID } from "@/lib/ai/pontos/registro";
import { EXPLICACAO_DA_ORIGEM, type OrigemDaEscolha } from "@/lib/ai/pontos/resolver";
import { createClient } from "@/lib/supabase/server";
import { inicioDoDiaNoFuso, inicioDoMesNoFuso } from "@/lib/tempo/inicio-do-periodo";
import { traduzir } from "@/lib/i18n/dicionario";
import { fraseDaExecucao, idsDeEtapaDasExecucoes } from "@/lib/ai/execucoes/frase-da-execucao";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * O que fazer a respeito, por código de erro.
 *
 * O `error_code` já é normalizado no seam pela AÇÃO que o problema exige. Aqui
 * essa ação vira frase — porque um painel que mostra `credencial_recusada` e
 * para por aí devolve ao operador o mesmo trabalho de adivinhação que ele tinha
 * antes de a tela existir.
 */
const O_QUE_FAZER: Record<string, string> = {
  credencial_recusada:
    "O provedor não aceitou a chave. Confira se ela ainda é válida em Credenciais — chaves são revogadas ou expiram.",
  modelo_inexistente:
    "O modelo escolhido não existe mais nesse provedor. Escolha outro no painel de Provedores.",
  limite_ou_saldo:
    "O provedor recusou por limite de uso ou saldo. Verifique o faturamento na conta do provedor.",
  provedor_indisponivel:
    "O provedor está fora do ar ou demorou demais. Costuma se resolver sozinho; se persistir, troque de provedor nesse ponto.",
  modelo_sem_ferramentas:
    "O modelo escolhido não sabe usar as ferramentas do CRM. Troque por um que saiba, no painel de Provedores.",
  // A única linha desta tabela em que o produto parou de propósito. Ela existe
  // porque o `throw` do gate de orçamento caía FORA do `try` que grava a falha:
  // a tela que nasceu para explicar o silêncio da IA nunca mostrava o único
  // caso em que o silêncio é intencional.
  orcamento_esgotado:
    "A IA parou porque o limite de segurança de IA desta empresa foi atingido. Fale com o suporte para ampliar o limite.",
  // Revisão da F3 (achado baixo 6): a carteira de TOKENS (decisão 7 da fase,
  // `LlmCarteiraEsgotadaError`) é um veto DIFERENTE do orçamento em dólar
  // acima, dono diferente (o plano contratado, não um teto que a própria
  // organização escolhe), e sem esta linha o operador via o código cru
  // `carteira_de_tokens_esgotada` na tela sem nenhuma orientação do que fazer.
  carteira_de_tokens_esgotada:
    "Os tokens de IA do plano acabaram neste ciclo. As conversas foram para a fila de atendimento humano. Para a IA voltar a responder ainda neste mês, contrate mais tokens em Configurações › Meu plano e consumo de IA.",
  // Fase F4, decisão 6 (Tarefa 6): a assinatura está suspensa (pagamento em
  // atraso além da carência) — veto de negócio diferente do orçamento em dólar
  // e da carteira de tokens acima, mesmo racional da linha de cima.
  assinatura_suspensa:
    "A assinatura desta organização está suspensa por falta de pagamento. A IA e as automações estão paradas e as conversas foram para a fila de atendimento humano. Regularize o pagamento em Configurações › Meu plano e consumo de IA para a IA voltar a responder.",
  // A outra recusa deliberada: o ponto aponta para um endereço escolhido pela
  // empresa, e a chave que ia junto era a da instalação (decisão 22-a).
  endereco_exige_chave_da_empresa:
    "A chamada foi recusada porque este ponto usa um endereço próprio e a empresa não tem chave cadastrada para ele — a chave da instalação não vai para endereço escolhido pela empresa. Cadastre a chave da empresa em Agente de IA › Provedores, ou tire o endereço próprio do ponto.",
  erro_desconhecido:
    "Não conseguimos classificar esta falha. A mensagem original do provedor está abaixo.",
  // As falhas do Jev (`jev_*`), escritas junto do cliente dele.
  ...O_QUE_FAZER_DO_JEV,
};

interface LinhaDeExecucao {
  id: string;
  purpose: string;
  provider: string;
  model: string;
  status: string;
  error_code: string | null;
  error_message: string | null;
  http_status: number | null;
  origem_da_escolha: string | null;
  agent_id: string | null;
  contact_id: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_cents: number | null;
  latency_ms: number | null;
  created_at: string;
}

/** Os pontos que são o turno de um agente: a única chamada que tem uma execução (`ai_agent_runs`) por trás. */
const PONTOS_DE_TURNO_DE_AGENTE = new Set(["agent_turn", "followup_turn"]);
/** Folga entre o início da execução e a gravação da chamada, e entre o fim e ela. */
const FOLGA_ANTES_MS = 5_000;
const FOLGA_DEPOIS_MS = 60_000;
const DURACAO_MAXIMA_SEM_FIM_MS = 10 * 60_000;

interface ExecucaoDoAgente {
  agent_id: string;
  contact_id: string | null;
  started_at: string;
  completed_at: string | null;
  tool_calls: unknown;
}

/**
 * A frase do que cada execução fez, por id de `llm_calls`.
 *
 * `llm_calls` não guarda o id da execução (`ai_agent_runs`): a ligação é o agente + o instante
 * (a chamada é gravada dentro da janela da execução) + o contato, quando os dois lados o têm.
 * Só os pontos de turno de agente são ligados; classificador, Jev etc. ficam sem frase e a tela
 * mostra o que mostra hoje. Custo: UMA consulta às execuções e, só se houve mudança de etapa,
 * UMA ao nome das etapas — ambas filtradas pela organização, para a página inteira.
 * Qualquer falha devolve mapa vazio: frase é acessório e nunca derruba a lista.
 */
async function frasesDasExecucoes(
  db: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  linhas: LinhaDeExecucao[],
  t: (texto: string) => string,
  fuso: string,
  tagDeData: string,
): Promise<Map<string, string>> {
  const frases = new Map<string, string>();
  try {
    const candidatas = linhas.filter((l) => l.agent_id && PONTOS_DE_TURNO_DE_AGENTE.has(l.purpose));
    if (candidatas.length === 0) return frases;

    const instantes = candidatas.map((l) => Date.parse(l.created_at)).filter((n) => !Number.isNaN(n));
    if (instantes.length === 0) return frases;
    const desde = new Date(Math.min(...instantes) - DURACAO_MAXIMA_SEM_FIM_MS - FOLGA_ANTES_MS).toISOString();
    const ate = new Date(Math.max(...instantes) + FOLGA_ANTES_MS).toISOString();

    const { data, error } = await db
      .from("ai_agent_runs")
      .select("agent_id, contact_id, started_at, completed_at, tool_calls")
      .eq("organization_id", orgId)
      .in("agent_id", [...new Set(candidatas.map((l) => l.agent_id as string))])
      .gte("started_at", desde)
      .lte("started_at", ate)
      .order("started_at", { ascending: false })
      .limit(1000);
    if (error) throw new Error(error.message);
    const execucoes = (data ?? []) as ExecucaoDoAgente[];

    const execucaoDaChamada = new Map<string, ExecucaoDoAgente>();
    for (const l of candidatas) {
      const quando = Date.parse(l.created_at);
      // A mais recente que já tinha começado (`execucoes` vem da mais nova para a mais velha) e
      // cuja janela ainda cobre a chamada.
      const achada = execucoes.find((e) => {
        if (e.agent_id !== l.agent_id) return false;
        if (l.contact_id && e.contact_id && l.contact_id !== e.contact_id) return false;
        const inicio = Date.parse(e.started_at);
        const fim = e.completed_at ? Date.parse(e.completed_at) : inicio + DURACAO_MAXIMA_SEM_FIM_MS;
        return quando >= inicio - FOLGA_ANTES_MS && quando <= fim + FOLGA_DEPOIS_MS;
      });
      if (achada) execucaoDaChamada.set(l.id, achada);
    }
    if (execucaoDaChamada.size === 0) return frases;

    const idsDeEtapa = [
      ...new Set([...execucaoDaChamada.values()].flatMap((e) => idsDeEtapaDasExecucoes(e.tool_calls))),
    ];
    const etapas = new Map<string, string>();
    if (idsDeEtapa.length > 0) {
      const { data: etapasLidas, error: erroDasEtapas } = await db
        .from("crm_stages")
        .select("id, name")
        .eq("organization_id", orgId)
        .in("id", idsDeEtapa);
      if (erroDasEtapas) logger.warn("runs.frase: nome das etapas indisponível", { err: erroDasEtapas.message });
      for (const e of (etapasLidas ?? []) as Array<{ id: string; name: string }>) etapas.set(e.id, e.name);
    }

    for (const [idDaChamada, e] of execucaoDaChamada) {
      frases.set(idDaChamada, fraseDaExecucao(e.tool_calls, { t, etapas, fuso, tagDeData }));
    }
  } catch (err) {
    logger.warn("runs.frase: frases indisponíveis", { err: err instanceof Error ? err.message : String(err) });
    return new Map();
  }
  return frases;
}

const filtrosDaQuery = z.object({
  purpose: z.string().min(1).max(64).optional(),
  status: z.enum(["ok", "erro"]).optional(),
  // O cabeçalho desta rota prometia o filtro por provedor desde o primeiro dia,
  // e ele não existia: `?provider=` era descartado e a lista vinha inteira.
  provider: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export async function GET(req: NextRequest): Promise<Response> {
  const authz = await requireRole("manager", { resource: "ai_runs" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org } = authz;

  // Zod na query string, como a rota irmã de uso já faz. `Math.min(Number(…))`
  // não valida nada: `?limit=abc` virava `NaN` e `?limit=-5` passava direto,
  // o PostgREST recusava, e o erro dele voltava como **500** com a mensagem
  // crua no corpo — resposta de servidor para um erro do cliente.
  const filtros = filtrosDaQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!filtros.success) {
    return fail("invalid_query", t("filtros inválidos"), 422, { details: filtros.error.issues });
  }
  const { purpose, status, provider, limit: limite } = filtros.data;

  const db = await createClient();
  let q = db
    .from("llm_calls")
    .select(
      "id, purpose, provider, model, status, error_code, error_message, http_status, origem_da_escolha, agent_id, contact_id, input_tokens, output_tokens, cost_cents, latency_ms, created_at",
    )
    .eq("organization_id", org.orgId)
    .order("created_at", { ascending: false })
    .limit(limite);

  if (purpose) q = q.eq("purpose", purpose);
  if (status) q = q.eq("status", status);
  // "Só o Jev" inclui as linhas da reserva que o cobriu: são as que o cartão
  // conta em "Vezes que a IA de sempre cobriu o Jev", e o link do cartão traz
  // para cá. Filtrar só pelo provedor escondia justamente elas.
  if (provider === PROVEDOR_DO_JEV) {
    q = q.or(`provider.eq.${PROVEDOR_DO_JEV},origem_da_escolha.eq.reserva_do_jev`);
  } else if (provider) {
    q = q.eq("provider", provider);
  }

  const { data, error } = await q;
  if (error) return falhaInterna("query_failed", error);

  // Nome do agente de cada execução. `llm_calls.agent_id` é nulo nas execuções que não são de um
  // agente (classificadores, Jev) e nas anteriores à gravação da coluna: ali a tela mostra "—".
  // A organização filtra também a tabela juntada.
  const linhasLidas = (data ?? []) as LinhaDeExecucao[];
  const idsDosAgentes = [...new Set(linhasLidas.map((l) => l.agent_id).filter((id): id is string => !!id))];
  const nomeDoAgente = new Map<string, string>();
  if (idsDosAgentes.length > 0) {
    const { data: agentes } = await db
      .from("ai_agents")
      .select("id, name")
      .eq("organization_id", org.orgId)
      .in("id", idsDosAgentes);
    for (const a of (agentes ?? []) as Array<{ id: string; name: string }>) nomeDoAgente.set(a.id, a.name);
  }

  // Os KPIs "no mês" e "hoje" contam a ORGANIZAÇÃO inteira no banco (count exato, sem puxar linhas),
  // no fuso dela, e não seguem os filtros de provedor/situação da lista: o resumo da lista tem teto de
  // `limit` linhas e não serve de total. Falha de contagem devolve `null` (a tela omite o KPI).
  const agora = new Date();
  const contar = async (desde: Date): Promise<number | null> => {
    const { count, error: erroDaContagem } = await db
      .from("llm_calls")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org.orgId)
      .gte("created_at", desde.toISOString());
    return erroDaContagem ? null : (count ?? 0);
  };
  const [noMes, hoje] = await Promise.all([
    contar(inicioDoMesNoFuso(agora, org.timezone)),
    contar(inicioDoDiaNoFuso(agora, org.timezone)),
  ]);

  const fraseDe = await frasesDasExecucoes(db, org.orgId, linhasLidas, t, org.timezone ?? FUSO_PADRAO, tagDeIdioma(normalizarIdioma(authz.user.idioma)));

  const execucoes = linhasLidas.map((l) => {
    const ponto = PONTO_POR_ID.get(l.purpose);
    // As chamadas do Jev sem ponto (os pedidos, a conferência de campo) têm o porquê delas.
    const chamadaSemPonto = [PEDIDOS_DO_CLIENTE, CONFERENCIA_DE_CAMPO].find((c) => c.purpose === l.purpose);
    return {
      ...l,
      // O que a execução fez, em frase; `null` quando não há execução de agente por trás (a tela
      // mostra então o ponto, como antes).
      frase: fraseDe.get(l.id) ?? null,
      agente_nome: l.agent_id ? (nomeDoAgente.get(l.agent_id) ?? null) : null,
      // O nome de gente do ponto. Sem isto a tela mostraria `flywheel_judge`, e
      // o operador não tem por que saber o que é isso. A chamada do Jev que não
      // é de ponto nenhum (os pedidos do cliente) tem o nome dela.
      pontoRotulo: ponto?.rotulo ?? rotuloDaChamadaDoJev(l.purpose) ?? l.purpose,
      // "typesafe" na coluna, "Jev (TypeSafe AI)" na tela.
      provedorRotulo: rotuloDoProvedor(l.provider) ?? l.provider,
      // A consequência daquele ponto falhar, que é o que liga uma linha de log
      // a algo que a pessoa já viu acontecer no negócio dela. Só em `erro`, e
      // só quando alguém ficou sem decisão. Não ficou em dois casos:
      //  - `jev_cobriu`: a IA de sempre caiu em observação, mas a nota do Jev
      //    já estava na mão e decidiu;
      //  - `jev_observacao`: o Jev falhou numa tarefa do turno (a manipulação,
      //    o roteador, a resposta ao follow-up) — o turno seguiu como sem ele;
      //  - `reserva_do_jev` numa linha de erro: o roteador decidindo, e a IA de
      //    sempre escolheu o agente no lugar do Jev;
      //  - `economico_coberto_pela_reserva`: o modelo econômico foi recusado e a
      //    mesma chamada se repetiu no modelo de antes.
      // A falha do Jev com origem `jev` é a do clima sem reserva: aí é real.
      consequencia:
        l.status === "erro" &&
        l.origem_da_escolha !== "jev_cobriu" &&
        l.origem_da_escolha !== "jev_observacao" &&
        l.origem_da_escolha !== "reserva_do_jev" &&
        l.origem_da_escolha !== "economico_coberto_pela_reserva"
          ? (ponto?.sintomaDeFalha ?? null)
          : null,
      oQueFazer: l.status === "erro" ? (O_QUE_FAZER[l.error_code ?? ""] ?? null) : null,
      // Nas linhas de falha do Jev, a frase da origem ("O Jev decidiu.", "O Jev
      // observou…") seria falsa — ele não respondeu. As chamadas sem ponto têm as
      // delas: nos pedidos ele não decide nem compara, e sem ele vale a regra; na
      // conferência de campo, sem ele o campo é gravado como antes.
      porQueEsteModelo:
        chamadaSemPonto !== undefined
          ? l.status === "erro"
            ? chamadaSemPonto.porQueNaFalha
            : chamadaSemPonto.porQue
          : l.status === "erro" && l.origem_da_escolha === "jev"
          ? JEV_FALHOU_SEM_RESERVA
          : l.status === "erro" && l.origem_da_escolha === "jev_observacao"
            ? JEV_FALHOU_AO_LADO
            : l.status === "erro" && l.origem_da_escolha === "reserva_do_jev"
              ? JEV_FALHOU_E_A_IA_COBRIU
            : l.origem_da_escolha
              ? (EXPLICACAO_DA_ORIGEM[l.origem_da_escolha as OrigemDaEscolha] ?? null)
              : null,
    };
  });

  // O resumo existe para a tela abrir respondendo "está tudo bem?" antes de
  // obrigar a ler cem linhas.
  const erros = execucoes.filter((e) => e.status === "erro");
  const porCodigo = new Map<string, number>();
  for (const e of erros) porCodigo.set(e.error_code ?? "?", (porCodigo.get(e.error_code ?? "?") ?? 0) + 1);

  return ok({
    execucoes,
    resumo: {
      total: execucoes.length,
      erros: erros.length,
      no_mes: noMes,
      hoje,
      porCodigo: [...porCodigo.entries()].map(([codigo, quantas]) => ({
        codigo,
        quantas,
        oQueFazer: O_QUE_FAZER[codigo] ?? null,
      })),
    },
  });
}
