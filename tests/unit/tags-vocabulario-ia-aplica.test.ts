/**
 * `POST /api/v1/tags/vocabulario` e a marca "IA aplica sozinha" (1046, achados
 * B5/B6 da auditoria da Leva 3), com a rota de verdade e dublês nas bordas
 * (sessão, papel, client da sessão, client admin com a função do banco):
 *
 *   - `definir_ia_aplica`: `nao_existe` vira 404; `sem_mudanca` é 200 SEM audit;
 *     `definida` audita;
 *   - a marca mora à parte, então acompanha as operações do vocabulário:
 *     renomear passa a marca ao nome novo; excluir e juntar tiram a do antigo.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000000e7";

const rpc = vi.hoisted(() => vi.fn());
const rpcAdmin = vi.hoisted(() => vi.fn());
const audit = vi.hoisted(() => vi.fn());

const USUARIO = { id: "u1", email: "m@example.com", is_platform_admin: false, support: null, idioma: "pt-BR" };

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: USUARIO, org: { orgId: ORG, role: "manager" } }),
}));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: async () => false }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: rpcAdmin }) }));
vi.mock("@/lib/audit", () => ({ audit }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));

import { POST } from "@/app/api/v1/tags/vocabulario/route";

function postar(corpo: unknown) {
  return POST(
    new NextRequest("http://localhost/api/v1/tags/vocabulario", {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "Content-Type": "application/json" },
    }),
  );
}

/** Dublê de `fn_definir_ia_aplica_etiqueta` sobre um conjunto de marcadas. */
function marcadasNoBanco(marcadas: Set<string>, vocabulario: Set<string>) {
  rpcAdmin.mockImplementation(async (fn: string, a: { p_org: string; p_tag: string; p_ligado: boolean }) => {
    if (fn !== "fn_definir_ia_aplica_etiqueta") return { data: null, error: null };
    expect(a.p_org).toBe(ORG);
    const chave = a.p_tag.trim().toLowerCase();
    if (a.p_ligado) {
      if (marcadas.has(chave)) return { data: "sem_mudanca", error: null };
      if (!vocabulario.has(chave)) return { data: "nao_existe", error: null };
      marcadas.add(chave);
      return { data: "definida", error: null };
    }
    if (!marcadas.delete(chave)) return { data: "sem_mudanca", error: null };
    return { data: "definida", error: null };
  });
}

const definicoes = () => rpcAdmin.mock.calls.filter((c) => c[0] === "fn_definir_ia_aplica_etiqueta").map((c) => c[1]);
const auditadasIa = () =>
  audit.mock.calls.filter((c) => (c[0] as { metadata?: { acao?: string } }).metadata?.acao === "definir_ia_aplica");

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockResolvedValue({ data: { alterados: 1 }, error: null });
});

describe("definir_ia_aplica", () => {
  it("nome fora do vocabulário: 404 etiqueta_inexistente, sem audit", async () => {
    marcadasNoBanco(new Set(), new Set(["vip"]));
    const res = await postar({ acao: "definir_ia_aplica", tag: "inventada", ia_aplica: true });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("etiqueta_inexistente");
    expect(audit).not.toHaveBeenCalled();
  });

  it("nada a mudar: 200 e NÃO audita", async () => {
    marcadasNoBanco(new Set(["vip"]), new Set(["vip"]));
    const res = await postar({ acao: "definir_ia_aplica", tag: "VIP", ia_aplica: true });
    expect(res.status).toBe(200);
    expect(audit).not.toHaveBeenCalled();
  });

  it("marcar de verdade audita e chama a função com 3 argumentos (sem teto)", async () => {
    marcadasNoBanco(new Set(), new Set(["vip"]));
    const res = await postar({ acao: "definir_ia_aplica", tag: "vip", ia_aplica: true });
    expect(res.status).toBe(200);
    expect(definicoes()).toEqual([{ p_org: ORG, p_tag: "vip", p_ligado: true }]);
    expect(auditadasIa()).toHaveLength(1);
  });
});

describe("a marca acompanha as operações do vocabulário", () => {
  it("renomear uma marcada: o nome novo herda a marca, o antigo perde", async () => {
    const marcadas = new Set(["vip"]);
    marcadasNoBanco(marcadas, new Set(["vip", "cliente-vip"]));
    const res = await postar({ acao: "renomear", tag: "vip", destino: "cliente-vip" });
    expect(res.status).toBe(200);
    expect([...marcadas]).toEqual(["cliente-vip"]);
  });

  it("renomear uma desmarcada não marca o nome novo", async () => {
    const marcadas = new Set<string>();
    marcadasNoBanco(marcadas, new Set(["vip", "cliente-vip"]));
    await postar({ acao: "renomear", tag: "vip", destino: "cliente-vip" });
    expect([...marcadas]).toEqual([]);
    expect(definicoes()).toEqual([{ p_org: ORG, p_tag: "vip", p_ligado: false }]);
  });

  it.each(["excluir", "juntar"] as const)("%s tira a marca do nome antigo (o destino do juntar mantém a dele)", async (acao) => {
    const marcadas = new Set(["vip"]);
    marcadasNoBanco(marcadas, new Set(["vip", "cliente"]));
    rpc.mockImplementation(async (fn: string) =>
      fn === "fn_vocabulario_de_tags_pagina"
        ? { data: { total: 1, items: [{ tag: "cliente", uso_em_contatos: 0, uso_em_leads: 0, uso_em_conversas: 0, em_regras: 0, cor: null, descricao: null, no_vocabulario: true }] }, error: null }
        : { data: { alterados: 1 }, error: null },
    );
    const corpo = acao === "juntar" ? { acao, tag: "vip", destino: "cliente" } : { acao, tag: "vip" };
    const res = await postar(corpo);
    expect(res.status).toBe(200);
    expect([...marcadas]).toEqual([]);
  });

  it("falha ao mover a marca não derruba a operação já feita", async () => {
    rpcAdmin.mockResolvedValue({ data: null, error: { code: "XX000", message: "fora" } });
    const res = await postar({ acao: "excluir", tag: "vip" });
    expect(res.status).toBe(200);
  });
});
