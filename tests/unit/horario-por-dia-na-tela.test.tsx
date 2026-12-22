/**
 * A GRADE DE HORÁRIO NA TELA DO AGENTE.
 *
 * Antes: um par início/fim e uma fileira de dias, e 18:00–08:00 salvava sem
 * aviso para virar "responde a qualquer hora". Agora: uma linha por dia, a
 * virada da meia-noite escrita ("termina terça, 08:00"), o dia desligado
 * "Fechado", e a tela grava a grade com o espelho nunca invertido.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import {
  TriggerEditor,
  type BusinessHoursValue,
  type TriggerValue,
} from "@/app/app/ai/agents/[id]/_components/TriggerEditor";

function gatilho(bh: BusinessHoursValue | null): TriggerValue {
  return {
    events: ["message"],
    filters: { ignore_groups: true, ignore_self: true, keyword_regex: null, business_hours: bh },
    concurrency: "one_per_conversation",
  };
}

const NOITE_ANTIGA: BusinessHoursValue = {
  timezone: "America/Sao_Paulo",
  start: "18:00",
  end: "08:00",
  weekdays: [1],
};

/** O editor com estado, como no formulário; devolve o último valor emitido. */
function Controlado({
  inicial,
  aoMudar,
  ...resto
}: {
  inicial: TriggerValue;
  aoMudar?: (v: TriggerValue) => void;
  disabled?: boolean;
  horarioPublicadoIgnorado?: boolean;
}) {
  const [valor, setValor] = React.useState(inicial);
  return (
    <TriggerEditor
      value={valor}
      onChange={(v) => {
        setValor(v);
        aoMudar?.(v);
      }}
      {...resto}
    />
  );
}

