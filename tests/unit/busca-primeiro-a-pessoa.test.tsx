import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { listConversationsHandler } from "@/app/api/v1/conversations/_handler";
import { conversaDeExemplo } from "@/components/inbox/__fixtures__/conversa";
import type { ConversationsFilters } from "@/hooks/inbox/useConversationsRealtime";
import { partesDoNome } from "@/lib/inbox/destaque-do-nome";
import { listConversationsQuerySchema } from "@/lib/schemas";

vi.mock("@/hooks/channels/useChannelSessions", () => ({ useChannelSessions: () => ({ data: [] }) }));
vi.mock("@/hooks/ai/useAutomaticoAtivo", () => ({ useAutomaticoAtivo: () => ({ data: false }) }));

const { ConversationList } = await import("@/components/inbox/ConversationList");

/**
 * A BUSCA MOSTRA PRIMEIRO A PESSOA.
 *
 * Numa lista só, ordenada pela última mensagem, a conversa em que alguém CITOU
 * "Mariana" vinha acima da conversa da própria Mariana.
 */
const ORG = "11111111-1111-4111-8111-111111111111";
const MARIANA = "22222222-2222-4222-8222-222222222222";
const CONVERSA_COM_CITACAO = "33333333-3333-4333-8333-333333333333";

type Pedido = { metodo: string; args: unknown[] };

function clienteFalso(contatos: string[], total: number) {
  const pedidos: Pedido[] = [];
  const rpcs: string[] = [];
  const tabela = (nome: string) => {
    const proxy: Record<string, unknown> = new Proxy(
      {},
      {
        get(_a, prop) {
          if (prop === "then") {
            const data =
              nome === "contacts"
                ? contatos.map((id) => ({ id }))
                : nome === "messages"
                  ? [
                      {
                        id: "44444444-4444-4444-8444-444444444444",
                        conversation_id: CONVERSA_COM_CITACAO,
                        body: "falei com a mariana ontem",
                        sent_at: "2026-12-01T10:00:00Z",
                        created_at: "2026-12-01T10:00:00Z",
                      },
                    ]
                  : [];
            return (ok: (v: unknown) => unknown) => ok({ data, error: null, count: total });
          }
          return (...args: unknown[]) => {
            if (nome === "conversations") pedidos.push({ metodo: String(prop), args });
            return proxy;
          };
        },
      },
    );
    return proxy;
  };
  return {
    pedidos,
    rpcs,
    client: {
      rpc(nome: string) {
        rpcs.push(nome);
        return Promise.resolve({
          data:
            nome === "fn_mensagens_da_busca"
              ? [{ message_id: "44444444-4444-4444-8444-444444444444" }]
              : contatos.map((id) => ({ contact_id: id })),
          error: null,
        });
      },
      from: tabela,
    },
  };
}

async function buscar(busca_em: "contato" | "mensagem", contatos: string[], total = 7) {
  const falso = clienteFalso(contatos, total);
  const resultado = await listConversationsHandler(
    falso.client as never,
    { organization_id: ORG, requestId: "r", actor: { type: "user", id: MARIANA } } as never,
    listConversationsQuerySchema.parse({ search: "mariana", busca_em, limit: 10 }),
  );
  return { ...falso, resultado };
}

describe("a rota separa quem CASOU de quem CITOU", () => {
  it("contato: só as conversas do contato, com o total, sem ler o texto das mensagens", async () => {
    const { pedidos, rpcs, resultado } = await buscar("contato", [MARIANA]);
    expect(pedidos).toContainEqual({ metodo: "in", args: ["contact_id", [MARIANA]] });
    expect(JSON.stringify(pedidos)).not.toContain("last_message_preview.ilike");
    expect(rpcs).not.toContain("fn_mensagens_da_busca");
    expect(resultado.total).toBe(7);
    // A régua de sempre continua no mesmo WHERE.
    expect(pedidos).toContainEqual({ metodo: "eq", args: ["organization_id", ORG] });
  });

  it("contato: sem ninguém com esse nome, o bloco é vazio e não vira a lista inteira", async () => {
    const { resultado } = await buscar("contato", []);
    expect(resultado).toMatchObject({ conversations: [], has_more: false, total: 0 });
  });

  it("mensagem: traz quem citou e deixa de fora a conversa que já está em Contatos", async () => {
    const { pedidos } = await buscar("mensagem", [MARIANA]);
    const or = String(pedidos.find((p) => p.metodo === "or")?.args[0]);
    expect(or).toContain(`id.in.(${CONVERSA_COM_CITACAO})`);
    expect(or).toContain("last_message_preview.ilike.*mariana*");
    expect(or).toContain(`contact_id.not.in.(${MARIANA})`);
    // Conversa sem contato casado não some por causa do `not in`.
    expect(or).toContain("contact_id.is.null");
  });
});

function consulta(ids: string[], total: number) {
  return {
    data: {
      pages: [
        {
          data: ids.map((id) => ({
            ...conversaDeExemplo.conversation,
            id,
            contacts: { ...conversaDeExemplo.conversation.contacts, name: "Mariana Alves" },
          })),
          meta: { has_more: false, total },
        },
      ],
    },
    isPending: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  } as never;
}
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function montar(contatos: number, mensagens: number) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConversationList
        listQuery={consulta(Array.from({ length: mensagens }, (_, i) => uuid(100 + i)), mensagens)}
        contatosDaBusca={consulta(Array.from({ length: contatos }, (_, i) => uuid(i)), contatos)}
        filters={{ search: "mariana" } as ConversationsFilters}
        selectedId={null}
        onSelect={() => undefined}
      />
    </QueryClientProvider>,
  );
}

describe("a tela mostra Contatos antes de Nas mensagens", () => {
  afterEach(() => cleanup());

  it("os dois blocos com o total, e o contato em primeiro", () => {
    montar(1, 2);
    const contatos = screen.getByTestId("busca-bloco-contatos");
    const mensagens = screen.getByTestId("busca-bloco-mensagens");
    expect(contatos).toHaveTextContent("Contatos · 1");
    expect(mensagens).toHaveTextContent("Nas mensagens · 2");
    expect(contatos.compareDocumentPosition(mensagens) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("mais de cinco contatos: mostra cinco e o resto sob pedido", () => {
    montar(7, 0);
    const linhas = () => screen.getAllByText("Mariana").length;
    expect(linhas()).toBe(5);
    fireEvent.click(screen.getByTestId("busca-ver-todos-os-contatos"));
    expect(linhas()).toBe(7);
  });

  it("nada em nenhum dos dois: diz o termo procurado", () => {
    montar(0, 0);
    expect(screen.getByTestId("busca-sem-resultado")).toHaveTextContent("mariana");
  });
});

describe("o destaque do nome", () => {
  it("ignora acento e maiúscula, e devolve o nome como foi escrito", () => {
    expect(partesDoNome("Andréia Souza", "andreia")).toEqual([
      { texto: "Andréia", casa: true },
      { texto: " Souza", casa: false },
    ]);
  });
  it("sem casamento no nome (casou o telefone), nada é marcado", () => {
    expect(partesDoNome("Andréia", "9988")).toEqual([{ texto: "Andréia", casa: false }]);
  });
});
