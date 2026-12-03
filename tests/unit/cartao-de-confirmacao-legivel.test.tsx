/**
 * O CARTÃO DE CONFIRMAÇÃO LEGÍVEL (IA › Sugestões): os argumentos das ferramentas novas do agente
 * (tarefas, encerrar conversa, editar ficha) saem com rótulo e valor que a equipe entende.
 *
 * Servidor: `resolverRotulosDosIds` sobre um banco falso que APLICA o filtro de organização — a
 * tarefa de outra organização não resolve, e a tela mostra só o id. Tela: os dois visuais do cartão
 * (chave do redesign ligada e desligada) renderizados de verdade.
 *
 * ─── SABOTAGEM ─────────────────────────────────────────────────────────────
 * - Tirar o `.eq("organization_id", …)` da leitura das tarefas: o caso de outra organização ganha
 *   título e prazo.
 * - Formatar o prazo da tarefa sem o fuso da organização: "10:00" vira "13:00".
 * - Formatar `due_at` por `new Date(valor)`: o dia/hora deslocam pelo fuso do processo.
 * - Duplicar a lista de motivos no cartão: o teste de identidade com a da ferramenta cai.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { ArgumentosDaFerramenta, ArgumentosLegiveis } from "@/app/app/ai/proposals/_components/ProposalsList";
import { itensDosArgumentos, prazoLegivel } from "@/lib/ai/confirmacao/argumentos-legiveis";
import { resolverRotulosDosIds, rotuloDaTarefa, rotulosDaLinha } from "@/lib/ai/confirmacao/rotulos";
import {
  MOTIVOS_DE_FECHAMENTO,
  ROTULO_DO_MOTIVO_DE_FECHAMENTO,
} from "@/lib/ai/motivos-de-fechamento";
import * as ferramentaDeFechar from "@/lib/mcp/tools/fechar-conversa";

const ORG = "11111111-1111-4111-8111-111111111111";
const ORG_B = "55555555-5555-4555-8555-555555555555";
const TAREFA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TAREFA_DE_OUTRA_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const t = (s: string) => s;

type Linha = Record<string, unknown>;

/** Banco falso que aplica `eq` e `in` (o filtro de organização é o que está em teste). */
function bancoFalso(tabelas: Record<string, Linha[]>) {
  return {
    from(tabela: string) {
      let linhas = [...(tabelas[tabela] ?? [])];
      const cadeia: Record<string, unknown> = {
        select: () => cadeia,
        order: () => cadeia,
        eq: (c: string, v: unknown) => {
          linhas = linhas.filter((l) => l[c] === v);
          return cadeia;
        },
        in: (c: string, vs: unknown[]) => {
          linhas = linhas.filter((l) => vs.includes(l[c]));
          return cadeia;
        },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: linhas, error: null }).then(ok),
      };
      return cadeia;
    },
  } as never;
}

afterEach(() => cleanup());

describe("servidor: tarefa e campo personalizado resolvidos na organização da sessão", () => {
  const tabelas = {
    crm_tasks: [
      // 13:00 UTC = 10:00 em São Paulo.
      { id: TAREFA, organization_id: ORG, title: "Ligar para Fulano", due_date: "2026-12-03T13:00:00+00:00" },
      { id: TAREFA_DE_OUTRA_ORG, organization_id: ORG_B, title: "Segredo da outra empresa", due_date: "2026-12-04T13:00:00+00:00" },
    ],
    custom_field_definitions: [
      { organization_id: ORG, key: "profissao", label: "Profissão", type: "text", entidade: "contato", publico: true, config: {} },
      { organization_id: ORG, key: "renda", label: "Renda (restrito)", type: "text", entidade: "contato", publico: false, config: {} },
      { organization_id: ORG_B, key: "cidade", label: "Cidade da outra", type: "text", entidade: "contato", publico: true, config: {} },
    ],
  };

  it("task_id vira título + prazo no fuso da organização; o de outra organização não resolve", async () => {
    const args = [{ task_id: TAREFA }, { task_id: TAREFA_DE_OUTRA_ORG }];
    const rotulos = await resolverRotulosDosIds(bancoFalso(tabelas), ORG, args, { fuso: "America/Sao_Paulo", idioma: "pt-BR" });
    expect(rotulosDaLinha(args[0]!, rotulos)).toEqual({ task_id: "Ligar para Fulano (prazo 03/12, 10:00)" });
    expect(rotulosDaLinha(args[1]!, rotulos)).toEqual({});
    expect(JSON.stringify([...rotulos.values()])).not.toContain("Segredo");
  });

  it("tarefa sem prazo mostra só o título; o fuso muda a hora", () => {
    expect(rotuloDaTarefa("Enviar proposta", null, "America/Sao_Paulo", "pt-BR")).toBe("Enviar proposta");
    expect(rotuloDaTarefa("X", "2026-12-03T13:00:00Z", "UTC", "pt-BR")).toBe("X (prazo 03/12, 13:00)");
  });

  it("campos: rótulo do campo de contato visível da organização, sob campos.<chave>", async () => {
    const args = [{ campos: { email: "a@b.com", Profissao: "Médica", renda: "10", cidade: "Recife" } }];
    const rotulos = await resolverRotulosDosIds(bancoFalso(tabelas), ORG, args);
    expect(rotulosDaLinha(args[0]!, rotulos)).toEqual({ "campos.profissao": "Profissão" });
  });
});

