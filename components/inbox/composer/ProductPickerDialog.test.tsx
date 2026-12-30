import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProductPickerDialog } from "./ProductPickerDialog";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: mocks.get },
}));

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => texto,
}));

vi.mock("@/hooks/i18n/useLocaleDeData", () => ({
  useTagDeIdioma: () => "pt-BR",
}));

const produtoAtivo = {
  id: "prod-1",
  codigo: "CV-1000",
  nome: "Cartão de Visita",
  descricao: "Couchê 300g",
  marca: "Expressiva",
  categoria: "Impressos",
  capacidade: null,
  preco_cents: 8990,
  moeda: "BRL",
  custo_cents: null,
  controla_estoque: true,
  quantidade: 12,
  ativo: true,
  origem: "manual",
  imagem_url: null,
  fotos: [],
  updated_at: "2026-12-07T10:00:00Z",
};

/** O que a rota devolve quando tudo saiu. */
const tudoSaiu = (ids: string[]) => ({
  canal_sem_imagem: false,
  produtos: ids.map((id) => ({
    product_id: id,
    nome: id,
    situacao: "enviado",
    na_fila: false,
    fotos_previstas: 0,
    fotos_enviadas: 0,
    motivo: null,
    mensagem: null,
  })),
});
const envioQueDaCerto = () =>
  vi.fn(async (p: { envio: { product_ids: string[] } }) => tudoSaiu(p.envio.product_ids) as never);

const produtoInativo = {
  ...produtoAtivo,
  id: "prod-2",
  codigo: "OLD-1",
  nome: "Produto Desativado",
  ativo: false,
};

// Formato real do `crm-summary`: `valor_pelas_vendas` é coluna do próprio lead
// (LEAD_COLS), e a rota não devolve `crm_pipelines`.
const negocioAberto = {
  id: "lead-1",
  title: "Pedido Cartões",
  status: "open",
  value_cents: 10_000,
  currency: "BRL",
  valor_pelas_vendas: false,
};

function responderCom(negocio: Record<string, unknown>) {
  mocks.get.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/v1/products")) {
      return { data: [produtoAtivo, produtoInativo] };
    }
    if (url.includes("/crm-summary")) {
      return { data: { leads: [negocio] } };
    }
    return { data: null };
  });
}

