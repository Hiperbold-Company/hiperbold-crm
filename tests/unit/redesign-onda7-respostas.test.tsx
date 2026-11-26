/**
 * ONDA 7 DO REDESIGN — Respostas rápidas (/app/templates) igual ao protótipo v49.
 *
 * Retratos da chave DESLIGADA, escritos ANTES da onda 7 contra o código de
 * sempre (lista plana, agrupada, vazia e o diálogo em criar e editar). O
 * diálogo sai por portal: o retrato dele mede `document.body`, não o container.
 * Com a chave desligada, o HTML tem de ser o mesmo, byte a byte.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let busca = "";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(busca),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/app/templates",
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

type Tpl = {
  id: string;
  title: string;
  body: string;
  shortcut: string | null;
  owner_user_id: string | null;
  grupo_id?: string | null;
  midias?: Array<{ storage_path: string; media_mime: string; media_size_bytes: number }>;
};
let TEMPLATES: Tpl[] = [];
let GRUPOS: Array<{ id: string; name: string; ordem?: number }> = [];
const moverMutate = vi.fn();
const moverGrupoMutate = vi.fn();

vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  CHAVE_DOS_TEMPLATES: ["message-templates"],
  CHAVE_DOS_GRUPOS: ["message-template-groups"],
  useMoverTemplate: () => ({ mutate: moverMutate, mutateAsync: vi.fn(), isPending: false }),
  useMoverGrupo: () => ({ mutate: moverGrupoMutate, mutateAsync: vi.fn(), isPending: false }),
  useGruposDeRespostas: () => ({ data: GRUPOS }),
  useMessageTemplates: () => ({ data: TEMPLATES, isLoading: false }),
}));

import { TemplatesClient } from "@/app/app/templates/_components/TemplatesClient";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { filtrarRespostas, soltarNaSecao } from "@/lib/redesign/respostas";

const BASE: Tpl[] = [
  { id: "1", title: "Boas-vindas", body: "Oi {{primeiro_nome}}, tudo bem?", shortcut: "oi", owner_user_id: "u1", grupo_id: "g1" },
  { id: "2", title: "Valores do plano anual", body: "O plano anual sai por R$ 4.680.", shortcut: "preco", owner_user_id: "u1", grupo_id: "g2" },
  { id: "3", title: "Política de troca", body: "Trocas em até 7 dias.", shortcut: null, owner_user_id: null, grupo_id: null },
  {
    id: "4",
    title: "Áudio de boas-vindas",
    body: "",
    shortcut: null,
    owner_user_id: null,
    grupo_id: "g1",
    midias: [{ storage_path: "org/templates/4/a.ogg", media_mime: "audio/ogg", media_size_bytes: 10 }],
  },
];
const GRUPOS_BASE = [
  { id: "g1", name: "Boas-vindas", ordem: 1 },
  { id: "g2", name: "Preço", ordem: 2 },
];

function Envoltorio({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

function tela(ligado: boolean | null, props: { canShare?: boolean; currentUserId?: string } = {}) {
  const ui = <TemplatesClient canShare={props.canShare ?? true} currentUserId={props.currentUserId ?? "u1"} />;
  return render(
    <Envoltorio>{ligado === null ? ui : <ProvedorDoRedesign ligado={ligado}>{ui}</ProvedorDoRedesign>}</Envoltorio>,
  );
}

beforeEach(() => {
  busca = "";
  TEMPLATES = BASE.map((t) => ({ ...t }));
  GRUPOS = GRUPOS_BASE.map((g) => ({ ...g }));
  moverMutate.mockReset();
  moverGrupoMutate.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ data: { id: "1", midias: [] } }), { status: 200 })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("onda 7 — Respostas rápidas, retrato da chave DESLIGADA", () => {
  it("lista plana (sem grupo)", () => {
    GRUPOS = [];
    const { container } = tela(false);
    expect(container.innerHTML).toContain("Boas-vindas");
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("lista agrupada", () => {
    const { container } = tela(false);
    expect(container.innerHTML).toContain("Preço");
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("lista vazia", () => {
    TEMPLATES = [];
    GRUPOS = [];
    const { container } = tela(false);
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("diálogo de criar aberto", () => {
    tela(false);
    fireEvent.click(screen.getByRole("button", { name: /nova resposta rápida/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(document.body.innerHTML).toMatchSnapshot();
  });

  it("diálogo de editar aberto pelo link ?modelo=", () => {
    busca = "modelo=2";
    tela(false);
    expect(screen.getByDisplayValue("Valores do plano anual")).toBeInTheDocument();
    expect(document.body.innerHTML).toMatchSnapshot();
  });

  it("desligado não ganha marca nenhuma desta onda", () => {
    const { container } = tela(false);
    expect(container.innerHTML).not.toContain("data-rd-respostas");
  });

  it("sem provedor é o mesmo HTML que desligado (ids do useId normalizados)", () => {
    // Os ids `_r_N_` do React (arrasto, Radix) crescem a cada render no
    // arquivo: por isso os retratos acima dependem da ordem dos casos, e esta
    // comparação os normaliza.
    const norm = (html: string) => html.replace(/_r_[0-9a-z]+_/g, "_r_X_");
    const a = norm(tela(null).container.innerHTML);
    cleanup();
    const b = norm(tela(false).container.innerHTML);
    expect(b).toBe(a);
  });
});

/* ── Chave LIGADA: as peças do protótipo v49 ──────────────────────────────── */

