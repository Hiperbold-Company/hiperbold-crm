/**
 * O dreno da fila de remoção NÃO apaga a imagem atual de uma campanha (1091).
 *
 * A retenção de uma mensagem velha e a anonimização de um destinatário
 * enfileiram o caminho que a mensagem aponta — e a mensagem de campanha aponta
 * para a imagem que é de TODOS os destinatários. Enquanto a campanha a usa, ela
 * fica; a órfã sai normalmente.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "11111111-1111-4111-8111-111111111111";
const EM_USO = `${ORG}/campanhas/33333333-3333-4333-8333-333333333333/em-uso.jpg`;
const ORFA = `${ORG}/campanhas/33333333-3333-4333-8333-333333333333/orfa.jpg`;

const h = vi.hoisted(() => ({
  fila: [] as Record<string, unknown>[],
  campanhas: [] as Record<string, unknown>[],
  removidos: [] as string[],
}));

vi.mock("@/lib/logger", () => ({ logger: { info: () => undefined, warn: () => undefined, error: () => undefined } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const filtros: [string, unknown][] = [];
      let patch: Record<string, unknown> | null = null;
      const linhas = () =>
        (tabela === "campaigns" ? h.campanhas : tabela === "storage_redaction_queue" ? h.fila : []).filter((l) => filtros.every(([c, v]) => l[c] === v));
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.in = () => q;
      q.neq = () => q;
      q.eq = (c: string, v: unknown) => (filtros.push([c, v]), q);
      q.update = (p: Record<string, unknown>) => ((patch = p), q);
      q.then = (ok: (r: unknown) => unknown) => {
        const r = linhas();
        if (patch) for (const l of r) Object.assign(l, patch);
        return Promise.resolve({ data: r, error: null }).then(ok);
      };
      return q;
    },
    storage: {
      from: () => ({ remove: async (c: string[]) => (h.removidos.push(...c), { data: [], error: null }) }),
    },
  }),
}));

import { drainStorageRedactionQueue } from "@/lib/lgpd/storage-redaction-queue";

beforeEach(() => {
  h.fila = [
    { id: "q1", organization_id: ORG, bucket: "whatsapp-media", object_path: EM_USO, attempts: 0, status: "pending" },
    { id: "q2", organization_id: ORG, bucket: "whatsapp-media", object_path: ORFA, attempts: 0, status: "pending" },
  ];
  h.campanhas = [{ id: "c1", organization_id: ORG, media_storage_path: EM_USO }];
  h.removidos = [];
});

describe("dreno × imagem de campanha", () => {
  it("⭐ a imagem em uso fica (skipped), a órfã sai", async () => {
    const stats = await drainStorageRedactionQueue();
    expect(h.removidos).toEqual([ORFA]);
    expect(h.fila.find((l) => l.id === "q1")).toMatchObject({
      status: "skipped",
      error_message: "imagem_de_campanha_em_uso",
    });
    expect(h.fila.find((l) => l.id === "q2")!.status).toBe("deleted");
    expect(stats).toMatchObject({ deleted: 1, skipped: 1 });
  });

  it("a mesma imagem numa campanha de OUTRA organização não segura o arquivo desta", async () => {
    h.campanhas = [{ id: "c9", organization_id: "99999999-9999-4999-8999-999999999999", media_storage_path: EM_USO }];
    await drainStorageRedactionQueue();
    expect(h.removidos).toContain(EM_USO);
  });
});
