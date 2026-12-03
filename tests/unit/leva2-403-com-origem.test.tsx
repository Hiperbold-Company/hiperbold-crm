/**
 * Leva 2: o /403 sabe de qual tela veio. O redirecionamento leva `?de=<caminho>`,
 * a página valida e o botão "Pedir acesso" usa `de` antes do referrer.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ pathname: "/app/settings/tags" as string | null, semContexto: false }));

vi.mock("next/headers", () => ({
  headers: async () => {
    if (h.semContexto) throw new Error("fora de uma requisição");
    return { get: (k: string) => (k === "x-pathname" ? h.pathname : null) };
  },
}));
vi.mock("@/lib/i18n/IdiomaProvider", () => ({ useT: () => (t: string) => t }));

import { PedirAcesso, telaDeOrigem } from "@/components/redesign/PedirAcesso";
import { caminhoDeOrigemValido, urlDo403 } from "@/lib/auth/url-do-403";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";
import { corpoDoPedidoSchema } from "@/lib/acesso/pedir-acesso";

describe("caminhoDeOrigemValido", () => {
  it.each(["/app/x", "/app", "/admin/sistema", "/app/ai/agents/123"])("aceita %s", (v) => {
    expect(caminhoDeOrigemValido(v)).toBe(v);
  });

  it.each(["//evil", "//evil.com/app", "http://evil.com/app", "https://x/app/y", "", "   ", "/login", "/app/x?a=1", "/app\\x", "/app//x", "app/x", "/appx"])(
    "recusa %j",
    (v) => {
      expect(caminhoDeOrigemValido(v)).toBeNull();
    },
  );

  it("recusa o que não é texto", () => {
    expect(caminhoDeOrigemValido(undefined)).toBeNull();
    expect(caminhoDeOrigemValido(["/app/x"])).toBeNull();
  });
});

describe("urlDo403", () => {
  it("põe só o pathname, codificado, sem a query original", () => {
    expect(urlDo403("/app/settings/tags?aba=2#topo")).toBe("/403?de=%2Fapp%2Fsettings%2Ftags");
  });

  it("sem caminho ou com caminho inválido cai em /403 simples", () => {
    expect(urlDo403(null)).toBe("/403");
    expect(urlDo403("")).toBe("/403");
    expect(urlDo403("//evil.com")).toBe("/403");
    expect(urlDo403("http://evil.com")).toBe("/403");
  });
});

describe("urlSemAcesso (x-pathname do proxy)", () => {
  beforeEach(() => {
    h.semContexto = false;
    h.pathname = "/app/settings/tags";
  });

  it("usa o caminho que o proxy gravou", async () => {
    expect(await urlSemAcesso()).toBe("/403?de=%2Fapp%2Fsettings%2Ftags");
  });

  it("sem cabeçalho, ou fora de uma requisição, cai em /403 e nunca lança", async () => {
    h.pathname = null;
    expect(await urlSemAcesso()).toBe("/403");
    h.semContexto = true;
    expect(await urlSemAcesso()).toBe("/403");
  });
});

describe("telaDeOrigem", () => {
  afterEach(() => vi.restoreAllMocks());

  it("usa `de` antes do referrer", () => {
    vi.spyOn(document, "referrer", "get").mockReturnValue(`${window.location.origin}/app/outra`);
    expect(telaDeOrigem("/app", "/app/settings/tags")).toBe("/app/settings/tags");
  });

  it("`de` inválido é ignorado e o referrer do mesmo site vale", () => {
    vi.spyOn(document, "referrer", "get").mockReturnValue(`${window.location.origin}/app/outra`);
    expect(telaDeOrigem("/app", "//evil")).toBe("/app/outra");
  });

  it("sem `de` nem referrer, o padrão", () => {
    expect(telaDeOrigem("/app", null)).toBe("/app");
  });
});

describe("PedirAcesso com `de`", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function clicarEPegarCorpo(de?: string | null) {
    const f = vi.fn(async () => new Response(JSON.stringify({ data: { status: "enviado" } }), { status: 201 }));
    vi.stubGlobal("fetch", f);
    render(<PedirAcesso de={de} />);
    fireEvent.click(screen.getByRole("button", { name: "Pedir acesso" }));
    await waitFor(() => expect(f).toHaveBeenCalled());
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    return JSON.parse(init.body as string) as { tela: string };
  }

  it("manda a tela do `de`, mesmo com outro referrer", async () => {
    vi.spyOn(document, "referrer", "get").mockReturnValue(`${window.location.origin}/app/outra`);
    expect(await clicarEPegarCorpo("/app/settings/tags")).toEqual({ tela: "/app/settings/tags" });
  });

  it("sem `de`, cai no referrer do mesmo site", async () => {
    vi.spyOn(document, "referrer", "get").mockReturnValue(`${window.location.origin}/app/outra`);
    expect(await clicarEPegarCorpo(undefined)).toEqual({ tela: "/app/outra" });
  });

  it("`de` malicioso não vai ao servidor", async () => {
    expect(await clicarEPegarCorpo("//evil.com")).toEqual({ tela: "/app" });
  });
});

describe("rota: o servidor também recusa tela fora de /app e /admin", () => {
  it("valida o caminho com a mesma regra", () => {
    expect(corpoDoPedidoSchema.safeParse({ tela: "/app/x" }).success).toBe(true);
    expect(corpoDoPedidoSchema.safeParse({ tela: "/admin/sistema" }).success).toBe(true);
    expect(corpoDoPedidoSchema.safeParse({ tela: "//evil" }).success).toBe(false);
    expect(corpoDoPedidoSchema.safeParse({ tela: "http://evil.com" }).success).toBe(false);
    expect(corpoDoPedidoSchema.safeParse({ tela: "/login" }).success).toBe(false);
    expect(corpoDoPedidoSchema.safeParse({ tela: "" }).success).toBe(false);
  });
});
