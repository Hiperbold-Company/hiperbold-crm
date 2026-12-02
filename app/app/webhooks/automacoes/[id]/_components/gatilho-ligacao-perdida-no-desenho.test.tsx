/**
 * O gatilho "ligação recebida não atendida" no DESENHO visual da regra.
 *
 * O editor em lista (`RuleEditor`) já tinha o campo "Não repetir para o mesmo
 * contato por (horas)"; o desenho oferecia o gatilho e não mostrava o campo —
 * quem montava pela tela visual gravava a regra sem intervalo, e quem ligava
 * três vezes recebia três mensagens. Aqui se mede pela tela e pelo que vai para
 * a API: o campo aparece, a edição chega à tela do gatilho, o valor é gravado
 * em `repetir_apos_horas` e relido ao abrir.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import {
  telaDoGatilho,
  triggerConfigDaTela,
  type TelaDoGatilho,
} from "@/lib/automation/desenho-da-regra";

vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  usePipelines: () => ({ data: { data: [] } }),
  usePipelineStages: () => ({ data: { data: { stages: [] } } }),
  useWebhookSources: () => ({ data: { data: [] } }),
}));

const capacidades = vi.hoisted(() => ({ lista: [] as string[] }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useCapacidadesLigadas: () => capacidades.lista,
}));

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();

import { PainelDoGatilho } from "./PainelDaCaixa";

const ROTULO = "Não repetir para o mesmo contato por";
const OPCAO = "Quando uma ligação recebida não for atendida";

function painel(evento: string, tela: TelaDoGatilho, onTela = vi.fn()) {
  render(
    <IdiomaProvider locale="pt-BR">
      <PainelDoGatilho dados={{ kind: "gatilho", evento, tela }} onEvento={() => {}} onTela={onTela} />
    </IdiomaProvider>,
  );
  return onTela;
}

function abrirSelect() {
  const gatilho = screen.getByRole("combobox", { name: "O que dispara a automação" });
  fireEvent.pointerDown(gatilho, { button: 0, ctrlKey: false, pointerType: "mouse" });
}

describe("gatilho de ligação perdida no desenho da regra", () => {
  it("mostra o campo de horas com o valor gravado e os limites da régua", () => {
    painel("voice_call.missed", telaDoGatilho({ repetir_apos_horas: 48 }));
    const campo = screen.getByLabelText(ROTULO) as HTMLInputElement;
    expect(campo.value).toBe("48");
    expect(campo.min).toBe("1");
    expect(campo.max).toBe("720");
  });

  it("editar o campo entrega o novo valor à tela do gatilho", () => {
    const onTela = painel("voice_call.missed", telaDoGatilho({}));
    fireEvent.change(screen.getByLabelText(ROTULO), { target: { value: "12" } });
    expect(onTela).toHaveBeenCalledWith(expect.objectContaining({ repetirAposHoras: "12" }));
  });

  it("a ajuda está ligada ao campo, a unidade aparece e o texto é o novo", () => {
    painel("voice_call.missed", telaDoGatilho({}));
    const campo = screen.getByLabelText(ROTULO);
    expect(campo.getAttribute("aria-describedby")).toBe("designer-repetir-apos-horas-ligacao-ajuda");
    const ajuda = document.getElementById("designer-repetir-apos-horas-ligacao-ajuda");
    expect(ajuda?.textContent).toBe(
      "Deixe vazio para agir a cada ligação perdida. Com um número (1 a 720, até 30 dias), a automação espera esse tempo antes de agir de novo para o mesmo contato.",
    );
    expect(screen.getByText("horas")).toBeTruthy();
  });

  it("valor fora de 1..720 mostra o erro em linha e marca o campo inválido", () => {
    painel("voice_call.missed", { ...telaDoGatilho({}), repetirAposHoras: "721" });
    expect(screen.getByLabelText(ROTULO).getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe(
      "As horas sem repetir precisam ser um número inteiro de 1 a 720.",
    );
  });

  it("valor dentro da régua ou vazio: sem erro", () => {
    painel("voice_call.missed", { ...telaDoGatilho({}), repetirAposHoras: "24" });
    expect(screen.getByLabelText(ROTULO).getAttribute("aria-invalid")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("outro gatilho não mostra o campo de horas", () => {
    painel("contact.birthday", telaDoGatilho({}));
    expect(screen.queryByLabelText(ROTULO)).toBeNull();
  });

  it("grava as horas em repetir_apos_horas e relê ao abrir; vazio apaga a chave", () => {
    const tela = { ...telaDoGatilho({}), repetirAposHoras: "6" };
    const config = triggerConfigDaTela("voice_call.missed", tela, null);
    expect(config).toEqual({ repetir_apos_horas: 6 });
    expect(telaDoGatilho(config).repetirAposHoras).toBe("6");

    const gravada = { trigger_event: "voice_call.missed", trigger_config: { repetir_apos_horas: 6 } };
    const semIntervalo = triggerConfigDaTela("voice_call.missed", { ...tela, repetirAposHoras: "" }, gravada);
    expect(semIntervalo).not.toHaveProperty("repetir_apos_horas");
  });

  it("valor fora da régua não é gravado (o motor também não o respeitaria)", () => {
    const tela = { ...telaDoGatilho({}), repetirAposHoras: "721" };
    expect(triggerConfigDaTela("voice_call.missed", tela, null)).not.toHaveProperty("repetir_apos_horas");
  });

  it("organização sem telefonia não vê o gatilho; com telefonia, vê", () => {
    capacidades.lista = [];
    const { unmount } = render(
      <IdiomaProvider locale="pt-BR">
        <PainelDoGatilho
          dados={{ kind: "gatilho", evento: "lead.created", tela: telaDoGatilho({}) }}
          onEvento={() => {}}
          onTela={() => {}}
        />
      </IdiomaProvider>,
    );
    abrirSelect();
    expect(screen.queryByRole("option", { name: OPCAO })).toBeNull();
    unmount();

    capacidades.lista = ["telefonia"];
    painel("lead.created", telaDoGatilho({}));
    abrirSelect();
    expect(screen.getByRole("option", { name: OPCAO })).toBeTruthy();
    capacidades.lista = [];
  });
});
