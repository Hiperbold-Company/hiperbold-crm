/**
 * Mover um cartão NÃO baixa o funil inteiro de novo.
 *
 * Cada arrasto relia `GET /pipelines/[id]/board` (245 KB, ~1.000 negócios num
 * funil grande) pelo `invalidateQueries` do `onSettled` e pelos eventos de
 * realtime do próprio arrasto. Aqui o quadro real (`useBoard`) e o `useMoveCard`
 * dividem o mesmo cache, e o que se conta é a rede: `get` é a leitura do quadro.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { get, post, aoMudar, toast } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  aoMudar: { fn: null as null | ((p: unknown) => void) },
  toast: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({ apiClient: { get, post } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: toast }));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (o: { onChange: (p: unknown) => void }) => {
    aoMudar.fn = o.onChange;
    return { status: "SUBSCRIBED", ultimaEntrega: null };
  },
}));
vi.mock("@/hooks/realtime/useRefetchDeSeguranca", () => ({
  useRefetchDeSeguranca: () => undefined,
}));

import { chaveDoQuadro, useBoard } from "@/hooks/kanban/useBoard";
import { chaveDosLeadsPaginados } from "@/hooks/kanban/useLeadsPaginados";
import { useMoveCard } from "@/hooks/kanban/useMoveCard";
import { limparEcosLocais } from "@/lib/kanban/local-echo";
import { ApiError } from "@/lib/api/types";
import { makeQueryClient } from "@/lib/query/client";

const PIPE = "pipe-1";
const T0 = "2026-12-21T12:00:00+00:00";
const T1 = "2026-12-21T12:00:01+00:00";
const T2 = "2026-12-21T12:00:02+00:00";

function quadro(ocultos = false) {
  return {
    pipeline: { id: PIPE },
    stages: [
      { id: "s1", is_won: false, is_lost: false },
      { id: "s2", is_won: false, is_lost: false },
      { id: "ganho", is_won: true, is_lost: false },
      { id: "perdido", is_won: false, is_lost: true },
    ],
    leads: [
      { id: "a", stage_id: "s1", position_in_stage: 1, updated_at: T0, status: "open" },
      { id: "b", stage_id: "s1", position_in_stage: 2, updated_at: T0, status: "open" },
    ],
    ganhos_e_perdidos_ocultos: ocultos,
  };
}

function montar(ocultos = false) {
  get.mockReset().mockResolvedValue({ data: quadro(ocultos) });
  post.mockReset();
  toast.mockReset();
  limparEcosLocais();
  const qc = makeQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const r = renderHook(() => ({ board: useBoard(PIPE), mover: useMoveCard(PIPE) }), { wrapper });
  return { qc, r };
}

const cache = (qc: ReturnType<typeof makeQueryClient>) =>
  qc.getQueryData<ReturnType<typeof quadro>>(chaveDoQuadro(PIPE))!;

describe("useMoveCard — sem recarregar o quadro", () => {
  beforeEach(() => vi.clearAllMocks());

  it("(a) move com sucesso não busca o quadro de novo e o cache tem o cartão na etapa nova", async () => {
    const { qc, r } = montar();
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    expect(get).toHaveBeenCalledTimes(1);
    post.mockResolvedValue({
      data: { id: "a", stage_id: "s2", position_in_stage: 5, updated_at: T1, status: "open" },
    });

    await act(async () => {
      await r.result.current.mover.mutateAsync({
        leadId: "a",
        stageId: "s2",
        positionInStage: 5,
        expectedUpdatedAt: T0,
      });
    });
    // Os eventos de realtime do PRÓPRIO arrasto (movimento + carimbo de atividade).
    act(() => {
      aoMudar.fn!({ new: { id: "a" } });
      aoMudar.fn!({ new: { id: "a" } });
    });
    await new Promise((res) => setTimeout(res, 30));

    expect(get).toHaveBeenCalledTimes(1);
    const a = cache(qc).leads.find((l) => l.id === "a")!;
    expect(a).toMatchObject({ stage_id: "s2", position_in_stage: 5, updated_at: T1 });
    expect(cache(qc).leads.find((l) => l.id === "b")!.stage_id).toBe("s1");
  });

  it("evento de OUTRO usuário (sem marca de eco) continua relendo o quadro", async () => {
    const { r } = montar();
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    act(() => aoMudar.fn!({ new: { id: "b" } }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it("(b) move com erro devolve o snapshot e recarrega o quadro", async () => {
    const { qc, r } = montar();
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    post.mockRejectedValue(new ApiError(500, "internal_error", undefined, "req-1", "falhou"));

    await act(async () => {
      await r.result.current.mover
        .mutateAsync({ leadId: "a", stageId: "s2", positionInStage: 5, expectedUpdatedAt: T0 })
        .catch(() => undefined);
    });

    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(cache(qc).leads.find((l) => l.id === "a")!.stage_id).toBe("s1");
    expect(toast).toHaveBeenCalled();
  });

  it("(c) etapa de perda com Ganho/Perdido escondidos tira o cartão do cache, sem recarregar", async () => {
    const { qc, r } = montar(true);
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    post.mockResolvedValue({
      data: { id: "a", stage_id: "perdido", position_in_stage: 1, updated_at: T1, status: "lost" },
    });

    await act(async () => {
      await r.result.current.mover.mutateAsync({
        leadId: "a",
        stageId: "perdido",
        positionInStage: 1,
        expectedUpdatedAt: T0,
        lostReason: "preco",
      });
    });
    await new Promise((res) => setTimeout(res, 30));

    expect(cache(qc).leads.map((l) => l.id)).toEqual(["b"]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("(c') com as colunas à mostra, o cartão perdido fica no quadro", async () => {
    const { qc, r } = montar(false);
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    post.mockResolvedValue({
      data: { id: "a", stage_id: "perdido", position_in_stage: 1, updated_at: T1, status: "lost" },
    });
    await act(async () => {
      await r.result.current.mover.mutateAsync({
        leadId: "a", stageId: "perdido", positionInStage: 1, expectedUpdatedAt: T0, lostReason: "preco",
      });
    });
    expect(cache(qc).leads.find((l) => l.id === "a")).toMatchObject({ stage_id: "perdido", status: "lost" });
  });

  it("(c'') com os perdidos escondidos, o cartão ganho FICA no quadro, na coluna de Ganho", async () => {
    const { qc, r } = montar(true);
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    post.mockResolvedValue({
      data: { id: "a", stage_id: "ganho", position_in_stage: 1, updated_at: T1, status: "won" },
    });
    await act(async () => {
      await r.result.current.mover.mutateAsync({
        leadId: "a", stageId: "ganho", positionInStage: 1, expectedUpdatedAt: T0,
      });
    });
    expect(cache(qc).leads.find((l) => l.id === "a")).toMatchObject({ stage_id: "ganho", status: "won" });
    expect(post.mock.calls[0]?.[1]).toMatchObject({ stage_id: "ganho", position_in_stage: 1 });
  });

  it("(d) dois moves seguidos do mesmo cartão: o segundo parte do updated_at gravado pelo primeiro", async () => {
    const { qc, r } = montar();
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    post
      .mockResolvedValueOnce({ data: { id: "a", stage_id: "s2", position_in_stage: 5, updated_at: T1 } })
      .mockResolvedValueOnce({ data: { id: "a", stage_id: "s1", position_in_stage: 9, updated_at: T2 } });

    await act(async () => {
      await r.result.current.mover.mutateAsync({
        leadId: "a", stageId: "s2", positionInStage: 5, expectedUpdatedAt: T0,
      });
    });
    const carimbo = cache(qc).leads.find((l) => l.id === "a")!.updated_at;
    await act(async () => {
      await r.result.current.mover.mutateAsync({
        leadId: "a", stageId: "s1", positionInStage: 9, expectedUpdatedAt: carimbo,
      });
    });

    expect(post.mock.calls[1]?.[1]).toMatchObject({ expected_updated_at: T1, stage_id: "s1" });
    expect(cache(qc).leads.find((l) => l.id === "a")).toMatchObject({ stage_id: "s1", updated_at: T2 });
    expect(get).toHaveBeenCalledTimes(1);
  });

  /** Um GET do quadro que só responde quando o teste manda. */
  function leituraPendente() {
    let responder!: (v: unknown) => void;
    get.mockImplementationOnce(() => new Promise((ok) => (responder = ok)));
    return (v: unknown) => responder(v);
  }
  const mover = (r: ReturnType<typeof montar>["r"]) =>
    r.result.current.mover.mutateAsync({ leadId: "a", stageId: "s2", positionInStage: 5, expectedUpdatedAt: T0 });

  it("(B-1) leitura no ar quando o arrasto começa é cancelada e refeita: a mudança de outra pessoa não se perde", async () => {
    const { qc, r } = montar();
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    leituraPendente();
    act(() => aoMudar.fn!({ new: { id: "b", updated_at: T2 } }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));

    const depois = quadro();
    Object.assign(depois.leads[0]!, { stage_id: "s2", position_in_stage: 5, updated_at: T1 });
    Object.assign(depois.leads[1]!, { stage_id: "s2", updated_at: T2 });
    get.mockResolvedValue({ data: depois });
    post.mockResolvedValue({ data: { id: "a", stage_id: "s2", position_in_stage: 5, updated_at: T1 } });
    await act(async () => void (await mover(r)));

    await waitFor(() => expect(cache(qc).leads.find((l) => l.id === "b")!.stage_id).toBe("s2"));
    expect(get).toHaveBeenCalledTimes(3);
  });

  it("(B-1) leitura que começou no meio do arrasto e chega depois da resposta não devolve o cartão", async () => {
    const { qc, r } = montar();
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    let responderMove!: (v: unknown) => void;
    post.mockImplementation(() => new Promise((ok) => (responderMove = ok)));
    let fim!: Promise<unknown>;
    act(() => void (fim = mover(r)));
    await waitFor(() => expect(post).toHaveBeenCalled());

    const responderVelha = leituraPendente();
    act(() => aoMudar.fn!({ new: { id: "b", updated_at: T1 } }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    const depois = quadro();
    Object.assign(depois.leads[0]!, { stage_id: "s2", position_in_stage: 5, updated_at: T1 });
    get.mockResolvedValue({ data: depois });

    await act(async () => {
      responderMove({ data: { id: "a", stage_id: "s2", position_in_stage: 5, updated_at: T1 } });
      await fim;
      // A resposta lida ANTES do movimento, chegando agora.
      responderVelha({ data: quadro() });
      await new Promise((res) => setTimeout(res, 30));
    });

    expect(get).toHaveBeenCalledTimes(3);
    expect(cache(qc).leads.find((l) => l.id === "a")!.stage_id).toBe("s2");
  });

  it("(B-3) o eco do próprio arrasto, com texto de data diferente, não recarrega nem depois de assentar", async () => {
    const { r } = montar();
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    post.mockResolvedValue({ data: { id: "a", stage_id: "s2", position_in_stage: 5, updated_at: T1 } });
    await act(async () => void (await mover(r)));
    act(() => {
      aoMudar.fn!({ new: { id: "a", stage_id: "s2", updated_at: "2026-12-21T12:00:00.500Z" } });
      // O mesmo instante de T1, escrito em outro fuso (em texto, seria "maior").
      aoMudar.fn!({ new: { id: "a", stage_id: "s2", updated_at: "2026-12-21T13:00:01+01:00" } });
    });
    await act(async () => void (await new Promise((res) => setTimeout(res, 1_700))));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("(B-3) mudança de outra pessoa no mesmo negócio, dentro da janela do eco, recarrega UMA vez", async () => {
    const { qc, r } = montar();
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    post.mockResolvedValue({ data: { id: "a", stage_id: "s2", position_in_stage: 5, updated_at: T1 } });
    await act(async () => void (await mover(r)));
    const depois = quadro();
    Object.assign(depois.leads[0]!, { stage_id: "s1", updated_at: T2 });
    get.mockResolvedValue({ data: depois });
    act(() => {
      aoMudar.fn!({ new: { id: "a", stage_id: "s1", updated_at: T2 } });
      aoMudar.fn!({ new: { id: "a", stage_id: "s1", updated_at: T2 } });
    });
    expect(get).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2), { timeout: 2_500 });
    await act(async () => void (await new Promise((res) => setTimeout(res, 700))));
    expect(get).toHaveBeenCalledTimes(2);
    expect(cache(qc).leads.find((l) => l.id === "a")).toMatchObject({ stage_id: "s1", updated_at: T2 });
  });

  it("(B-4) as etiquetas do contato continuam no cartão depois do arrasto", async () => {
    const { qc, r } = montar();
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    qc.setQueryData(chaveDoQuadro(PIPE), {
      ...cache(qc),
      leads: [{ ...cache(qc).leads[0]!, contact_tags: ["vip"], tags: ["vip", "quente"], tags_do_negocio: ["quente"] }],
    });
    post.mockResolvedValue({
      data: { id: "a", stage_id: "s2", position_in_stage: 5, updated_at: T1, tags: ["quente"] },
    });
    await act(async () => void (await mover(r)));
    const a = cache(qc).leads[0] as unknown as { tags: string[]; tags_do_negocio: string[] };
    expect([...a.tags].sort()).toEqual(["quente", "vip"]);
    expect(a.tags_do_negocio).toEqual(["quente"]);
  });

  it("(B-5) o sucesso marca a visão Lista para reler, e não o quadro", async () => {
    const { qc, r } = montar();
    await waitFor(() => expect(r.result.current.board.data).toBeDefined());
    const lista = chaveDosLeadsPaginados(PIPE, 1);
    qc.setQueryData(lista, { leads: [], page: 1, perPage: 50, hasMore: false });
    post.mockResolvedValue({ data: { id: "a", stage_id: "s2", position_in_stage: 5, updated_at: T1 } });
    await act(async () => void (await mover(r)));
    expect(qc.getQueryState(lista)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(chaveDoQuadro(PIPE))?.isInvalidated).toBe(false);
  });
});
