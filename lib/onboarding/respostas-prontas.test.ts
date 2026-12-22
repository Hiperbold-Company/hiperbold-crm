import { describe, expect, it } from "vitest";

import { createTemplateSchema } from "@/lib/schemas/templates";
import { PACOTES } from "./pacotes-de-funil";
import { TIPOS_DE_NEGOCIO, convidarParaRespostas, idiomaDoModelo, resolverAtalhos, respostasDoTipo } from "./respostas-prontas";
import { RESPOSTAS_POR_TIPO } from "./respostas-prontas-conteudo";

describe("respostas prontas do primeiro acesso", () => {
  it("todo tipo de negócio do funil tem modelo e está no seletor", () => {
    const ids = PACOTES.map((p) => p.id).sort();
    expect(Object.keys(RESPOSTAS_POR_TIPO).sort()).toEqual(ids);
    expect(TIPOS_DE_NEGOCIO.map((x) => x.id).sort()).toEqual(ids);
  });

  it("cada modelo tem de 5 a 8 respostas que o CRM aceita, sem atalho repetido nem lacuna a preencher", () => {
    for (const [tipo, porIdioma] of Object.entries(RESPOSTAS_POR_TIPO)) {
      for (const [idioma, itens] of Object.entries(porIdioma)) {
        const onde = `${tipo}/${idioma}`;
        expect(itens.length, onde).toBeGreaterThanOrEqual(5);
        expect(itens.length, onde).toBeLessThanOrEqual(8);
        expect(new Set(itens.map((i) => i.atalho)).size, onde).toBe(itens.length);
        for (const i of itens) {
          expect(createTemplateSchema.safeParse({ title: i.titulo, body: i.texto, shortcut: i.atalho }).success, onde).toBe(true);
          expect(i.atalho, onde).toMatch(/^[a-z0-9]+$/);
          expect(i.texto, onde).not.toMatch(/[[\]{}<>]/);
        }
      }
    }
  });

  it("idioma sem texto próprio lê em inglês; tipo desconhecido usa o genérico", () => {
    expect([idiomaDoModelo("pt-BR"), idiomaDoModelo("es"), idiomaDoModelo("en"), idiomaDoModelo("zh-CN")]).toEqual(["pt", "es", "en", "en"]);
    expect(respostasDoTipo("inexistente", "pt-BR")).toBe(respostasDoTipo("generico", "pt-BR"));
  });

  it("atalho que já existe sai, sem diferenciar maiúscula nem barra, e entra na conta", () => {
    const r = resolverAtalhos([{ atalho: "/oi" }, { atalho: "preco" }, { atalho: "PRECO" }, { atalho: "" }], ["OI", null]);
    expect(r.itens.map((i) => i.atalho)).toEqual(["", "preco", "", ""]);
    expect(r.semAtalho).toBe(2);
  });

  it("o convite some depois de aplicar ou dispensar", () => {
    expect(convidarParaRespostas({})).toBe(true);
    expect(convidarParaRespostas({ respostas_prontas: { criadas: 6 } })).toBe(false);
    expect(convidarParaRespostas({ respostas_prontas: { skipped: true } })).toBe(false);
  });
});