function chamadas(metodo: string) {
  const f = fetch as unknown as ReturnType<typeof vi.fn>;
  return f.mock.calls
    .filter(([, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === metodo)
    .map(([url, init]) => ({ url: String(url), body: JSON.parse(String((init as RequestInit).body ?? "null")) }));
}

describe("onda 7 — Respostas rápidas com a chave LIGADA", () => {
  it("cabeçalho com botão único, aviso do /, abas com contagem, busca e pastas", () => {
    const { container } = tela(true);
    expect(screen.getByRole("heading", { level: 1, name: "Respostas rápidas" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /nova resposta/i })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /novo grupo/i })).toBeNull();
    expect(screen.getByRole("note").textContent).toContain("Na conversa, digite / para usar uma resposta rápida.");
    expect(screen.getByRole("button", { name: /Minhas\s*2/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Da equipe\s*2/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("searchbox", { name: "Buscar resposta" })).toBeInTheDocument();
    const pastas = Array.from(container.querySelectorAll('[data-rd-respostas="pasta"]')).map((b) => b.textContent);
    expect(pastas).toEqual(["Todas", "Boas-vindas", "Preço", "Sem pasta"]);
  });

  it("item mostra atalho com barra, título, prévia e pasta; a primeira abre no editor", () => {
    const { container } = tela(true);
    const itens = container.querySelectorAll('[data-rd-respostas="item"]');
    expect(itens).toHaveLength(2);
    const primeiro = itens[0] as HTMLElement;
    expect(within(primeiro).getByText("/oi")).toBeInTheDocument();
    expect(within(primeiro).getByText("Oi {{primeiro_nome}}, tudo bem?")).toBeInTheDocument();
    expect(primeiro.querySelector('[data-rd-respostas="selo-pasta"]')?.textContent).toBe("Boas-vindas");
    expect(primeiro).toHaveAttribute("data-aberto", "true");
    expect(screen.getByRole("heading", { level: 2, name: "Editar resposta" })).toBeInTheDocument();
    expect(screen.getByLabelText("Título")).toHaveValue("Boas-vindas");
    expect(screen.getByLabelText("Atalho")).toHaveValue("/oi");
    expect(
      screen.getByText("31 caracteres. As variáveis são trocadas pelo dado real na hora de enviar."),
    ).toBeInTheDocument();
    expect(screen.getByText("Anexo (opcional)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apagar" })).toBeInTheDocument();
  });

  it("Da equipe mostra o selo Compartilhada; agent vê só leitura", () => {
    const { container } = tela(true, { canShare: false });
    fireEvent.click(screen.getByRole("button", { name: /Da equipe/ }));
    const itens = container.querySelectorAll('[data-rd-respostas="item"]');
    expect(itens).toHaveLength(2);
    expect(within(itens[0] as HTMLElement).getByText("Compartilhada")).toBeInTheDocument();
    fireEvent.click(within(itens[0] as HTMLElement).getByRole("button"));
    expect(screen.getByRole("heading", { level: 2, name: "Resposta da equipe" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Título")).toBeNull();
    expect(screen.queryByRole("button", { name: "Apagar" })).toBeNull();
  });

  it("busca e chip de pasta filtram; lista vazia oferece limpar", () => {
    const { container } = tela(true);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "plano" } });
    expect(container.querySelectorAll('[data-rd-respostas="item"]')).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Boas-vindas", pressed: false }));
    expect(screen.getByText("Nada encontrado")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Limpar busca e pasta" }));
    expect(container.querySelectorAll('[data-rd-respostas="item"]')).toHaveLength(2);
  });

  it("Inserir: Nome do cliente põe {{primeiro_nome}} no texto", () => {
    tela(true);
    const texto = screen.getByLabelText("Texto da resposta") as HTMLTextAreaElement;
    fireEvent.change(texto, { target: { value: "Olá " } });
    texto.setSelectionRange(4, 4);
    fireEvent.click(screen.getByRole("button", { name: "Nome do cliente" }));
    expect(texto.value).toBe("Olá {{primeiro_nome}}");
  });

  it("salvar no editor inline grava o atalho SEM a barra", async () => {
    tela(true);
    fireEvent.change(screen.getByLabelText("Atalho"), { target: { value: "/ola" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    });
    const patch = chamadas("PATCH");
    expect(patch).toHaveLength(1);
    expect(patch[0]!.url).toBe("/api/v1/message-templates/1");
    expect(patch[0]!.body).toMatchObject({ title: "Boas-vindas", shortcut: "ola", grupo_id: "g1" });
  });

  it("Nova resposta abre o editor vazio, cria pela mesma rota e sai do modo nova", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ data: { id: "9", title: "Nova", body: "Oi", shortcut: "x", owner_user_id: "u1", midias: [] } }),
            { status: 200 },
          ),
      ),
    );
    tela(true);
    fireEvent.click(screen.getByRole("button", { name: "Nova resposta" }));
    expect(screen.getByRole("heading", { level: 2, name: "Nova resposta" })).toBeInTheDocument();
    expect(screen.getByLabelText("Título")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Nova" } });
    fireEvent.change(screen.getByLabelText("Texto da resposta"), { target: { value: "Oi" } });
    fireEvent.change(screen.getByLabelText("Atalho"), { target: { value: "/x" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    });
    const post = chamadas("POST");
    expect(post).toHaveLength(1);
    expect(post[0]!.url).toBe("/api/v1/message-templates");
    expect(post[0]!.body).toMatchObject({ title: "Nova", body: "Oi", shortcut: "x" });
    // Saiu do modo "nova": o próximo Salvar edita a criada, não cria outra.
    expect(screen.getByRole("heading", { level: 2, name: "Editar resposta" })).toBeInTheDocument();
    expect(screen.getByLabelText("Título")).toHaveValue("Nova");
  });

  it("filtrar a lista não troca a resposta aberta nem apaga o que foi digitado", () => {
    tela(true);
    fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Boas-vindas editada" } });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "plano" } });
    fireEvent.click(screen.getByRole("button", { name: /Da equipe/ }));
    expect(screen.getByLabelText("Título")).toHaveValue("Boas-vindas editada");
    expect(screen.getByRole("heading", { level: 2, name: "Editar resposta" })).toBeInTheDocument();
  });

  it("?modelo= escolhe o item e a aba dele", () => {
    busca = "modelo=3";
    tela(true);
    expect(screen.getByRole("button", { name: /Da equipe/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Título")).toHaveValue("Política de troca");
  });

  it("gerente alcança as ações de pasta pelo Mais ações; agent não vê", () => {
    tela(true);
    expect(screen.getByRole("button", { name: "Mais ações" })).toBeInTheDocument();
    cleanup();
    tela(true, { canShare: false });
    expect(screen.queryByRole("button", { name: "Mais ações" })).toBeNull();
  });
});

describe("onda 7 — regras puras da lista", () => {
  it("filtra por aba, pasta e busca sem acento", () => {
    const base = { eu: "u1", busca: "", gruposConhecidos: new Set(["g1", "g2"]) };
    expect(filtrarRespostas(BASE, { ...base, aba: "minhas", pasta: "todas" }).map((r) => r.id)).toEqual(["1", "2"]);
    expect(filtrarRespostas(BASE, { ...base, aba: "equipe", pasta: "sem" }).map((r) => r.id)).toEqual(["3"]);
    expect(filtrarRespostas(BASE, { ...base, aba: "equipe", pasta: { grupoId: "g1" } }).map((r) => r.id)).toEqual([
      "4",
    ]);
    expect(
      filtrarRespostas(BASE, { ...base, aba: "equipe", pasta: "todas", busca: "POLITICA" }).map((r) => r.id),
    ).toEqual(["3"]);
  });

  it("o arrasto no recorte vira o índice certo na seção inteira", () => {
    // Seção: a b c d e; visíveis (aba): a c e.
    const secao = ["a", "b", "c", "d", "e"];
    const visiveis = ["a", "c", "e"];
    const soltar = (id: string, de: number, para: number) =>
      soltarNaSecao(
        { draggableId: id, source: { droppableId: "s", index: de }, destination: { droppableId: "s", index: para } },
        visiveis,
        secao,
      );
    // "e" para o topo do recorte = antes de "a" (0 na seção).
    expect(soltar("e", 2, 0)).toEqual({
      draggableId: "e",
      source: { droppableId: "s", index: 4 },
      destination: { droppableId: "s", index: 0 },
    });
    // "a" para o fim do recorte = logo depois de "e".
    expect(soltar("a", 0, 2)?.destination?.index).toBe(4);
    // "a" entre "c" e "e" = antes de "e" na seção sem "a" (3).
    expect(soltar("a", 0, 1)?.destination?.index).toBe(3);
    // Soltar no mesmo lugar não move.
    expect(soltar("c", 1, 1)).toBeNull();
  });
});
