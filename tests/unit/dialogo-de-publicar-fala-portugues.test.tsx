/**
 * O DIÁLOGO "PUBLICAR V?" FALA PORTUGUÊS, NÃO JARGÃO DE MANUAL.
 *
 * MEDIDO na tela (issue #1694, item 3): a caixa dizia
 * "A versão atual (nenhuma) será marcada como **superseded**", "**Provider:**
 * openai" e "Prompt: **+65 chars**" — inglês e id cru para o dono da clínica.
 *
 * Este teste guarda as três frases novas E as três que sumiram: o vermelho
 * abaixo é o jargão voltando à tela.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PublishConfirmDialog } from "@/app/app/ai/agents/[id]/_components/PublishConfirmDialog";
import { VersionDiff } from "@/app/app/ai/agents/[id]/_components/VersionDiff";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";
import type { ItensNomeados } from "@/lib/ai/agents/nomes-da-versao";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

function versao(campo: Partial<AgentVersionRow>): AgentVersionRow {
  return {
    id: "v7",
    version_number: 7,
    provider: "anthropic",
    model: "claude-sonnet-5",
    // 100 caracteres: o delta de 65 vem do rascunho de 165.
    system_prompt: "p".repeat(100),
    tool_ids: [],
    ...campo,
  } as AgentVersionRow;
}

function abrir(
  draft: AgentVersionRow,
  published: AgentVersionRow | null,
  extra: { itens?: ItensNomeados; ultimaNoAr?: AgentVersionRow; rascunhoMudou?: boolean; rascunhoChegando?: boolean; onConfirm?: () => void } = {},
) {
  render(
    <PublishConfirmDialog
      open
      onOpenChange={() => {}}
      draft={draft}
      published={published}
      onConfirm={() => {}}
      isPending={false}
      {...extra}
    />,
  );
  const dialogo = screen.getByRole("alertdialog");
  return dialogo.textContent ?? "";
}

describe("Publicar v? — o texto que o operador lê", () => {
  it("explica a troca de versão sem a palavra superseded", () => {
    const texto = abrir(versao({ version_number: 8 }), versao({}));

    expect(texto, "jargão de status voltou para a tela").not.toMatch(/superseded/i);
    expect(texto).toContain("A versão atual (v7) continua guardada no histórico, mas deixa de atender.");
  });

  it("sem versão publicada, diz que é a primeira e não fala de 'versão atual'", () => {
    const texto = abrir(versao({ version_number: 1 }), null);

    expect(texto).not.toMatch(/superseded/i);
    expect(texto, "a v1 não tem versão atual para 'deixar de atender'").not.toContain("(nenhuma)");
    expect(texto).not.toContain("deixa de atender");
    expect(texto).toContain("É a primeira publicação deste agente.");
  });

  it("mostra a EMPRESA pelo nome que o operador conhece, não o id cru", () => {
    const texto = abrir(
      versao({ version_number: 8, provider: "openai", model: "gpt-5-mini" }),
      versao({}),
    );

    expect(texto, "o rótulo em inglês voltou").not.toContain("Provider:");
    expect(texto).not.toMatch(/\bprovider\b/i);
    expect(texto).toContain("Empresa:");
    expect(texto).toContain("Anthropic (Claude) → OpenAI (GPT)");
  });

  it("o delta do prompt vira 'caracteres a mais', não '+65 chars'", () => {
    const texto = abrir(
      versao({ version_number: 8, system_prompt: "p".repeat(165) }),
      versao({}),
    );

    expect(texto, "'chars' voltou ao diálogo").not.toMatch(/chars/i);
    expect(texto).not.toContain("+65");
    expect(texto).toContain("65 caracteres a mais");
  });

  it("prompt encurtado conta para menos, sem sinal negativo solto", () => {
    const texto = abrir(versao({ version_number: 8 }), versao({ system_prompt: "p".repeat(165) }));

    expect(texto).toContain("65 caracteres a menos");
    expect(texto).not.toContain("-65");
  });
});

describe("Publicar v? — o que muda", () => {
  const quadro = () => screen.getByTestId("o-que-muda").textContent ?? "";

  it("nada mudou: diz isso, e não lista ajuste nenhum", () => {
    abrir(versao({ version_number: 8 }), versao({}));
    expect(quadro()).toMatch(/^Nada mudou/);
  });

  it("primeira publicação: diz que não há versão anterior e mostra o que entra", () => {
    const texto = abrir(versao({ version_number: 1, tool_ids: ["t1"] }), null, {
      itens: { nomes: { t1: { nome: "Procurar produtos" } }, leituraFalhou: false },
    });
    expect(texto).toContain("Não há versão anterior para comparar.");
    expect(quadro()).toContain("+ entra: Procurar produtos");
    expect(quadro()).not.toContain("→");
  });

  it("agente pausado compara com a última versão que atendeu", () => {
    const texto = abrir(versao({ version_number: 9, max_steps: 12 }), null, {
      ultimaNoAr: versao({ version_number: 7, max_steps: 10 }),
    });
    expect(texto).toContain("v7.");
    expect(texto).not.toContain("primeira publicação");
    expect(quadro()).toContain("Ações por atendimento (1 a 25): 10 → 12");
  });

  it("itens que entram e saem aparecem pelo nome, inclusive o arquivado e o excluído", () => {
    abrir(
      versao({ version_number: 8, pipeline_ids: ["novo"] }),
      versao({ pipeline_ids: ["antigo", "excluido"] }),
      {
        itens: {
          nomes: { novo: { nome: "Vendas" }, antigo: { nome: "Funil 2025", arquivado: true } },
          leituraFalhou: false,
        },
      },
    );
    expect(quadro()).toContain("+ entra: Vendas");
    expect(quadro()).toContain("− sai: Funil 2025 (arquivado)");
    expect(quadro()).toContain("− sai: item que não existe mais");
    expect(quadro()).not.toContain("excluido");
  });

  it("sem os nomes, mostra o id em vez de travar", () => {
    abrir(versao({ version_number: 8, pipeline_ids: ["f-123"] }), versao({ pipeline_ids: [] }), {
      itens: { nomes: {}, leituraFalhou: true },
    });
    expect(quadro()).toContain("+ entra: f-123");
  });

  it("o limite de custo diz a direção, nunca a quantia", () => {
    abrir(versao({ version_number: 8, cost_budget_cents: 987 }), versao({ cost_budget_cents: 654 }));
    expect(quadro()).toContain("Limite de custo por atendimento: aumentou");
    expect(quadro()).not.toMatch(/987|654|9[.,]87|6[.,]54|\$/);
  });

  it("horário em palavras, segundos em segundos e ligado/desligado", () => {
    const horas = (end: string) =>
      ({
        events: ["message"],
        filters: { business_hours: { timezone: "America/Sao_Paulo", start: "08:00", end, weekdays: [1, 2, 3, 4, 5] } },
      }) as never;
    abrir(
      versao({ version_number: 8, trigger_config: horas("20:00"), inbound_debounce_ms: 5000, split_messages: true }),
      versao({ trigger_config: horas("18:00"), inbound_debounce_ms: null, split_messages: false }),
    );
    expect(quadro()).toMatch(/Horário de atendimento: .*08:00.*18:00.* → .*08:00.*20:00/);
    expect(quadro()).toContain("Esperar antes de responder (segundos): padrão da instalação → 5");
    expect(quadro()).toContain("Desligado → Ligado");
  });

  it("o rascunho mudou: avisa, e só deixa confirmar com o conteúdo novo na tela", () => {
    const onConfirm = vi.fn();
    abrir(versao({ version_number: 8 }), versao({}), { rascunhoMudou: true, rascunhoChegando: true, onConfirm });
    expect(screen.getByRole("alert").textContent).toContain("nada foi publicado");
    const botao = screen.getByRole("button", { name: /publicar v8/i });
    expect(botao).toHaveProperty("disabled", true);
    fireEvent.click(botao);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("primeira publicação: ajuste fora do padrão aparece, e o custo sem quantia", () => {
    abrir(versao({ version_number: 1, handoff_legal_enabled: false, handoff_keywords: [], cost_budget_cents: 987 }), null);
    expect(quadro()).toContain("Passar para uma pessoa quando o cliente falar de assunto jurídico (Procon, advogado, processo): Desligado");
    expect(quadro()).toContain("Palavras que chamam uma pessoa na hora:nenhum item");
    expect(quadro()).toContain("Limite de custo por atendimento: acima do padrão");
    expect(quadro()).not.toContain("987");
  });
});

describe("Histórico — comparação de versões", () => {
  it("o limite de custo diz a direção, nunca a quantia", () => {
    const { container } = render(
      <VersionDiff versionA={versao({ cost_budget_cents: 654 })} versionB={versao({ version_number: 8, cost_budget_cents: 987 })} />,
    );
    expect(container.textContent).toContain("aumentou");
    expect(container.textContent).not.toMatch(/654|987|cost_budget/);
  });
});
