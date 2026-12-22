"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ecoEscondiaMudanca, ehEcoLocal, type EventoIgnorado } from "@/lib/kanban/local-echo";
import { semExclusoesPendentes } from "@/lib/kanban/exclusao-pendente";
import { useRealtimeChannel } from "@/hooks/realtime/useRealtimeChannel";
import { useRefetchDeSeguranca } from "@/hooks/realtime/useRefetchDeSeguranca";
import { apiClient } from "@/lib/api/client";
import { PARAMETRO_INCLUIR_FECHADOS } from "@/lib/kanban/ganhos-e-perdidos";
import type { BoardData } from "@/lib/kanban/types";

/**
 * Fetch board via API route (NOT direct supabase-js).
 *
 * Why: the auth cookie `sb-deskcomm-auth` is httpOnly so the browser Supabase
 * client cannot read it — auth.uid() ends up null, RLS hides the pipeline,
 * and PostgREST returns PGRST116. Routing through /api/v1/pipelines/[id]/board
 * uses the server-side cookie reader, identical to every other authed query.
 */
async function fetchBoard(
  pipelineId: string,
  leadPedido: string | null,
  incluirFechados: boolean,
): Promise<BoardData> {
  // `?lead=` faz o recorte de encerrados antigos (#2995) manter o negócio que o
  // link pediu, para o dossiê dele abrir mesmo com a opção ligada.
  const params = new URLSearchParams();
  if (leadPedido) params.set("lead", leadPedido);
  // Sem o parâmetro a rota deixa de fora as colunas de Ganho e Perdido
  // (`lib/kanban/ganhos-e-perdidos.ts`).
  if (incluirFechados) params.set(PARAMETRO_INCLUIR_FECHADOS, "1");
  const qs = params.size > 0 ? `?${params.toString()}` : "";
  const res = await apiClient.get<{ data: BoardData }>(
    `/api/v1/pipelines/${pipelineId}/board${qs}`,
  );
  // apiClient unwraps { data, meta } envelope already in some helpers;
  // ours returns the parsed JSON literally. Handle both shapes safely.
  if (res && typeof res === "object" && "data" in res) {
    return (res as { data: BoardData }).data;
  }
  return res as unknown as BoardData;
}

/**
 * Quanto tempo o card fica marcado como "acabou de chegar".
 *
 * NÃO é para bater com `--duration-slow` (320ms) do CSS, e a diferença é
 * DELIBERADA: com movimento normal a animação dura os 320ms e o resto da
 * janela é invisível; com `prefers-reduced-motion` o fundo estático fica os
 * 1200ms inteiros, que é o que torna a alternativa perceptível — 320ms de
 * fundo estático ninguém vê. Alinhar os dois números "para consertar a
 * divergência" apaga a pista de acessibilidade.
 */
const PULSE_MS = 1_200;

/** O id do lead dentro do payload do postgres_changes (new, ou old no delete). */
function idDoEvento(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as { new?: { id?: unknown }; old?: { id?: unknown } };
  const id = p.new?.id ?? p.old?.id;
  return typeof id === "string" ? id : null;
}

/**
 * No máximo uma releitura do quadro por este intervalo, por mais eventos de
 * outras pessoas que cheguem: cada uma baixa o funil inteiro, e uma ação em lote
 * num funil grande dispara centenas de eventos seguidos.
 */
const JANELA_DE_RELEITURA_MS = 1_000;

/** De quanto em quanto tempo olhar se a ação dona do eco já assentou. */
const CONFERENCIA_DO_ECO_MS = 300;

/** O pedaço do evento que basta para conferir, depois, se ele era mesmo eco. */
function resumoDoEvento(payload: unknown): EventoIgnorado {
  const p = payload as { eventType?: unknown; new?: { updated_at?: unknown; stage_id?: unknown } };
  const texto = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    updatedAt: texto(p.new?.updated_at),
    stageId: texto(p.new?.stage_id),
    apagado: p.eventType === "DELETE",
  };
}

/**
 * A CHAVE DE CACHE DO QUADRO — uma só, e exportada.
 *
 * `useMotivosDePerdaDoFunil` lê o quadro pela cache em vez de buscar de novo. Com
 * a chave escrita como literal nos dois lados, mudar a daqui faria aquele hook
 * devolver `[]` em silêncio — a janela de perder voltaria ao padrão do produto,
 * que é exatamente o defeito da #918, e os testes continuariam verdes porque
 * cada um escreve a sua própria literal.
 */
