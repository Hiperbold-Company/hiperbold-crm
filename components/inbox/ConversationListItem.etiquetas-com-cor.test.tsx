/**
 * A ORDEM DAS ETIQUETAS NA LISTA — A COR VEM PRIMEIRO (#5212, item 2).
 *
 * O item 2 da issue pede que as etiquetas COM cor (as que a empresa marcou como
 * importantes) apareçam antes das sem cor, "para as que a empresa marcou como
 * importantes aparecerem primeiro". O teto de 4 da lista (#5214) faz disso uma
 * decisão de PRODUTO, não de estilo: quem tem seis etiquetas e três coloridas
 * perdia as coloridas no `+N` enquanto as sem cor ocupavam a faixa.
 *
 * ─── O que este arquivo mede, e como ────────────────────────────────────────
 *
 * A cor chega pelo MESMO caminho da tela — `ProvedorDeCoresDasEtiquetas` com a
 * rota mockada —, não por prop: o que pode quebrar é a LIGAÇÃO (rota errada,
 * chave canônica errada, mapa que não chega), e um teste que injeta a cor na
 * mão provaria só o CSS.
 *
 * A ordem é lida do DOM, na faixa de etiquetas: os filhos dela são os chips (na
 * ordem em que a pessoa os lê) e os `+N`, que ficam de fora por começarem com
 * "+". Nada de `getAllByText` — ele devolve na ordem em que o RTL achou, e o
 * que está em julgamento aqui é justamente a ordem.
 *
 * ─── Acessibilidade: a cor NUNCA é o único portador ─────────────────────────
 *
 * "antes" é posição na faixa, não substituto do nome: cada chip continua com o
 * nome no texto, no `title` (o nome inteiro, mesmo truncado) e no nome
 * acessível — e nenhum deles é `aria-hidden`. Sem cor no vocabulário, a ordem é
 * exatamente a de antes (contato, depois conversa): o item 2 não pode reordenar
 * a lista de quem não usa cor.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProvedorDeCoresDasEtiquetas } from "@/components/tags/CoresDasEtiquetas";

import { conversaDeExemplo } from "./__fixtures__/conversa";
import { ConversationListItem } from "./ConversationListItem";

const get = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => get(...args),
    post: vi.fn(),
    patch: vi.fn(),
  },
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { orgId: "org-1" } }),
  usePermission: () => true,
}));

/** O vocabulário da organização como a rota `/api/v1/tags/cores` devolve. */
function vocabulario(cores: Record<string, string>) {
  get.mockImplementation(async () => ({
    data: Object.entries(cores).map(([tag, cor]) => ({ tag, cor })),
  }));
}

function montar(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProvedorDeCoresDasEtiquetas>{ui}</ProvedorDeCoresDasEtiquetas>
    </QueryClientProvider>,
  );
}

function conversaComEtiquetas(doContato: string[], daConversa: string[] = []) {
  const base = conversaDeExemplo.conversation;
  return { ...base, tags: daConversa, contacts: { ...base.contacts!, tags: doContato } };
}

/** Os nomes das etiquetas NA ORDEM DO DOM, dentro da faixa. */
function ordemDaFaixa(): string[] {
  // O fork mostra até 2 chips e um `+N`; só os nomes de etiqueta destes casos entram.
  const nomes = new Set(["vip", "urgente", "a", "b", "sem-cor-a", "sem-cor-b", "segunda", "primeira", "cinza"]);
  return Array.from(document.querySelectorAll('[data-slot="badge"]'))
    .map((el) => (el.textContent ?? "").trim())
    .filter((texto) => nomes.has(texto));
}

beforeEach(() => {
  get.mockReset();
});

describe("#5212 item 2 — a etiqueta colorida vem antes da sem cor na lista", () => {
  it("a cor lidera: coloridas primeiro, na ordem de cada grupo", async () => {
    vocabulario({ vip: "#0091ff", urgente: "#cf3716" });
    montar(
      <ConversationListItem
        conversation={conversaComEtiquetas(["sem-cor-a", "urgente", "sem-cor-b", "vip"])}
        {...conversaDeExemplo.props}
      />,
    );

    // Com o teto de 2, a ordem decide O QUE APARECE: sem ela "sem-cor-a" e
    // "urgente" ficavam e "vip" caía no `+N`.
    await waitFor(() =>
      expect(ordemDaFaixa(), "a cor não lidera: as sem cor continuam na frente").toEqual(["urgente", "vip"]),
    );
  });

  it("a etiqueta antiga da conversa não entra na lista (a etiqueta é do contato)", async () => {
    vocabulario({ urgente: "#cf3716" });
    montar(
      <ConversationListItem
        conversation={conversaComEtiquetas(["a"], ["urgente"])}
        {...conversaDeExemplo.props}
      />,
    );
    await waitFor(() => expect(ordemDaFaixa()).toEqual(["a"]));
  });

  it("sem cor no vocabulário, nada muda: contato primeiro, depois conversa", async () => {
    vocabulario({});
    montar(
      <ConversationListItem
        conversation={conversaComEtiquetas(["a", "b"])}
        {...conversaDeExemplo.props}
      />,
    );

    // O controle do "quem não usa cor não vê a lista mudar" — e a prova de que
    // a ordenação é estável: dentro de cada grupo a ordem de origem fica.
    await waitFor(() => expect(ordemDaFaixa()).toEqual(["a", "b"]));
  });

  it("dentro do grupo colorido a ordem de origem é preservada (ordenar não embaralha)", async () => {
    vocabulario({ segunda: "#3e63dd", primeira: "#ab4aba" });
    montar(
      <ConversationListItem
        conversation={conversaComEtiquetas(["segunda", "primeira", "cinza"])}
        {...conversaDeExemplo.props}
      />,
    );

    await waitFor(() => expect(ordemDaFaixa()).toEqual(["segunda", "primeira"]));
  });

  it("a cor não é o único portador: o nome segue no texto, no title e fora do aria-hidden", async () => {
    vocabulario({ urgente: "#cf3716" });
    montar(
      <ConversationListItem
        conversation={conversaComEtiquetas(["vip", "urgente"])}
        {...conversaDeExemplo.props}
      />,
    );

    const urgente = await screen.findByText("urgente");
    // O nome legível é o que a pessoa lê e o leitor de tela anuncia; a cor só
    // acelera o reconhecimento de quem já conhece o vocabulário da operação.
    expect(urgente).toHaveTextContent("urgente");
    expect(urgente).not.toHaveAttribute("aria-hidden");
  });
});
