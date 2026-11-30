/**
 * Fase 2a/2c: saudação do Painel (E1/E4) e resumo "Item / Valor / Origem" da
 * marca (E30). O resumo usa o resolvedor REAL, com as mesmas camadas da tela.
 */
import { describe, expect, it } from "vitest";

import { nomeDaSessao, primeiroNome, saudacaoDaHora } from "@/lib/admin/saudacao";
import { resumoDaMarca } from "@/lib/branding/resumo-da-marca";
import { REGUA_DO_PRODUTO } from "@/lib/branding/regua-do-produto";
import { camadaDaInstalacao, camadaDoAmbiente, resolverMarca } from "@/lib/branding/resolve";

describe("saudação", () => {
  it("troca nas viradas da manhã, da tarde e da noite", () => {
    expect(saudacaoDaHora(4)).toBe("Boa noite");
    expect(saudacaoDaHora(5)).toBe("Bom dia");
    expect(saudacaoDaHora(11)).toBe("Bom dia");
    expect(saudacaoDaHora(12)).toBe("Boa tarde");
    expect(saudacaoDaHora(17)).toBe("Boa tarde");
    expect(saudacaoDaHora(18)).toBe("Boa noite");
    expect(saudacaoDaHora(0)).toBe("Boa noite");
  });

  it("o nome vem da sessão e nunca do e-mail", () => {
    expect(nomeDaSessao({ full_name: "  Maria Souza " })).toBe("Maria Souza");
    expect(nomeDaSessao({ name: "João" })).toBe("João");
    expect(nomeDaSessao({ email: "a@b.com" })).toBeNull();
    expect(nomeDaSessao({ full_name: 42 })).toBeNull();
    expect(nomeDaSessao(undefined)).toBeNull();
    expect(primeiroNome("Maria Souza")).toBe("Maria");
    expect(primeiroNome("   ")).toBeNull();
    expect(primeiroNome(null)).toBeNull();
  });
});

const linhaDoBanco = {
  app_name: "Minha Marca",
  logo_url: null,
  logo_path: null,
  logo_dark_path: null,
  accent_hex: "#0a7cff",
  accent_dark_hex: null,
  show_powered_by: true,
  seeded_from_env: false,
  fallback_at: null,
  fallback_reason: null,
  favicon_path: null,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
} as any;

describe("resumo da marca", () => {
  it("sem banco e sem .env: tudo é do padrão do produto", () => {
    const marca = resolverMarca([camadaDaInstalacao(null), camadaDoAmbiente({})], REGUA_DO_PRODUTO);
    const linhas = resumoDaMarca(marca);
    expect(linhas.map((l) => l.item)).toEqual([
      "Nome",
      "Logo",
      "Logo do tema escuro",
      "Cor da marca",
      "Cor no tema escuro",
    ]);
    expect(linhas.every((l) => l.origem === "padrao")).toBe(true);
  });

  it("nome e cor do banco, logo do .env: cada peça diz de onde veio", () => {
    const marca = resolverMarca(
      [camadaDaInstalacao(linhaDoBanco), camadaDoAmbiente({ APP_LOGO_URL: "https://cdn.exemplo/logo.png" })],
      REGUA_DO_PRODUTO,
    );
    const por = Object.fromEntries(resumoDaMarca(marca).map((l) => [l.item, l]));
    expect(por["Nome"]).toMatchObject({ valor: "Minha Marca", origem: "banco" });
    expect(por["Cor da marca"]?.origem).toBe("banco");
    expect(por["Cor da marca"]?.valor).toBeTruthy();
    expect(por["Logo"]).toMatchObject({ valor: "Imagem própria", origem: "env" });
    // o tema escuro não tem peça própria: cai no padrão
    expect(por["Logo do tema escuro"]).toMatchObject({ valor: null, origem: "padrao" });
    expect(por["Cor no tema escuro"]).toMatchObject({ valor: null, origem: "padrao" });
  });

  it("só o .env: nome vem de lá", () => {
    const marca = resolverMarca(
      [camadaDaInstalacao(null), camadaDoAmbiente({ APP_NAME: "Do Ambiente" })],
      REGUA_DO_PRODUTO,
    );
    const nome = resumoDaMarca(marca).find((l) => l.item === "Nome");
    expect(nome).toMatchObject({ valor: "Do Ambiente", origem: "env" });
  });
});