describe("grade de horário do agente", () => {
  it("agente antigo com 18:00–08:00 abre com a virada escrita, sem sujar o formulário", () => {
    const onChange = vi.fn();
    render(<TriggerEditor value={gatilho(NOITE_ANTIGA)} onChange={onChange} />);
    expect(screen.getByLabelText("Segunda: início")).toHaveValue("18:00");
    expect(screen.getByLabelText("Segunda: fim")).toHaveValue("08:00");
    expect(screen.getByTestId("horario-obs-1")).toHaveTextContent("termina terça, 08:00");
    expect(screen.getByTestId("horario-obs-0")).toHaveTextContent("Fechado");
    // Dia desligado: os campos somem, não só desabilitam.
    expect(screen.queryByLabelText("Domingo: início")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("editar grava a grade e um espelho nunca invertido", () => {
    const aoMudar = vi.fn();
    render(<Controlado inicial={gatilho(NOITE_ANTIGA)} aoMudar={aoMudar} />);
    fireEvent.change(screen.getByLabelText("Segunda: fim"), { target: { value: "07:00" } });
    const bh = (aoMudar.mock.calls.at(-1)![0] as TriggerValue).filters.business_hours!;
    expect(bh.horario_por_dia).toEqual({ "1": { start: "18:00", end: "07:00" } });
    expect(bh.weekdays).toEqual([1]);
    expect(bh.start < bh.end).toBe(true);
  });

  it("ligar um dia o traz com o horário da segunda; desligar o apaga da grade", () => {
    const aoMudar = vi.fn();
    render(<Controlado inicial={gatilho(NOITE_ANTIGA)} aoMudar={aoMudar} />);
    fireEvent.click(screen.getByLabelText("Sábado"));
    let bh = (aoMudar.mock.calls.at(-1)![0] as TriggerValue).filters.business_hours!;
    expect(bh.horario_por_dia?.["6"]).toEqual({ start: "18:00", end: "08:00" });
    expect(screen.getByTestId("horario-obs-6")).toHaveTextContent("termina domingo, 08:00");

    fireEvent.click(screen.getByLabelText("Segunda"));
    bh = (aoMudar.mock.calls.at(-1)![0] as TriggerValue).filters.business_hours!;
    expect(bh.horario_por_dia).toEqual({ "6": { start: "18:00", end: "08:00" } });
    expect(bh.weekdays).toEqual([6]);
  });

  it("início igual ao fim é 'o dia inteiro'", () => {
    render(
      <TriggerEditor
        value={gatilho({ ...NOITE_ANTIGA, horario_por_dia: { "6": { start: "00:00", end: "00:00" } } })}
        onChange={() => {}}
      />,
    );
    expect(screen.getByTestId("horario-obs-6")).toHaveTextContent("o dia inteiro");
  });

  it("atalhos e resumo: seg a sex à noite e o fim de semana inteiro", () => {
    render(<Controlado inicial={gatilho(NOITE_ANTIGA)} />);
    fireEvent.click(screen.getByRole("button", { name: "Copiar segunda para os dias úteis" }));
    for (const dia of ["Terça", "Quarta", "Quinta", "Sexta"])
      expect(screen.getByLabelText(`${dia}: início`)).toHaveValue("18:00");
    fireEvent.click(screen.getByLabelText("Sábado"));
    fireEvent.change(screen.getByLabelText("Sábado: início"), { target: { value: "00:00" } });
    fireEvent.change(screen.getByLabelText("Sábado: fim"), { target: { value: "00:00" } });
    fireEvent.click(screen.getByLabelText("Domingo"));
    fireEvent.change(screen.getByLabelText("Domingo: início"), { target: { value: "00:00" } });
    fireEvent.change(screen.getByLabelText("Domingo: fim"), { target: { value: "00:00" } });
    expect(screen.getByTestId("horario-resumo")).toHaveTextContent(
      "Atende Seg a Sex das 18:00 às 08:00 do dia seguinte e Sáb e Dom o dia inteiro.",
    );
  });

  it("'Mesmo horário todos os dias' liga os sete com o horário da segunda", () => {
    const aoMudar = vi.fn();
    render(<Controlado inicial={gatilho(NOITE_ANTIGA)} aoMudar={aoMudar} />);
    fireEvent.click(screen.getByRole("button", { name: "Mesmo horário todos os dias" }));
    const bh = (aoMudar.mock.calls.at(-1)![0] as TriggerValue).filters.business_hours!;
    expect(Object.keys(bh.horario_por_dia ?? {}).sort()).toEqual(["0", "1", "2", "3", "4", "5", "6"]);
    expect(bh.weekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("hora apagada num dia ligado pede o horário", () => {
    render(<Controlado inicial={gatilho(NOITE_ANTIGA)} />);
    fireEvent.change(screen.getByLabelText("Segunda: início"), { target: { value: "" } });
    const linha = screen.getByTestId("horario-dia-1");
    expect(within(linha).getByText("Escolha o horário")).toBeInTheDocument();
    expect(screen.getByLabelText("Segunda: início").className).toContain("border-destructive");
  });

  it("somente leitura: campos desabilitados e atalhos escondidos", () => {
    render(<TriggerEditor value={gatilho(NOITE_ANTIGA)} onChange={() => {}} disabled />);
    expect(screen.getByLabelText("Segunda: início")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Mesmo horário todos os dias" })).toBeNull();
  });

  it("faixa âmbar só quando a versão publicada ignora o horário", () => {
    const { rerender } = render(
      <TriggerEditor value={gatilho(NOITE_ANTIGA)} onChange={() => {}} horarioPublicadoIgnorado />,
    );
    expect(screen.getByTestId("horario-ainda-nao-vale")).toHaveTextContent(
      "Este horário ainda não está valendo",
    );
    rerender(<TriggerEditor value={gatilho(NOITE_ANTIGA)} onChange={() => {}} />);
    expect(screen.queryByTestId("horario-ainda-nao-vale")).toBeNull();
  });

  it("aviso da janela de resposta da conexão só com horário de madrugada", () => {
    const { rerender } = render(<TriggerEditor value={gatilho(NOITE_ANTIGA)} onChange={() => {}} />);
    const aviso = screen.getByTestId("horario-aviso-conexao");
    expect(within(aviso).getByRole("link", { name: "Ajustar em Conexões" })).toHaveAttribute(
      "href",
      "/app/connections",
    );
    rerender(
      <TriggerEditor value={gatilho({ ...NOITE_ANTIGA, start: "08:00", end: "18:00" })} onChange={() => {}} />,
    );
    expect(screen.queryByTestId("horario-aviso-conexao")).toBeNull();
  });

  it("desligar todos os dias pede para ligar um ou desligar o horário", () => {
    render(<Controlado inicial={gatilho(NOITE_ANTIGA)} />);
    expect(screen.queryByTestId("horario-nenhum-dia")).toBeNull();
    fireEvent.click(screen.getByLabelText("Segunda"));
    expect(screen.getByTestId("horario-nenhum-dia")).toHaveTextContent(
      "Ligue pelo menos um dia ou desligue o horário de funcionamento.",
    );
  });
});