describe("derivador dos itens (os dois visuais)", () => {
  it("task_id: rótulo Tarefa, valor legível e o id embaixo; sem rótulo, só o id", () => {
    const [resolvido] = itensDosArgumentos({ task_id: TAREFA }, { task_id: "Ligar para Fulano (prazo 03/12, 10:00)" }, t, "pt-BR");
    expect(resolvido).toMatchObject({ rotulo: "Tarefa", valor: "Ligar para Fulano (prazo 03/12, 10:00)", detalhe: TAREFA });
    const [cru] = itensDosArgumentos({ task_id: TAREFA_DE_OUTRA_ORG }, {}, t, "pt-BR");
    expect(cru).toMatchObject({ rotulo: "Tarefa", valor: TAREFA_DE_OUTRA_ORG, detalhe: null });
  });

  it("motivo usa a MESMA lista da ferramenta, com o rótulo; código fora da lista sai cru", () => {
    expect(ferramentaDeFechar.MOTIVOS_DE_FECHAMENTO).toBe(MOTIVOS_DE_FECHAMENTO);
    for (const m of MOTIVOS_DE_FECHAMENTO) {
      const [item] = itensDosArgumentos({ motivo: m }, {}, t, "pt-BR");
      expect(item).toMatchObject({ rotulo: "Motivo", valor: ROTULO_DO_MOTIVO_DE_FECHAMENTO[m], detalhe: m });
    }
    expect(itensDosArgumentos({ motivo: "inventado" }, {}, t, "pt-BR")[0]).toMatchObject({ valor: "inventado", detalhe: null });
  });

  it("a ferramenta continua validando a mesma lista fechada", () => {
    const schema = ferramentaDeFechar.crmCloseConversation.inputSchema.motivo;
    for (const m of MOTIVOS_DE_FECHAMENTO) expect(schema.safeParse(m).success).toBe(true);
    expect(schema.safeParse("o cliente disse que...").success).toBe(false);
  });

  it("due_at → Prazo com data e hora pelos pedaços (só a data vence às 09:00); description → Descrição", () => {
    const itens = itensDosArgumentos({ title: "Ligar", description: "Confirmar orçamento", due_at: "2026-12-03T10:00" }, {}, t, "pt-BR");
    expect(itens.map((i) => [i.rotulo, i.valor])).toEqual([
      ["Título", "Ligar"],
      ["Descrição", "Confirmar orçamento"],
      ["Prazo", prazoLegivel("2026-12-03T10:00", "pt-BR")],
    ]);
    expect(prazoLegivel("2026-12-03T10:00", "pt-BR")).toMatch(/^03\/12\/2026,? 10:00$/);
    expect(prazoLegivel("2026-12-03", "pt-BR")).toMatch(/^03\/12\/2026,? 09:00$/);
    expect(prazoLegivel("amanhã", "pt-BR")).toBe("amanhã");
  });

  it("campos → um item por campo: E-mail, Nome e o rótulo do campo personalizado", () => {
    const itens = itensDosArgumentos(
      { campos: { email: "maria@x.com", name: "Maria Lima", profissao: "Médica", sem_rotulo: 3 } },
      { "campos.profissao": "Profissão" },
      t,
      "pt-BR",
    );
    expect(itens.map((i) => `${i.rotulo}: ${i.valor}`)).toEqual([
      "E-mail: maria@x.com",
      "Nome: Maria Lima",
      "Profissão: Médica",
      "sem_rotulo: 3",
    ]);
  });
});

describe("os dois visuais do cartão renderizam o mesmo conteúdo", () => {
  const args = {
    task_id: TAREFA,
    motivo: "resolvido",
    due_at: "2026-12-03T10:00",
    campos: { email: "maria@x.com" },
  };
  const rotulos = { task_id: "Ligar para Fulano (prazo 03/12, 10:00)" };

  for (const [nome, Componente] of [
    ["chave desligada", ArgumentosDaFerramenta],
    ["chave ligada (v2)", ArgumentosLegiveis],
  ] as const) {
    it(nome, () => {
      render(<Componente args={args} rotulos={rotulos} />);
      expect(screen.getByText("Tarefa")).toBeInTheDocument();
      expect(screen.getByText("Ligar para Fulano (prazo 03/12, 10:00)")).toBeInTheDocument();
      expect(screen.getByText(TAREFA)).toHaveClass("font-mono");
      expect(screen.getByText("Assunto resolvido")).toBeInTheDocument();
      expect(screen.getByText("Prazo")).toBeInTheDocument();
      expect(screen.getByText("E-mail")).toBeInTheDocument();
      expect(screen.getByText("maria@x.com")).toBeInTheDocument();
      // Nada de JSON cru do mapa de campos.
      expect(screen.queryByText(/\{"email"/)).toBeNull();
    });
  }
});
