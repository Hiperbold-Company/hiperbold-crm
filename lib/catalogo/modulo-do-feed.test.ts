import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = { instalado: true, status: "active" as string | null, erro: null as unknown };
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: vi.fn(async (_db: unknown, modulo: string) => modulo === "catalogo_por_feed" && estado.instalado),
}));

import { catalogoPorFeedLigado } from "@/lib/catalogo/modulo-do-feed";

const db = {
  from: () => ({
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: estado.status ? { status: estado.status } : null, error: estado.erro }) }),
    }),
  }),
} as never;

/** Fork: sem `organization_modules`, a empresa decide pela própria fonte e a plataforma pela empresa operante. */
describe("catalogoPorFeedLigado", () => {
  beforeEach(() => Object.assign(estado, { instalado: true, status: "active", erro: null }));

  it("instalado + empresa operante: liga", async () => {
    expect(await catalogoPorFeedLigado(db, "org")).toBe(true);
  });
  it("módulo não instalado: fecha", async () => {
    estado.instalado = false;
    expect(await catalogoPorFeedLigado(db, "org")).toBe(false);
  });
  it("empresa suspensa: fecha", async () => {
    estado.status = "suspended";
    expect(await catalogoPorFeedLigado(db, "org")).toBe(false);
  });
  it("leitura da empresa falhou: fecha, não assume ligado", async () => {
    estado.erro = { message: "x" };
    expect(await catalogoPorFeedLigado(db, "org")).toBe(false);
  });
});
