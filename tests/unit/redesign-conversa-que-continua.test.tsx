import fs from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Redesign da caixa travada (várias conexões): com a chave ligada, o motivo,
 * a faixa "onde a conversa continua" e o aviso da conexão alheia levam
 * `data-rd-chat`; desligada, nenhum atributo. O bloco CSS
 * "redesign: conversa que continua" fica antes da onda 5.
 */
const minhas = vi.hoisted(() => ({ valor: undefined as unknown }));
vi.mock("@/hooks/inbox/useMinhasConexoes", () => ({ useMinhasConexoes: () => minhas.valor }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({
    data: [
      { id: "sess-rosana", display_name: "Rosana Comercial", phone_number: "551100", status: "WORKING" },
      { id: "sess-ingrid", display_name: "Ingrid Müller", phone_number: "551101", status: "WORKING" },
    ],
  }),
}));
const onde = vi.hoisted(() => ({ valor: undefined as unknown }));
vi.mock("@/hooks/inbox/useOndeResponder", () => ({
  useOndeResponder: (_id: string, ligado: boolean) => ({ data: ligado ? onde.valor : undefined }),
}));
vi.mock("@/hooks/inbox/useContinuarPorOutroNumero", () => ({
  useContinuarPorOutroNumero: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { AvisoDeConexao } from "@/components/inbox/AvisoDeConexao";

const ROSANA = "user-rosana";
const deRosana = (restrito: boolean) => ({
  modo: restrito ? "own_only" : "choose",
  restrito,
  minha_conexao: { id: "sess-rosana", nome: "Rosana Comercial", conectada: true },
  minhas_conexoes_ids: ["sess-rosana"],
  conexao_geral: null,
  conexoes_com_responsavel_ids: ["sess-rosana", "sess-ingrid"],
  conversas: [],
  contato_em_conexao_de_outro: false,
  transferido_para_mim: false,
});
const travada = { id: "conv-sdr", channel_session_id: "sess-ingrid", status: "open", assigned_to_user_id: ROSANA };

function montar(ligado: boolean) {
  return render(
    <ProvedorDoRedesign ligado={ligado}>
      <AvisoDeConexao conversa={travada} userId={ROSANA} contactId="contato-1" />
    </ProvedorDoRedesign>,
  );
}
const marca = (el: Element | null) => el?.getAttribute("data-rd-chat") ?? null;

beforeEach(() => {
  minhas.valor = deRosana(true);
  onde.valor = undefined;
});

describe("ligado", () => {
  it("continua no meu número: motivo, faixa, texto e botão marcados", () => {
    onde.valor = { continua: { id: "a", nome: "Rosana", propria: true, channel_session_id: "sess-rosana" }, meu_numero: null };
    montar(true);
    expect(marca(screen.getByTestId("aviso-de-conexao-bloqueio"))).toBe("conexao-trava");
    const faixa = screen.getByTestId("onde-responder");
    expect(marca(faixa)).toBe("continua");
    expect(faixa.querySelectorAll('[data-rd-chat="continua-texto"]')).toHaveLength(1);
    expect(marca(screen.getByTestId("btn-abrir-conversa-que-continua"))).toBe("continua-acao");
  });

  it("continuar pelo meu número: botão marcado", () => {
    onde.valor = { continua: null, meu_numero: { channel_session_id: "sess-rosana" } };
    montar(true);
    expect(marca(screen.getByTestId("onde-responder"))).toBe("continua");
    expect(marca(screen.getByTestId("btn-continuar-pelo-meu-numero"))).toBe("continua-acao");
  });

  it("com a colega: faixa e texto marcados, sem botão", () => {
    onde.valor = { continua: { id: "a", nome: "Ingrid", propria: false, channel_session_id: "sess-ingrid" }, meu_numero: null };
    montar(true);
    const faixa = screen.getByTestId("onde-responder");
    expect(marca(faixa)).toBe("continua");
    expect(faixa.querySelector('[data-rd-chat="continua-acao"]')).toBeNull();
    expect(faixa.querySelectorAll('[data-rd-chat="continua-texto"]')).toHaveLength(1);
  });

  it("respondendo pela conexão de outra pessoa: aviso marcado", () => {
    minhas.valor = deRosana(false);
    montar(true);
    expect(marca(screen.getByTestId("aviso-de-conexao"))).toBe("conexao-aviso");
  });
});

describe("desligado", () => {
  it("nenhuma marca, na faixa nem no aviso", () => {
    onde.valor = { continua: { id: "a", nome: "Rosana", propria: true, channel_session_id: "sess-rosana" }, meu_numero: null };
    const { container, unmount } = montar(false);
    expect(container.querySelector("[data-rd-chat]")).toBeNull();
    unmount();
    minhas.valor = deRosana(false);
    const segundo = montar(false);
    expect(screen.getByTestId("aviso-de-conexao")).toBeTruthy();
    expect(segundo.container.querySelector("[data-rd-chat]")).toBeNull();
  });
});

describe("globals.css", () => {
  it("o bloco da conversa que continua existe, fecha e fica antes da onda 5", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    const ini = css.indexOf("/* redesign: conversa que continua ─");
    const fim = css.indexOf("/* redesign: conversa que continua — fim");
    const onda5 = css.indexOf("/* redesign: onda5 plataforma ─");
    expect(ini).toBeGreaterThan(0);
    expect(fim).toBeGreaterThan(ini);
    expect(onda5).toBeGreaterThan(fim);
    for (const linha of css.slice(ini, fim).split("\n").filter((l) => l.trim().startsWith("[data-"))) {
      expect(linha.trim().startsWith('[data-redesign="ligado"]')).toBe(true);
    }
  });
});
