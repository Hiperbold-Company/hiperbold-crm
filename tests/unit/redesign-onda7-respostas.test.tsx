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
});