async function abrirComContatoESelecionar(onSendProduct = envioQueDaCerto()) {
  render(
    <ProductPickerDialog
      open
      onOpenChange={vi.fn()}
      contactId="contact-1"
      onInsertText={vi.fn()}
      onSendProduct={onSendProduct}
    />,
  );
  await waitFor(() => {
    expect(screen.getByText("Cartão de Visita")).toBeTruthy();
  });
  // Espera o crm-summary RESOLVER (não só ser chamado): os casos negativos abaixo
  // afirmam ausência, e ausência antes da resposta passaria por qualquer código.
  await waitFor(() => expect(mocks.get).toHaveBeenCalledWith("/api/v1/contacts/contact-1/crm-summary"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  fireEvent.click(screen.getByText("Cartão de Visita"));
  return onSendProduct;
}

describe("ProductPickerDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    responderCom(negocioAberto);
  });

  afterEach(() => {
    cleanup();
  });

  it("lista apenas produtos ativos com preço e permite inserir no campo", async () => {
    const onInsertText = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <ProductPickerDialog
        open
        onOpenChange={onOpenChange}
        onInsertText={onInsertText}
        onSendProduct={envioQueDaCerto()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Cartão de Visita")).toBeTruthy();
    });
    expect(screen.queryByText("Produto Desativado")).toBeNull();

    fireEvent.click(screen.getByText("Cartão de Visita"));
    fireEvent.click(screen.getByRole("button", { name: "Inserir no campo" }));

    expect(onInsertText).toHaveBeenCalledTimes(1);
    expect(onInsertText.mock.calls[0]?.[0]).toContain("*Cartão de Visita* (CV-1000)");
    expect(onInsertText.mock.calls[0]?.[0]).toContain("89,90");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("envia no chat e calcula a soma no valor do negócio aberto", async () => {
    const onSendProduct = envioQueDaCerto();

    render(
      <ProductPickerDialog
        open
        onOpenChange={vi.fn()}
        contactId="contact-1"
        onInsertText={vi.fn()}
        onSendProduct={onSendProduct}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Cartão de Visita")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("Cartão de Visita"));
    fireEvent.click(screen.getByRole("button", { name: "Aumentar quantidade" }));

    await waitFor(() => {
      expect(screen.getByText(/Atualizar valor do negócio/)).toBeTruthy();
    });

    // Desmarcada por padrão: mandar o preço não fecha a venda.
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "Somar ao atual" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Enviar no chat" }));

    expect(onSendProduct).toHaveBeenCalledWith({
      envio: { product_ids: ["prod-1"], quantidade: 2, fotos: "capa" },
      atualizarNegocio: {
        leadId: "lead-1",
        valueCents: 27_980,
      },
    });
  });

  it("a caixa de atualizar o negócio nasce desmarcada", async () => {
    const onSendProduct = envioQueDaCerto();

    render(
      <ProductPickerDialog
        open
        onOpenChange={vi.fn()}
        contactId="contact-1"
        onInsertText={vi.fn()}
        onSendProduct={onSendProduct}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Cartão de Visita")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("Cartão de Visita"));
    await waitFor(() => {
      expect(screen.getByRole("checkbox")).toBeTruthy();
    });

    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Enviar no chat" }));

    expect(onSendProduct).toHaveBeenCalledWith({
      envio: { product_ids: ["prod-1"], quantidade: 1, fotos: "capa" },
    });
  });

  it("fechado pelo pai (onSuccess do envio), reabre zerado: sem produto e sem a caixa marcada", async () => {
    const props = {
      onOpenChange: vi.fn(),
      contactId: "contact-1",
      onInsertText: vi.fn(),
      onSendProduct: envioQueDaCerto(),
    };
    const { rerender } = render(<ProductPickerDialog open {...props} />);
    await waitFor(() => expect(screen.getByText("Cartão de Visita")).toBeTruthy());
    fireEvent.click(screen.getByText("Cartão de Visita"));
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeTruthy());
    fireEvent.click(screen.getByRole("checkbox"));
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);

    // O Composer fecha com setProductPickerOpen(false): só a prop muda, o onOpenChange não roda.
    rerender(<ProductPickerDialog open={false} {...props} />);
    rerender(<ProductPickerDialog open {...props} />);
    await waitFor(() => expect(screen.getByText("Cartão de Visita")).toBeTruthy());

    expect(screen.getByRole("button", { name: /Cartão de Visita/ }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect((screen.getByRole("button", { name: "Enviar no chat" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByText("Cartão de Visita"));
    await waitFor(() => expect(screen.getByRole("checkbox")).toBeTruthy());
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  });

  it("não oferece atualizar negócio com venda registrada (valor_pelas_vendas)", async () => {
    responderCom({ ...negocioAberto, valor_pelas_vendas: true });
    const onSendProduct = await abrirComContatoESelecionar();

    expect(screen.getByRole("button", { name: /Cartão de Visita/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Enviar no chat" }));
    expect(onSendProduct.mock.calls[0]?.[0]).not.toHaveProperty("atualizarNegocio");
  });

  it("não oferece somar quando a moeda do negócio difere da do produto", async () => {
    responderCom({ ...negocioAberto, currency: "USD" });
    await abrirComContatoESelecionar();

    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("ProductPickerDialog — fotos e vários produtos", () => {
  const catalogo = [
    { ...produtoAtivo, id: "a", codigo: "A1", nome: "Produto A", fotos: ["1", "2", "3"], capa_url: "https://assinada/a" },
    { ...produtoAtivo, id: "b", codigo: "B1", nome: "Produto B", fotos: ["1"], capa_url: "https://assinada/b" },
    { ...produtoAtivo, id: "c", codigo: "24519876543210987", nome: "Produto C", origem: "whatsapp", fotos: [], capa_url: null },
  ];
  type Enviar = React.ComponentProps<typeof ProductPickerDialog>["onSendProduct"];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.get.mockImplementation(async () => ({ data: catalogo, meta: { has_more: false } }));
  });
  afterEach(() => cleanup());

  async function abrir(props: { onSendProduct?: Enviar; aceitaImagem?: boolean; onOpenChange?: (v: boolean) => void } = {}) {
    const onSendProduct = props.onSendProduct ?? envioQueDaCerto();
    const onOpenChange = props.onOpenChange ?? vi.fn();
    render(
      <ProductPickerDialog
        open
        onOpenChange={onOpenChange}
        onInsertText={vi.fn()}
        onSendProduct={onSendProduct}
        aceitaImagem={props.aceitaImagem}
      />,
    );
    await screen.findByText("Produto A");
    return { onSendProduct, onOpenChange };
  }
  const item = (nome: string) =>
    screen.getAllByRole("button", { name: new RegExp(nome) }).find((b) => b.hasAttribute("aria-pressed"))!;
  const botao = (nome: string) => screen.getByRole("button", { name: nome }) as HTMLButtonElement;
  const clicarEEsperar = async (nome: string) => {
    await act(async () => {
      fireEvent.click(botao(nome));
    });
  };

  it("mostra a miniatura da capa e pede ao servidor só os ativos, com a capa", async () => {
    await abrir();
    expect(item("Produto A").querySelector("img")?.getAttribute("src")).toBe("https://assinada/a");
    expect(item("Produto C").querySelector("img")).toBeNull();
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/products?pagina=1&ativos=1&capa=1");
  });

  it("um produto: escolhe entre a capa e todas as fotos", async () => {
    const { onSendProduct, onOpenChange } = await abrir();
    fireEvent.click(item("Produto A"));
    expect(botao("Só a capa").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(botao("Todas as fotos (3)"));
    await clicarEEsperar("Enviar no chat");
    expect(onSendProduct).toHaveBeenCalledWith({ envio: { product_ids: ["a"], quantidade: 1, fotos: "todas" } });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("vários: conta, manda a capa de cada um e esconde o que só vale para um", async () => {
    const { onSendProduct } = await abrir();
    fireEvent.click(item("Produto B"));
    fireEvent.click(item("Produto A"));
    expect(screen.getByText("2 produtos escolhidos")).toBeTruthy();
    expect(screen.queryByLabelText("Quantidade")).toBeNull();
    expect(botao("Inserir no campo").disabled).toBe(true);
    await clicarEEsperar("Enviar no chat");
    expect(onSendProduct).toHaveBeenCalledWith({ envio: { product_ids: ["b", "a"], fotos: "capa" } });
  });

  it("produto sem foto avisa que vai só o texto; o código do WhatsApp não aparece", async () => {
    await abrir();
    fireEvent.click(item("Produto C"));
    expect(screen.getByText("Este produto não tem foto: vai só o texto.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("24519876543210987");
  });

  it("canal sem imagem: avisa, não oferece fotos e pede só texto", async () => {
    const { onSendProduct } = await abrir({ aceitaImagem: false });
    fireEvent.click(item("Produto A"));
    expect(screen.getByText("Este canal não aceita foto: vai só o texto.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Só a capa" })).toBeNull();
    await clicarEEsperar("Enviar no chat");
    expect(onSendProduct).toHaveBeenCalledWith({ envio: { product_ids: ["a"], quantidade: 1, fotos: "nenhuma" } });
  });

  it("clique duplo em Enviar faz um pedido só", async () => {
    const { onSendProduct } = await abrir();
    fireEvent.click(item("Produto A"));
    await act(async () => {
      fireEvent.click(botao("Enviar no chat"));
      fireEvent.click(botao("Enviar no chat"));
    });
    expect(onSendProduct).toHaveBeenCalledTimes(1);
  });

  it("falha no meio: mostra o que saiu e a nova tentativa leva só o que não saiu", async () => {
    const resultado = tudoSaiu(["a", "b", "c"]);
    Object.assign(resultado.produtos[1]!, { situacao: "parcial", motivo: "falha" });
    Object.assign(resultado.produtos[2]!, { situacao: "nao_enviado", motivo: "interrompido" });
    const onSendProduct = vi.fn<Enviar>().mockResolvedValueOnce(resultado as never).mockResolvedValueOnce(tudoSaiu(["c"]) as never);
    const { onOpenChange } = await abrir({ onSendProduct });
    for (const nome of ["Produto A", "Produto B", "Produto C"]) fireEvent.click(item(nome));
    await clicarEEsperar("Enviar no chat");

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByText("Nem tudo foi enviado")).toBeTruthy();
    expect(screen.getByText(/Enviado em parte/)).toBeTruthy();
    await clicarEEsperar("Enviar os que faltam");
    expect(onSendProduct.mock.calls[1]![0].envio.product_ids).toEqual(["c"]);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("sem confirmação do canal: manda conferir, não culpa o canal e fica fora da nova tentativa", async () => {
    const resultado = tudoSaiu(["a", "b"]);
    Object.assign(resultado.produtos[0]!, { situacao: "incerto", motivo: "falha" });
    Object.assign(resultado.produtos[1]!, { situacao: "nao_enviado", motivo: "interrompido" });
    const onSendProduct = vi.fn<Enviar>().mockResolvedValueOnce(resultado as never).mockResolvedValueOnce(tudoSaiu(["b"]) as never);
    await abrir({ onSendProduct });
    for (const nome of ["Produto A", "Produto B"]) fireEvent.click(item(nome));
    await clicarEEsperar("Enviar no chat");
    expect(screen.getByText(/Pode ter chegado ao cliente/)).toBeTruthy();
    expect(screen.queryByText(/canal recusou/)).toBeNull();
    await clicarEEsperar("Enviar os que faltam");
    expect(onSendProduct.mock.calls[1]![0].envio.product_ids).toEqual(["b"]);
  });

  it("tudo saiu mas faltou foto: avisa e não oferece mandar de novo", async () => {
    const resultado = tudoSaiu(["a"]);
    Object.assign(resultado.produtos[0]!, { fotos_previstas: 3, fotos_enviadas: 1 });
    await abrir({ onSendProduct: vi.fn(async () => resultado as never) });
    fireEvent.click(item("Produto A"));
    await clicarEEsperar("Enviar no chat");
    expect(screen.getByText("Enviado, mas faltou foto")).toBeTruthy();
    expect(screen.getByText(/saíram 1 de 3/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enviar os que faltam" })).toBeNull();
  });

  it("pedido que falhou inteiro mantém a escolha para tentar de novo", async () => {
    const { onOpenChange } = await abrir({ onSendProduct: vi.fn(async () => null) });
    fireEvent.click(item("Produto A"));
    await clicarEEsperar("Enviar no chat");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(item("Produto A").getAttribute("aria-pressed")).toBe("true");
  });

  it("carrega a página seguinte sem perder a escolha nem repetir produto", async () => {
    mocks.get.mockImplementation(async (url: string) =>
      url.includes("pagina=2")
        ? { data: [catalogo[1], catalogo[2]], meta: { has_more: false } }
        : { data: catalogo.slice(0, 2), meta: { has_more: true } },
    );
    await abrir();
    expect(screen.queryByText("Produto C")).toBeNull();
    fireEvent.click(item("Produto A"));
    await clicarEEsperar("Carregar mais");
    expect(await screen.findByText("Produto C")).toBeTruthy();
    expect(screen.getAllByText("Produto B")).toHaveLength(1);
    expect(item("Produto A").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();
  });
});
