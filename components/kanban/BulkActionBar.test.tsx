import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BulkActionBar } from "./BulkActionBar";

const get = vi.hoisted(() => vi.fn());
const bulkMutate = vi.hoisted(() => vi.fn());
const bulkMutateAsync = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/client", () => ({ apiClient: { get, post: vi.fn(), patch: vi.fn() } }));
// O idioma da tela é trocável por caso: o nome do card vem do BANCO, e o padrão
// neutro ("Negócio") é palavra portuguesa — numa tela em espanhol ele tem de sair traduzido.
const idioma = vi.hoisted(() => ({ atual: "pt-BR" as "pt-BR" | "es" }));
vi.mock("@/hooks/i18n/useT", async () => {
  const { traduzir } = await import("@/lib/i18n/dicionario");
  return { useT: () => (chave: string) => traduzir(chave, idioma.atual) };
});
vi.mock("sonner", () => ({ toast: { success: toastSuccess, warning: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "u1", is_platform_admin: false }),
  useActiveOrg: () => ({ role: "manager", capacidades_ligadas: capacidades.atuais }),
  // Gerente move negócio (régua `negocios.mover` do papel manager).
  usePermission: () => permissao.mover,
}));
const capacidades = vi.hoisted(() => ({ atuais: ["propostas"] as string[] }));
const permissao = vi.hoisted(() => ({ mover: true }));
// O diálogo do lote entre funis tem teste próprio; aqui só importa se a barra o abre.
vi.mock("./LevarLoteParaOutroFunilDialog", () => ({
  LevarLoteParaOutroFunilDialog: (p: { leadIds: string[] }) => (
    <div data-testid="dialogo-outro-funil">{p.leadIds.join(",")}</div>
  ),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/kanban/useBulkAction", () => ({
  useBulkAction: () => ({ mutate: bulkMutate, mutateAsync: bulkMutateAsync, isPending: false }),
}));
// F2 (#2484): o diálogo de motivo do card, reusado pela barra, exige estes dois.
// Os motivos vêm do FUNIL (é o que a tela tem de mostrar) e a mutação individual
// fica de fora — no lote quem escreve é o `mutateAsync` acima.
vi.mock("@/hooks/kanban/useMotivosDePerdaDoFunil", () => ({
  useMotivosDePerdaDoFunil: () => ["preço alto", "prazo curto"],
}));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({
  useLoseLead: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const SEM_NEGOCIO = () => undefined;
// Funil SEM etapa de perda: a barra não tem onde marcar perdido.
const STAGES = [{ id: "s1", name: "Novo" }] as never;
// Funil COM etapa de perda: é sobre ela que o lote fecha os selecionados.
const STAGES_COM_PERDA = [
  { id: "s1", name: "Novo", is_lost: false },
  { id: "s-perdido", name: "Perdido", is_lost: true },
] as never;

describe("BulkActionBar — D10, aviso agregado ao excluir em lote", () => {
  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue({ data: [] });
    bulkMutate.mockReset();
    capacidades.atuais = ["propostas"];
  });

  it("Propostas desligada na empresa: a confirmação abre sem consultar proposta nenhuma", async () => {
    capacidades.atuais = [];
    const user = userEvent.setup();
    render(
      <BulkActionBar selectedIds={["lead-1"]} stages={STAGES} pipelineId="p-1" tagsExistentes={[]} leadDe={SEM_NEGOCIO} onClear={vi.fn()} />,
    );
    await user.click(screen.getByRole("button", { name: "Excluir" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(get.mock.calls.filter(([url]) => String(url).includes("/proposals"))).toEqual([]);
  });

  it("algum dos negocios selecionados tem proposta enviada: avisa na confirmacao", async () => {
    get.mockImplementation(async (url: string) =>
      url.includes("lead-1") ? { data: [{ status: "enviada" }] } : { data: [] },
    );
    const user = userEvent.setup();
    render(
      <BulkActionBar
        selectedIds={["lead-1", "lead-2"]}
        stages={STAGES}
        pipelineId="p-1"
        tagsExistentes={[]}
        leadDe={SEM_NEGOCIO}
        onClear={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Excluir" }));
    await waitFor(() => expect(screen.getByText(/continuam disponíveis em Propostas/i)).toBeInTheDocument());
  });

  it("nenhum negocio selecionado tem proposta enviada: sem aviso extra", async () => {
    get.mockResolvedValue({ data: [] });
    const user = userEvent.setup();
    render(
      <BulkActionBar
        selectedIds={["lead-1", "lead-2"]}
        stages={STAGES}
        pipelineId="p-1"
        tagsExistentes={[]}
        leadDe={SEM_NEGOCIO}
        onClear={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Excluir" }));
    await screen.findByText("Esta ação remove o que está selecionado. Não pode ser desfeita.");
    expect(screen.queryByText(/continuam disponíveis em Propostas/i)).not.toBeInTheDocument();
  });

  it("confirmar a exclusão fecha a janela e limpa a seleção no clique, sem esperar o servidor", async () => {
    // O dublê da mutação nunca responde: é o servidor demorando. Antes, a
    // janela só fechava no `onSuccess` — e ficava aberta, "processando".
    const onClear = vi.fn();
    const user = userEvent.setup();
    render(
      <BulkActionBar
        selectedIds={["lead-1", "lead-2"]}
        stages={STAGES}
        pipelineId="p-1"
        tagsExistentes={[]}
        leadDe={SEM_NEGOCIO}
        onClear={onClear}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Excluir" }));
    const janela = await screen.findByRole("dialog");
    await user.click(within(janela).getByRole("button", { name: "Excluir" }));

    expect(bulkMutate).toHaveBeenCalledTimes(1);
    expect(bulkMutate.mock.calls[0]![0]).toEqual({ action: "delete", lead_ids: ["lead-1", "lead-2"], params: {} });
    expect(onClear).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("BulkActionBar — F2 (#2484): perdido em lote", () => {
  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue({ data: [] });
    bulkMutate.mockReset();
    bulkMutateAsync.mockReset();
    bulkMutateAsync.mockResolvedValue({ data: { updated_count: 2 } });
    toastSuccess.mockReset();
  });

  function montar(stages = STAGES_COM_PERDA, onClear = vi.fn()) {
    render(
      <BulkActionBar
        selectedIds={["lead-1", "lead-2"]}
        stages={stages}
        pipelineId="p-1"
        tagsExistentes={[]}
        leadDe={SEM_NEGOCIO}
        onClear={onClear}
      />,
    );
    return onClear;
  }

  it("seleção → ação → diálogo com os motivos do funil → confirma: a rota leva os ids e o motivo", async () => {
    const onClear = montar();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Marcar como perdido…" }));

    // O MESMO diálogo do card: acha-se pela acessibilidade, não por testid.
    const caixa = await screen.findByRole("dialog");
    // Os motivos do funil — não o padrão do produto (mock devolve o funil).
    expect(within(caixa).getByRole("radio", { name: "preço alto" })).toBeInTheDocument();
    expect(within(caixa).getByRole("radio", { name: "prazo curto" })).toBeInTheDocument();

    await user.click(within(caixa).getByRole("radio", { name: "preço alto" }));
    await user.click(within(caixa).getByRole("button", { name: "Confirmar" }));

    await waitFor(() =>
      expect(bulkMutateAsync).toHaveBeenCalledWith({
        action: "move",
        lead_ids: ["lead-1", "lead-2"],
        params: { stage_id: "s-perdido", lost_reason: "preço alto" },
      }),
    );
    // Um motivo ÚNICO aplicado ao lote inteiro: a chamada leva o motivo escolhido.
    expect(bulkMutateAsync).toHaveBeenCalledTimes(1);
    expect(onClear).toHaveBeenCalled();
    // A confirmação de que deu certo: sem ela o lote some do quadro em silêncio
    // (prova de tela de 14/10 — o "atribuir" em lote já avisava, o "perder" não).
    expect(toastSuccess).toHaveBeenCalledWith("2 marcados como perdidos.");
  });

  it("sem motivo a ação não confirma: nenhuma escrita sai", async () => {
    montar();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Marcar como perdido…" }));
    const caixa = await screen.findByRole("dialog");

    // Sem escolher motivo, o "Confirmar" está barrado — e nada foi escrito.
    expect(within(caixa).getByRole("button", { name: "Confirmar" })).toBeDisabled();
    expect(bulkMutateAsync).not.toHaveBeenCalled();
    expect(bulkMutate).not.toHaveBeenCalled();
  });

  it("funil sem etapa de perda: a ação não é oferecida", () => {
    montar(STAGES);
    expect(screen.queryByRole("button", { name: "Marcar como perdido…" })).not.toBeInTheDocument();
  });
});

describe("BulkActionBar — o card é o NEGÓCIO do funil (#3811)", () => {
  beforeEach(() => {
    idioma.atual = "pt-BR";
    get.mockReset();
    get.mockResolvedValue({ data: [] });
  });

  it("tela em espanhol, funil com o padrão neutro: '1 Negocio', nunca o português cru", async () => {
    idioma.atual = "es";
    const user = userEvent.setup();
    render(
      <BulkActionBar
        selectedIds={["lead-1"]}
        stages={STAGES}
        pipelineId="p-1"
        tagsExistentes={[]}
        leadDe={SEM_NEGOCIO}
        onClear={vi.fn()}
        vocabulary={null}
      />,
    );
    expect(screen.getByText(/^1 Negocio /)).toBeInTheDocument();
    expect(screen.queryByText(/Negócio/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Eliminar" }));
    expect(await screen.findByText(/ 1 Negocio\?$/)).toBeInTheDocument();
  });

  it("sem vocabulário: '1 Negócio selecionado', nunca o nome da pessoa", () => {
    render(
      <BulkActionBar selectedIds={["lead-1"]} stages={STAGES} pipelineId="p-1" tagsExistentes={[]} leadDe={SEM_NEGOCIO} onClear={vi.fn()} />,
    );
    expect(screen.getByText(/^1 Negócio selecionado$/)).toBeInTheDocument();
  });

  it("o vocabulário do funil vence: no e-commerce o card é 'Pedido', não 'Cliente'", async () => {
    const user = userEvent.setup();
    render(
      <BulkActionBar
        selectedIds={["lead-1"]}
        stages={STAGES}
        pipelineId="p-1"
        tagsExistentes={[]}
        leadDe={SEM_NEGOCIO}
        onClear={vi.fn()}
        vocabulary={{ lead: "Cliente", deal: "Pedido" }}
      />,
    );
    expect(screen.getByText(/^1 Pedido selecionado$/)).toBeInTheDocument();
    expect(screen.queryByText(/Cliente/)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Excluir" }));
    expect(await screen.findByText("Excluir 1 Pedido?")).toBeInTheDocument();
  });
});

describe("BulkActionBar — levar os selecionados para outro funil", () => {
  beforeEach(() => {
    permissao.mover = true;
  });

  it("com permissão de mover, «Outro funil…» abre a janela com os selecionados", async () => {
    const user = userEvent.setup();
    render(
      <BulkActionBar selectedIds={["l1", "l2"]} stages={STAGES} pipelineId="p-1" tagsExistentes={[]} leadDe={SEM_NEGOCIO} onClear={vi.fn()} />,
    );
    await user.click(screen.getByRole("button", { name: "Mover para…" }));
    await user.click(await screen.findByTestId("lote-outro-funil"));
    expect(screen.getByTestId("dialogo-outro-funil").textContent).toBe("l1,l2");
  });

  it("sem a permissão `negocios.mover` (o viewer nunca tem), nem o menu aparece", () => {
    permissao.mover = false;
    render(
      <BulkActionBar selectedIds={["l1"]} stages={STAGES} pipelineId="p-1" tagsExistentes={[]} leadDe={SEM_NEGOCIO} onClear={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: "Mover para…" })).toBeNull();
    expect(screen.queryByTestId("lote-outro-funil")).toBeNull();
  });
});

describe("BulkActionBar — negócios com vendas registradas (migration 1305)", () => {
  const STAGES_DE_FIM = [
    { id: "s1", name: "Novo" },
    { id: "s-ganho", name: "Fechado", is_won: true },
    { id: "s-perdido", name: "Perdido", is_lost: true },
  ] as never;
  const negocio = (id: string, value_cents: number, valor_digitado_cents: number | null) => ({
    id, title: `Negócio ${id}`, status: "open", currency: "BRL", value_cents, valor_digitado_cents,
    valor_pelas_vendas: valor_digitado_cents !== null,
  });
  const NEGOCIOS = [negocio("a", 50_000, 300_000), negocio("b", 1_000, null), negocio("c", 7_000, 7_000)];

  function montar(ids: string[]) {
    render(
      <BulkActionBar
        selectedIds={ids}
        stages={STAGES_DE_FIM}
        pipelineId="p-1"
        tagsExistentes={[]}
        leadDe={(id) => NEGOCIOS.find((n) => n.id === id) as never}
        onClear={vi.fn()}
      />,
    );
    return userEvent.setup();
  }

  beforeEach(() => {
    permissao.mover = true;
    bulkMutate.mockReset();
    bulkMutateAsync.mockReset();
  });

  it("perder: diz quantos têm vendas e que elas continuam contando", async () => {
    const user = montar(["a", "b", "c"]);
    await user.click(screen.getByRole("button", { name: "Marcar como perdido…" }));
    const aviso = await screen.findByTestId("perder-com-vendas");
    expect(aviso).toHaveTextContent("vendas registradas: 2.");
    expect(aviso).toHaveTextContent("continuam contando na meta e nos relatórios");
    expect(aviso).toHaveTextContent("seção Vendas");
  });

  it("perder sem venda nenhuma: sem aviso", async () => {
    const user = montar(["b"]);
    await user.click(screen.getByRole("button", { name: "Marcar como perdido…" }));
    await screen.findByRole("dialog");
    expect(screen.queryByTestId("perder-com-vendas")).toBeNull();
  });

  const moverPara = async (user: ReturnType<typeof userEvent.setup>, etapa: string) => {
    await user.click(screen.getByRole("button", { name: /Mover para/ }));
    await user.click(await screen.findByRole("menuitem", { name: etapa }));
  };

  it("ganhar: nomeia o que diverge e só move depois de confirmar; Cancelar não move", async () => {
    const user = montar(["a", "b", "c"]);
    await moverPara(user, "Fechado");
    const linhas = await screen.findAllByTestId("ganhar-com-vendas-valores");
    expect(linhas.map((l) => l.textContent!.replace(/\s/g, " "))).toEqual([
      "Negócio a · Vendas registradas: R$ 500,00; valor do negócio era R$ 3.000,00",
    ]);
    expect(bulkMutate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(bulkMutate).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.queryByTestId("ganhar-com-vendas")).toBeNull());
    await moverPara(user, "Fechado");
    await user.click(await screen.findByRole("button", { name: "Marcar como ganho" }));
    expect(bulkMutate).toHaveBeenCalledTimes(1);
    expect(bulkMutate.mock.calls[0]![0]).toEqual({
      action: "move", lead_ids: ["a", "b", "c"], params: { stage_id: "s-ganho" },
    });
  });

  it("ganhar sem divergência move direto", async () => {
    const user = montar(["b", "c"]);
    await moverPara(user, "Fechado");
    expect(screen.queryByTestId("ganhar-com-vendas")).toBeNull();
    expect(bulkMutate).toHaveBeenCalledTimes(1);
  });
});
