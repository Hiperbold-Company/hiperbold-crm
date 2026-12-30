/**
 * O dreno da fila de remoção NÃO apaga a cópia atual de um material da empresa.
 *
 * `{org}/materiais/{material}-{arquivo}` é uma cópia só para todas as conversas;
 * anonimizar um contato a enfileirava e a apagava de todas. Mesmo desenho de
 * `campanha-imagem-dreno-nao-apaga-em-uso.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA = "99999999-9999-4999-8999-999999999999";
const MATERIAL = "33333333-3333-4333-8333-333333333333";
const ATUAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.pdf";
const ANTIGO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.pdf";
const COPIA = `${ORG}/materiais/${MATERIAL}-${ATUAL}`;

const h = vi.hoisted(() => ({
  fila: [] as Record<string, unknown>[],
  materiais: [] as Record<string, unknown>[],
  erroNaConsulta: false,
  removidos: [] as string[],
}));

vi.mock("@/lib/logger", () => ({ logger: { info: () => undefined, warn: () => undefined, error: () => undefined } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const filtros: [string, unknown][] = [];
      let patch: Record<string, unknown> | null = null;
      const q: Record<string, unknown> = {};
      for (const m of ["select", "order", "limit", "in", "neq"]) q[m] = () => q;
      q.eq = (c: string, v: unknown) => (filtros.push([c, v]), q);
      q.update = (p: Record<string, unknown>) => ((patch = p), q);
      q.then = (ok: (r: unknown) => unknown) => {
        if (tabela === "crm_materiais" && h.erroNaConsulta)
          return Promise.resolve({ data: null, error: { message: "fora" } }).then(ok);
        const todas = tabela === "crm_materiais" ? h.materiais : tabela === "storage_redaction_queue" ? h.fila : [];
        const r = todas.filter((l) => filtros.every(([c, v]) => l[c] === v));
        if (patch) for (const l of r) Object.assign(l, patch);
        return Promise.resolve({ data: r, error: null }).then(ok);
      };
      return q;
    },
    storage: { from: () => ({ remove: async (c: string[]) => (h.removidos.push(...c), { data: [], error: null }) }) },
  }),
}));

import { drainStorageRedactionQueue } from "@/lib/lgpd/storage-redaction-queue";

beforeEach(() => {
  h.fila = [
    // Com pedido LGPD de propósito: a cópia compartilhada é poupada também nele.
    { id: "q1", organization_id: ORG, request_id: "r1", bucket: "whatsapp-media", object_path: COPIA, attempts: 0, status: "pending" },
  ];
  h.materiais = [{ id: MATERIAL, organization_id: ORG, storage_path: `${ORG}/${ATUAL}` }];
  h.erroNaConsulta = false;
  h.removidos = [];
});

describe("dreno × cópia do material da empresa", () => {
  it("material existente com este arquivo: poupada", async () => {
    const stats = await drainStorageRedactionQueue();
    expect(h.removidos).toEqual([]);
    expect(h.fila[0]).toMatchObject({ status: "skipped", error_message: "material_da_empresa_em_uso", attempts: 1 });
    expect(stats).toMatchObject({ deleted: 0, skipped: 1 });
  });

  it.each([
    ["material excluído", []],
    ["arquivo trocado", [{ id: MATERIAL, organization_id: ORG, storage_path: `${ORG}/${ANTIGO}` }]],
    ["material de outra organização", [{ id: MATERIAL, organization_id: OUTRA, storage_path: `${OUTRA}/${ATUAL}` }]],
  ])("%s: apaga", async (_caso, materiais) => {
    h.materiais = materiais;
    await drainStorageRedactionQueue();
    expect(h.removidos).toEqual([COPIA]);
    expect(h.fila[0]!.status).toBe("deleted");
  });

  it("erro na consulta: fica para a próxima rodada", async () => {
    h.erroNaConsulta = true;
    await drainStorageRedactionQueue();
    expect(h.removidos).toEqual([]);
    expect(h.fila[0]).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("arquivo da pasta de uma conversa não é material: apaga", async () => {
    h.fila[0]!.object_path = `${ORG}/22222222-2222-4222-8222-222222222222/a.pdf`;
    await drainStorageRedactionQueue();
    expect(h.removidos).toHaveLength(1);
  });
});
