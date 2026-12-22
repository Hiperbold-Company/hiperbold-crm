import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));

import { AvisoDeRitmo } from "@/components/inbox/AvisoDeRitmo";
import { avaliarRitmo, conversaSemMensagem, ritmoDaConversa } from "@/lib/messaging/ritmo-de-conversas-novas";

/**
 * AVISO DE MUITAS CONVERSAS NOVAS NO NÚMERO. Só avisa: nada aqui recusa envio.
 */
describe("a conta", () => {
  it("número em aquecimento: cala até 3 na hora, avisa em 4, limite em 5", () => {
    expect(avaliarRitmo({ hora: 3, dia: 3, aquecido: false })).toBeNull();
    expect(avaliarRitmo({ hora: 4, dia: 4, aquecido: false })).toMatchObject({
      nivel: "atencao", janela: "hora", usadas: 4, limite: 5, aquecendo: true,
    });
    expect(avaliarRitmo({ hora: 5, dia: 5, aquecido: false })?.nivel).toBe("limite");
  });
  it("número formado aguenta mais, e o dia acende sozinho quando a hora está calma", () => {
    expect(avaliarRitmo({ hora: 5, dia: 20, aquecido: true })).toBeNull();
    expect(avaliarRitmo({ hora: 1, dia: 48, aquecido: true })).toMatchObject({ janela: "dia", limite: 60 });
  });
});

const AGORA = new Date("2026-12-22T15:00:00Z");
const ORG = "org-1";

function banco(conversa: Record<string, unknown> | null, contagens = 9, erro: unknown = null) {
  const filtros: Array<[string, string, unknown]> = [];
  const db = {
    from(tabela: string) {
      const cadeia: Record<string, unknown> = {};
      for (const m of ["select", "limit"]) cadeia[m] = () => cadeia;
      for (const m of ["eq", "gte"])
        cadeia[m] = (c: string, v: unknown) => (filtros.push([tabela, c, v]), cadeia);
      cadeia.maybeSingle = async () => ({ data: tabela === "conversations" ? conversa : null, error: null });
      cadeia.then = (ok: (v: unknown) => unknown) => ok({ count: contagens, error: erro });
      return cadeia;
    },
  } as unknown as SupabaseClient;
  return { db, filtros };
}
const nova = (over = {}) => ({
  channel_session_id: "s-1",
  last_inbound_at: null,
  created_at: "2026-12-22T14:59:00Z",
  is_group: false,
  channel_sessions: { provider: "uazapi" },
  ...over,
});
const pedir = (db: SupabaseClient) => ritmoDaConversa(db, { organizationId: ORG, conversationId: "c-1" }, AGORA);

describe("de quem é o aviso", () => {
  it("conversa nova num número por QR: conta a CONEXÃO inteira, dentro da organização", async () => {
    const { db, filtros } = banco(nova());
    expect(await pedir(db)).toMatchObject({ nivel: "limite", usadas: 9 });
    for (const tabela of ["conversations", "messages", "channel_knobs"]) {
      expect(filtros).toContainEqual([tabela, "organization_id", ORG]);
    }
    expect(filtros).toContainEqual(["messages", "channel_session_id", "s-1"]);
    expect(filtros).toContainEqual(["messages", "sent_at", "2026-12-22T14:00:00.000Z"]);
    expect(filtros).toContainEqual(["messages", "sent_at", "2026-12-21T15:00:00.000Z"]);
  });
  it.each([
    ["API oficial", { channel_sessions: { provider: "meta_cloud" } }],
    ["o cliente já escreveu", { last_inbound_at: "2026-12-22T14:00:00Z" }],
    ["conversa antiga", { created_at: "2026-12-01T10:00:00Z" }],
    ["grupo", { is_group: true }],
  ])("%s: nada a avisar", async (_n, over) => {
    expect(await pedir(banco(nova(over)).db)).toBeNull();
  });
});

describe("a marca da conversa nova", () => {
  it("leitura que falha não marca nem derruba o envio", async () => {
    const quebrado = { from: () => { throw new Error("rede"); } } as never;
    expect(await conversaSemMensagem(quebrado, { organizationId: ORG, conversationId: "c" })).toBe(false);
  });
});

describe("a faixa", () => {
  let n = 0;
  const conversa = (over = {}) =>
    ({ id: `conv-${n}`, is_group: false, last_inbound_at: null, channel_sessions: { provider: "uazapi" }, ...over }) as never;
  const montar = (c: never) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AvisoDeRitmo conversa={c} />
      </QueryClientProvider>,
    );
  beforeEach(() => {
    n += 1;
    get.mockReset();
    get.mockResolvedValue({ data: { nivel: "atencao", janela: "hora", usadas: 4, limite: 5, aquecendo: true } });
  });
  afterEach(() => cleanup());

  it("diz quantas de quantas, o aquecimento, e some no Entendi, inclusive ao voltar à conversa", async () => {
    montar(conversa());
    const faixa = await screen.findByTestId("aviso-de-ritmo");
    expect(faixa).toHaveTextContent("4 de 5 conversas novas na última hora.");
    expect(faixa).toHaveTextContent("Este número ainda está em aquecimento.");
    fireEvent.click(screen.getByRole("button", { name: "Entendi" }));
    expect(screen.queryByTestId("aviso-de-ritmo")).toBeNull();
    cleanup();
    montar(conversa());
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("aviso-de-ritmo")).toBeNull();
  });

  it("subiu para o limite: volta a avisar", async () => {
    montar(conversa());
    fireEvent.click(await screen.findByRole("button", { name: "Entendi" }));
    cleanup();
    get.mockResolvedValue({ data: { nivel: "limite", janela: "hora", usadas: 5, limite: 5, aquecendo: false } });
    montar(conversa());
    expect(await screen.findByText("Limite de conversas novas atingido neste número")).toBeInTheDocument();
  });

  it("API oficial ou cliente que já escreveu: nem pergunta ao servidor", () => {
    montar(conversa({ channel_sessions: { provider: "meta_cloud" } }));
    montar(conversa({ last_inbound_at: "2026-12-22T14:00:00Z" }));
    expect(get).not.toHaveBeenCalled();
  });
});
