/**
 * ONDA 7 E — telas de configuração de /admin (E-mail, Meta, Google, Destinos
 * internos) no v49: cabeçalho de ponta a ponta + cartões.
 *
 * Desligada: nenhum atributo `data-rd-*` novo, DOM de antes. Ligada: a raiz é
 * a `data-rd-faixa="tela"`, o cabeçalho a `data-rd-faixa="cabecalho"`, e todo
 * controle continua alcançável. O bloco CSS é cobrado pelo escopo.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard: vi.fn() }));
vi.mock("@/app/actions/settings/smtp", () => ({ checkSmtp: vi.fn(), updateSmtp: vi.fn() }));
vi.mock("@/app/actions/settings/updateMetaApp", () => ({
  updateMetaApp: vi.fn(),
  updateAppSocialDaMeta: vi.fn(),
  rotacionarVerifyTokenDaMeta: vi.fn(),
}));
vi.mock("@/app/actions/settings/updateGoogleOAuth", () => ({ updateGoogleOAuth: vi.fn() }));
vi.mock("@/app/actions/settings/updateDestinosInternos", () => ({ updateDestinosInternos: vi.fn() }));

import { FormularioDeDestinosInternos } from "@/app/admin/(protected)/destinos-internos/_form";
import { FormularioDeSmtp } from "@/app/admin/(protected)/email/_form";
import { FormularioDoGoogle } from "@/app/admin/(protected)/google/_form";
import { FormularioDaMeta } from "@/app/admin/(protected)/meta/_form";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

afterEach(cleanup);

const smtp = (
  <FormularioDeSmtp
    host=""
    porta={587}
    seguranca="starttls"
    usuario=""
    remetente=""
    nomeDoRemetente=""
    temSenhaSalva={false}
    origem="none"
    transporte="nenhum"
    servicoExterno={[]}
    idioma="pt-BR"
  />
);
const meta = (
  <FormularioDaMeta
    temSegredoSalvo={false}
    temTokenSalvo={false}
    tokenGeradoEm={null}
    atualizadoEm={null}
    temNoAmbiente={false}
    leituraFalhou={false}
  />
);
const google = (
  <FormularioDoGoogle
    clientIdSalvo={null}
    temSegredoSalvo={false}
    atualizadoEm={null}
    temNoAmbiente={false}
    enderecoDeRetorno="https://x.test/cb"
  />
);

function com(ligado: boolean, filho: ReactNode) {
  return render(<ProvedorDoRedesign ligado={ligado}>{filho}</ProvedorDoRedesign>);
}

describe("formulários da plataforma — chave desligada", () => {
  it.each([
    ["e-mail", smtp],
    ["meta", meta],
    ["google", google],
  ])("%s: nenhum atributo de redesign", (_n, tela) => {
    const { container } = com(false, tela);
    expect(container.querySelector("[data-rd-faixa]")).toBeNull();
    expect(container.querySelector("[data-rd-plataforma]")).toBeNull();
  });
});

describe("formulários da plataforma — chave ligada", () => {
  it.each([
    ["e-mail", smtp, "Servidor de e-mail desta instalação", "smtp-host"],
    ["meta", meta, "API Oficial da Meta desta instalação", null],
    ["google", google, "Google Agenda desta instalação", "google-redirect"],
  ])("%s: cabeçalho de ponta a ponta e controles intactos", (_n, tela, titulo, testid) => {
    const { container } = com(true, tela);
    const raiz = container.querySelector('[data-rd-faixa="tela"]');
    expect(raiz).not.toBeNull();
    const cab = raiz!.querySelector('header[data-rd-faixa="cabecalho"]');
    expect(cab?.querySelector("h1")?.textContent).toBe(titulo);
    expect(raiz!.getAttribute("data-rd-plataforma")).toBe("formulario");
    if (testid) expect(screen.getByTestId(testid)).toBeTruthy();
    expect(raiz!.querySelectorAll("input").length).toBeGreaterThan(0);
  });

  it("destinos internos mantém o campo e o salvar", () => {
    com(true, <FormularioDeDestinosInternos listaInicial={["10.0.0.5"]} vemDoPiso={false} />);
    expect((screen.getByTestId("destinos-internos") as HTMLTextAreaElement).value).toBe("10.0.0.5");
    expect(screen.getAllByRole("button").length).toBeGreaterThan(0);
  });
});

describe("bloco CSS Onda 7 E formularios", () => {
  it("toda regra começa por [data-redesign=\"ligado\"]", () => {
    const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    const ini = css.indexOf("/* Onda 7 E formularios ───");
    const fim = css.indexOf("/* Onda 7 E formularios — fim");
    expect(ini).toBeGreaterThan(-1);
    expect(fim).toBeGreaterThan(ini);
    const corpo = css.slice(ini, fim).replace(/\/\*[\s\S]*?\*\//g, "");
    const seletores = corpo.match(/(^|\})\s*([^{}@]+)\{/g) ?? [];
    expect(seletores.length).toBeGreaterThan(0);
    for (const s of seletores) {
      expect(s.replace(/^\}/, "").trim().startsWith('[data-redesign="ligado"]')).toBe(true);
    }
  });
});
