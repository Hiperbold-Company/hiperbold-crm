/**
 * "Passar para a equipe quando o cliente mandar áudio" na tela do agente
 * (oficial #6498). Desligado por padrão; ligar grava `pausar_em_audio: true`;
 * desligar APAGA a chave — o gatilho volta a ser o padrão e o agente não
 * reabre no modo avançado só porque alguém ligou e desligou.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { TriggerEditor, type TriggerValue } from "@/app/app/ai/agents/[id]/_components/TriggerEditor";

const ROTULO = "Passar para a equipe quando o cliente mandar áudio";

function gatilho(extra: Partial<TriggerValue> = {}): TriggerValue {
  return {
    events: ["message"],
    filters: { ignore_groups: true, ignore_self: true, keyword_regex: null, business_hours: null },
    concurrency: "one_per_conversation",
    ...extra,
  };
}

function Controlado({ inicial, aoMudar }: { inicial: TriggerValue; aoMudar: (v: TriggerValue) => void }) {
  const [valor, setValor] = React.useState(inicial);
  return (
    <TriggerEditor
      value={valor}
      onChange={(v) => {
        setValor(v);
        aoMudar(v);
      }}
    />
  );
}

describe("interruptor de áudio no gatilho do agente", () => {
  it("nasce desligado e explica para onde a conversa vai", () => {
    render(<TriggerEditor value={gatilho()} onChange={vi.fn()} />);
    expect(screen.getByLabelText(ROTULO)).not.toBeChecked();
    expect(screen.getByText(/a conversa vai para a equipe e aparece um aviso na Central/)).toBeInTheDocument();
  });

  it("ligar grava true; desligar apaga a chave", () => {
    const aoMudar = vi.fn();
    render(<Controlado inicial={gatilho()} aoMudar={aoMudar} />);

    fireEvent.click(screen.getByLabelText(ROTULO));
    expect((aoMudar.mock.calls.at(-1)![0] as TriggerValue).pausar_em_audio).toBe(true);

    fireEvent.click(screen.getByLabelText(ROTULO));
    expect("pausar_em_audio" in (aoMudar.mock.calls.at(-1)![0] as TriggerValue)).toBe(false);
  });

  it("somente leitura: o interruptor fica desabilitado, como os vizinhos", () => {
    render(<TriggerEditor value={gatilho({ pausar_em_audio: true })} onChange={vi.fn()} disabled />);
    expect(screen.getByLabelText(ROTULO)).toBeChecked();
    expect(screen.getByLabelText(ROTULO)).toBeDisabled();
  });
});
