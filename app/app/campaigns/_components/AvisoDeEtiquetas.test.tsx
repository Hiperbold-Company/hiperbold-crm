/**
 * O aviso de etiqueta inexistente no público: aparece, não aparece quando a
 * etiqueta existe, e não acusa nada enquanto carrega ou quando a leitura falha.
 * Só a rede (`apiClient.get`) e a sessão são dublês; o hook do vocabulário é o
 * de verdade, sobre um QueryClient de verdade.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import type * as Sessao from "@/hooks/auth/AuthProvider";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

import { NovaCampanha } from "../new/_client";
import { EditarCampanha } from "../[id]/edit/_client";
import { AvisoDeEtiquetas, situacaoDaEtiqueta } from "./AvisoDeEtiquetas";

const rede = vi.hoisted(() => ({
  get: vi.fn<(url: string) => Promise<{ data: string[] }>>(),
}));

vi.mock("@/lib/api/client", () => ({ apiClient: { get: rede.get } }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<typeof Sessao>()),
  useActiveOrg: () => ({ orgId: "org-1" }),
  usePapelNaOrganizacao: () => "admin",
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCriarCampanha: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useEditarCampanha: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCampanha: () => ({
    isLoading: false,
    data: {
      id: "c1",
      name: "Salva",
      status: "draft",
      channel_session_id: null,
      audience_filter: { com_alguma_tag: ["fantasma"], sem_tags: ["vip"], limite: 100 },
    },
  }),
  usePreviaDaAudiencia: () => ({ isPending: false, mutate: vi.fn(), data: undefined }),
  useModelosDaCampanha: () => ({ data: { modo: "text", modelos: [] }, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [], isLoading: false }),
  channelLabel: () => "Número",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));

const NAO_EXISTE = "A etiqueta “fantasma” não existe nesta empresa. Confira como está escrita.";

function montar(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

/** A busca do servidor: nomes em minúsculas que contêm o termo. */
function responderCom(vocabulario: string[]) {
  rede.get.mockImplementation(async (url) => {
    const busca = new URL(url, "http://x").searchParams.get("busca") ?? "";
    return { data: vocabulario.filter((t) => t.includes(busca)) };
  });
}

/** Deixa a espera de digitação e a resposta passarem. */
const assentar = () => new Promise((r) => setTimeout(r, 600));

beforeEach(() => {
  rede.get.mockReset();
  responderCom(["vip", "são paulo"]);
});

describe("situacaoDaEtiqueta: a mesma comparação do servidor", () => {
  it("maiúscula casa com a gravada em minúscula; acento diferente não casa", () => {
    expect(situacaoDaEtiqueta("vip", ["vip"])).toBe("existe");
    expect(situacaoDaEtiqueta("VIP", ["vip"])).toBe("existe");
    expect(situacaoDaEtiqueta("sao paulo", ["são paulo"])).toBe("desconhecida");
  });

  it("página cheia sem o nome não prova ausência", () => {
    const cheia = Array.from({ length: 200 }, (_, i) => `a${i}`);
    expect(situacaoDaEtiqueta("a", cheia)).toBe("incerta");
  });
});

describe("aviso de etiqueta no campo de público", () => {
  it("avisa só o nome que não existe, aparando os espaços", async () => {
    montar(<AvisoDeEtiquetas texto=" vip ,  fantasma , são paulo " />);
    expect(await screen.findByText(NAO_EXISTE)).toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("maiúscula onde a etiqueta é minúscula: não acusa, o filtro a encontra", async () => {
    montar(<AvisoDeEtiquetas texto="VIP" />);
    await assentar();
    expect(rede.get).toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("enquanto carrega não acusa", async () => {
    rede.get.mockImplementation(() => new Promise(() => {}));
    montar(<AvisoDeEtiquetas texto="fantasma" />);
    await assentar();
    expect(rede.get).toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("quando a leitura falha não acusa", async () => {
    rede.get.mockRejectedValue(new Error("fora"));
    montar(<AvisoDeEtiquetas texto="fantasma" />);
    await assentar();
    expect(rede.get).toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("nas telas de campanha", () => {
  it.each([
    ["formulário", false],
    ["assistente (redesign)", true],
  ])("editar, %s: o filtro salvo já abre com o aviso", async (_nome, redesign) => {
    montar(
      <ProvedorDoRedesign ligado={redesign}>
        <EditarCampanha id="c1" />
      </ProvedorDoRedesign>,
    );
    if (redesign) fireEvent.click(screen.getByRole("button", { name: /Público/ }));
    expect(await screen.findByText(NAO_EXISTE)).toBeInTheDocument();
    expect(screen.getAllByText(/não existe nesta empresa/)).toHaveLength(1);
  });

  it("nova: digitar um nome inexistente avisa; trocar por um que existe tira o aviso", async () => {
    montar(<NovaCampanha />);
    const campo = screen.getByLabelText("Sem nenhuma destas tags");
    fireEvent.change(campo, { target: { value: "fantasma" } });
    expect(await screen.findByText(NAO_EXISTE)).toBeInTheDocument();

    fireEvent.change(campo, { target: { value: "vip" } });
    expect(screen.queryByRole("status")).toBeNull();
    await assentar();
    expect(screen.queryByText(/não existe nesta empresa/)).toBeNull();
  });
});
