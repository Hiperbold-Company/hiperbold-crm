/**
 * O nome da tabela de um objeto declarado é `m_<publisher>_<name>_<slug>`. Acima de 63 bytes o
 * Postgres CORTA o identificador sem avisar, e dois módulos com o mesmo prefixo longo cairiam na
 * mesma tabela. O manifesto recusa antes do banco (que também recusa: invariante da 1075).
 */
import { describe, expect, it } from "vitest";

import { ExtensionError } from "./errors";
import { NOME_DE_TABELA_MAX_BYTES, nomeDaTabelaDoObjeto, parseManifest } from "./manifest";

function pacote(publisher: string, name: string, slug: string) {
  return {
    format_version: 1,
    profile: "data",
    publisher,
    name,
    version: "1.0.0",
    license: "MIT",
    host_api: { min: 2, max: 2 },
    permissions: ["dados.proprios"],
    dependencies: [],
    data: {
      mode: "declarado",
      objetos: [
        {
          slug,
          rotulo: { "pt-BR": "Objeto" },
          campos: [{ slug: "nota", tipo: "texto", obrigatorio: true }],
        },
      ],
    },
    display: {
      title: { "pt-BR": "Módulo" },
      summary: { "pt-BR": "Teste" },
      category: "productivity",
      icon: "ListChecks",
    },
    configuration: {},
    contributions: {},
  };
}

const bytes = (valor: unknown) => new TextEncoder().encode(JSON.stringify(valor));
const P = "p".repeat(20);
const N = "n".repeat(20);

describe("nome da tabela do objeto declarado", () => {
  it("monta o nome como o banco: `-` vira `_` no publisher e no name, o slug do objeto entra como está", () => {
    expect(nomeDaTabelaDoObjeto("minha-clinica", "odonto-grama", "ficha-x")).toBe(
      "m_minha_clinica_odonto_grama_ficha-x",
    );
  });

  it("aceita exatamente 63 bytes", () => {
    const slug = "s".repeat(19);
    expect(nomeDaTabelaDoObjeto(P, N, slug)).toHaveLength(NOME_DE_TABELA_MAX_BYTES);
    expect(parseManifest(bytes(pacote(P, N, slug))).profile).toBe("data");
  });

  it("recusa 64 bytes ou mais, como o pacote inválido de sempre", () => {
    const slug = "s".repeat(20);
    expect(nomeDaTabelaDoObjeto(P, N, slug)).toHaveLength(64);
    expect(() => parseManifest(bytes(pacote(P, N, slug)))).toThrow(ExtensionError);
    expect(() => parseManifest(bytes(pacote(P, N, slug)))).toThrow(
      expect.objectContaining({ code: "extension_invalid_package" }),
    );
  });

  it("dois módulos que só diferem depois do byte 63 não passam (cairiam na mesma tabela)", () => {
    const longo = "x".repeat(40);
    expect(() => parseManifest(bytes(pacote(P, N, `${longo}-a`)))).toThrow(ExtensionError);
    expect(() => parseManifest(bytes(pacote(P, N, `${longo}-b`)))).toThrow(ExtensionError);
  });
});