export function chaveDoQuadro(pipelineId: string | null) {
  return ["board", pipelineId] as const;
}

/**
 * A LEITURA DO QUADRO ACONTECE SÓ QUANDO ALGUÉM OLHA O QUADRO (#3172, item 4 do
 * CR). `enabled: false` não é cache morno nem consulta adiada: é a leitura do
 * funil INTEIRO que não sai — nem a query, nem o canal de realtime, nem a rede
 * de segurança que a acompanha.
 *
 * É o que deixa a aba Lista abrir num funil com milhares de negócios: `select
 * *` em `crm_leads` com a visibilidade por linha avaliada em cada card é
 * justamente a leitura que estoura o `statement_timeout` do papel
 * `authenticated`, e a lista existe para não pagá-la.
 *
 * O padrão é `true` porque há dois consumidores além da página do funil
 * (`KanbanBoard`, com este hook para o quadro embutido), e nenhum deles quer
 * "não ler" por omissão.
 */
export function useBoard(
  pipelineId: string | null,
  leadPedido: string | null = null,
  opcoes?: { enabled?: boolean; incluirFechados?: boolean },
) {
  const qc = useQueryClient();
  // Estável entre renders: `useRefetchDeSeguranca` a põe nas dependências do
  // intervalo, e uma chave nova por render o reiniciaria sem nunca conferir (#1527).
  const queryKey = useMemo(() => chaveDoQuadro(pipelineId), [pipelineId]);
  const ativo = !!pipelineId && (opcoes?.enabled ?? true);
  /**
   * As colunas de Ganho e Perdido (padrão: fora). A escolha NÃO entra na chave:
   * `useMoveCard`, `KanbanBoard` e `useMotivosDePerdaDoFunil` leem e escrevem a
   * chave exata (`chaveDoQuadro`). Ela vai num ref que a `queryFn` lê na hora, e
   * trocar a escolha pede uma leitura nova da mesma chave (efeito abaixo).
   */
  const incluirFechados = opcoes?.incluirFechados ?? false;
  const incluirFechadosRef = useRef(incluirFechados);
  /** A escolha com que a última leitura SAIU (`null`: nenhuma, ou foi cancelada). */
  const lidoCom = useRef<boolean | null>(null);
  const escolhaAnterior = useRef(incluirFechados);
  // ANTES do `useQuery`: a leitura que ele dispara ao ser ligado, no mesmo render
  // em que a escolha chega do navegador, já sai com a escolha certa.
  useEffect(() => {
    incluirFechadosRef.current = incluirFechados;
  }, [incluirFechados]);

  /**
   * Cards que acabaram de mudar POR EVENTO REMOTO — o pulso da Wave 3.
   *
   * Só entra aqui o que veio de fora: a própria ação já tem feedback (o card se
   * move sob o cursor) e pulsar nela seria ruído com cara de novidade. Cada id
   * sai sozinho depois de PULSE_MS: o pulso acontece UMA vez e cessa, em vez de
   * virar destaque persistente.
   */
  const [pulses, setPulses] = useState<Map<string, number>>(new Map());
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const query = useQuery({
    queryKey,
    // Card com exclusão em voo não volta por uma leitura que chegou antes do
    // DELETE terminar (ver `lib/kanban/exclusao-pendente.ts`).
    queryFn: () => {
      lidoCom.current = incluirFechadosRef.current;
      return fetchBoard(pipelineId as string, leadPedido, incluirFechadosRef.current).then(
        semExclusoesPendentes,
      );
    },
    enabled: ativo,
    // Com o staleTime global de 30 s (lib/query/client.ts), um quadro fresco no
    // cache seria entregue sem buscar, e o `?lead=` não chegaria à rota. A chave
    // NÃO leva o lead: useMoveCard, KanbanBoard e useMotivosDePerdaDoFunil
    // leem e escrevem a chave exata.
    refetchOnMount: leadPedido ? "always" : true,
  });

  // Trocar a escolha relê o quadro. O primeiro valor não relê nada, e a leitura no
  // ar que já saiu com a escolha nova também não é refeita.
  useEffect(() => {
    if (escolhaAnterior.current === incluirFechados) return;
    escolhaAnterior.current = incluirFechados;
    if (!ativo) return;
    if (lidoCom.current === incluirFechados && qc.isFetching({ queryKey, exact: true }) > 0) return;
    lidoCom.current = null;
    // Cancela ANTES de pedir: sem dado em cache (a primeira leitura ainda no ar),
    // `invalidateQueries` se junta à leitura em andamento, feita com a escolha
    // antiga, e o quadro ficaria sem as colunas pedidas.
    void qc
      .cancelQueries({ queryKey, exact: true })
      .then(() => qc.invalidateQueries({ queryKey, exact: true }));
  }, [incluirFechados, ativo, qc, queryKey]);

  // A primeira releitura sai na hora; o que chegar dentro da janela vira UMA no
  // fim dela, que sempre acontece. Se ainda houver leitura no ar, a do fim espera:
  // pedir outra cancelaria a primeira, e um quadro lento com eventos seguidos
  // nunca terminaria de ler.
  const janela = useRef<ReturnType<typeof setInterval> | null>(null);
  const releituraPendente = useRef(false);
  const relerQuadro = useCallback(() => {
    if (janela.current) {
      releituraPendente.current = true;
      return;
    }
    // Primeira leitura ainda no ar: o pedido se junta a ela, que pode ter lido o
    // banco antes da mudança. Fica outra para o fim da janela.
    releituraPendente.current =
      qc.isFetching({ queryKey, exact: true }) > 0 && qc.getQueryData(queryKey) === undefined;
    void qc.invalidateQueries({ queryKey });
    janela.current = setInterval(() => {
      if (releituraPendente.current) {
        if (qc.isFetching({ queryKey, exact: true }) > 0) return;
        releituraPendente.current = false;
        void qc.invalidateQueries({ queryKey });
        return;
      }
      if (janela.current) clearInterval(janela.current);
      janela.current = null;
    }, JANELA_DE_RELEITURA_MS);
  }, [qc, queryKey]);

  // Trocar de funil ou sair da tela fecha a janela. O que estava pendente só marca
  // o quadro como velho, para a próxima abertura buscar.
  useEffect(
    () => () => {
      if (janela.current) clearInterval(janela.current);
      janela.current = null;
      if (releituraPendente.current) void qc.invalidateQueries({ queryKey, refetchType: "none" });
      releituraPendente.current = false;
    },
    [qc, queryKey],
  );

  // Eventos ignorados como eco, à espera de a ação assentar para conferir se
  // algum era de outra pessoa (`ecoEscondiaMudanca`). Um por negócio: o mais novo.
  const ignorados = useRef<Map<string, EventoIgnorado>>(new Map());
  const conferencia = useRef<ReturnType<typeof setInterval> | null>(null);
  const pararConferencia = useCallback(() => {
    if (conferencia.current) clearInterval(conferencia.current);
    conferencia.current = null;
  }, []);

  const conferirDepois = useCallback(
    (leadId: string, evento: EventoIgnorado) => {
      const anterior = ignorados.current.get(leadId);
      const maisVelho =
        anterior && (anterior.apagado || Date.parse(evento.updatedAt ?? "") < Date.parse(anterior.updatedAt ?? ""));
      if (!maisVelho) ignorados.current.set(leadId, evento);
      if (conferencia.current) return;
      conferencia.current = setInterval(() => {
        // Há leitura no ar: ela pode já trazer a mudança. Espera ela gravar.
        if (qc.isFetching({ queryKey, exact: true }) > 0) return;
        const quadro = qc.getQueryData<BoardData>(queryKey);
        let recarregar = false;
        for (const [id, ignorado] of ignorados.current) {
          if (ehEcoLocal(id)) continue;
          ignorados.current.delete(id);
          recarregar = recarregar || ecoEscondiaMudanca(id, ignorado, quadro);
        }
        if (ignorados.current.size === 0) pararConferencia();
        if (recarregar) relerQuadro();
      }, CONFERENCIA_DO_ECO_MS);
    },
    [qc, queryKey, pararConferencia, relerQuadro],
  );

  // Trocar de funil ou sair da tela descarta a conferência pendente.
  useEffect(() => {
    const pendentes = ignorados.current;
    return () => {
      pararConferencia();
      pendentes.clear();
    };
  }, [queryKey, pararConferencia]);

  const onChange = useCallback(
    (payload: unknown) => {
      const leadId = idDoEvento(payload);
      // O eco da MINHA ação não relê o quadro: o `onSuccess` da mutação já
      // gravou o que o servidor devolveu, e cada arrasto produz 2-3 eventos
      // (movimento + carimbo de atividade) — cada um baixava o funil inteiro.
      // Evento de OUTRO usuário (sem marca) segue invalidando, como antes.
      // Como a marca cobre o negócio inteiro, o evento ignorado é conferido
      // depois: se era de outra pessoa, o quadro recarrega uma vez.
      if (leadId && ehEcoLocal(leadId)) {
        conferirDepois(leadId, resumoDoEvento(payload));
        return;
      }

      // Qualquer mudança de fora relê o quadro (no máximo uma vez por janela).
      relerQuadro();

      // Sem id de negócio não há o que pulsar. (O eco local já saiu acima: a
      // janela vale por ação, não por evento — uma ação minha chega em DUAS
      // parcelas, o movimento e o carimbo de `last_activity_at`.)
      if (!leadId) return;

      // CONTADOR, não booleano. Com um Set, o segundo evento remoto no mesmo
      // card dentro da janela não mudava nada: o id já estava lá, a classe
      // nunca saía do elemento e a animação CSS não reinicia sem a classe
      // sair — pior, o timeout do primeiro evento apagava tudo no meio do
      // segundo. Chegava coisa de fora e a tela não dizia nada, que é o pecado
      // que esta peça existe para matar.
      setPulses((atual) => {
        const proximo = new Map(atual);
        proximo.set(leadId, (proximo.get(leadId) ?? 0) + 1);
        return proximo;
      });

      // Cada evento reinicia a contagem: a janela é do ÚLTIMO evento.
      const anterior = timers.current.get(leadId);
      if (anterior) clearTimeout(anterior);
      timers.current.set(
        leadId,
        setTimeout(() => {
          timers.current.delete(leadId);
          setPulses((atual) => {
            if (!atual.has(leadId)) return atual;
            const proximo = new Map(atual);
            proximo.delete(leadId);
            return proximo;
          });
        }, PULSE_MS),
      );
    },
    [relerQuadro, conferirDepois],
  );

  // O STATUS DO CANAL NÃO PODE SER DESCARTADO. `useRealtimeChannel` calcula
  // SUBSCRIBED / CHANNEL_ERROR / TIMED_OUT / CLOSED e, sem atribuir o retorno,
  // esse valor morria na linha seguinte — enquanto ele é o único que separa
  // DUAS FAMÍLIAS INTEIRAS de causa: "a assinatura morreu" e "nada aconteceu"
  // têm exatamente a mesma aparência na tela, que é silêncio.
  //
  // Assinatura que morre calada é peça sem sinal de vida: o "log morto" do
  // checklist do sistema vivo, na versão cara, porque a tela continua parecendo
  // certa enquanto o board já não escuta mais nada.
  const { status: realtimeStatus, ultimaEntrega } = useRealtimeChannel({
    name: pipelineId ? `kanban-${pipelineId}` : "kanban-disabled",
    postgresChanges: pipelineId
      ? {
          event: "*",
          schema: "public",
          table: "crm_leads",
          filter: `pipeline_id=eq.${pipelineId}`,
        }
      : undefined,
    onChange,
    enabled: ativo,
    // Aba esquecida não segura a assinatura; na volta, o "reassinado" relê o quadro.
    pausarOculta: true,
  });

  // Timers pendentes morrem com o componente — senão um setState chega depois
  // do unmount e o React reclama (e o Map de timers vaza).
  useEffect(() => {
    const pendentes = timers.current;
    return () => {
      for (const t of pendentes.values()) clearTimeout(t);
      pendentes.clear();
    };
  }, []);

  // A REDE DE SEGURANÇA. Sem ela, um canal que para de entregar deixa o board
  // congelado num passado que parece presente — e nem voltar para a aba
  // conserta. A assinatura é a contagem de leads mais o maior `updated_at`: é
  // sensível a exatamente o que o canal deveria ter trazido (lead novo, lead
  // movido, lead editado) e barata de calcular a cada verificação.
  const seguranca = useRefetchDeSeguranca<BoardData>({
    queryKey,
    assinatura: (d) => {
      const leads = d?.leads ?? [];
      let maior = "";
      for (const l of leads) {
        const u = (l as { updated_at?: string }).updated_at ?? "";
        if (u > maior) maior = u;
      }
      return `${leads.length}:${maior}`;
    },
    ultimaEntrega,
    enabled: ativo,
  });

  return { ...query, pulses, realtimeStatus, seguranca };
}
