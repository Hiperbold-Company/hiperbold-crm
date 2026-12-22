import { beforeEach, describe, expect, it, vi } from "vitest";

import { contactPatchSchemaDoPais } from "@/lib/schemas/contacts";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => false,
  hashEmail: (e: string) => e,
}));
vi.mock("@/lib/contacts/cpf-do-contato", () => ({
  cifrarCpfDoContato: vi.fn(),
  idsComCpf: vi.fn(async () => ({ ids: new Set<string>(), error: null })),
  idsPorHashDeCpf: vi.fn(async () => ({ ids: [], error: null })),
  gravarCpfDoContatoPorUsuario: vi.fn(async () => null),
}));

const ORG = "c05e7a00-0000-4000-8000-000000000001";
const CONTATO = "c05e7a00-0000-4000-8000-0000000000c1";

let extras: Array<{ id: string }>;
let gravados: Array<Record<string, unknown>>;
let filtrosDosExtras: Array<[string, unknown]>;

const atual = {
  id: CONTATO,
  organization_id: ORG,
  is_anonymized: false,
  tags: [],
  phone_number: "+5511999998888",
  custom_fields: {},
  consent: {},
};

function cliente() {
  return {
    from: (tabela: string) => {
      if (tabela === "contact_phones") {
        const q = {
          eq: (coluna: string, valor: unknown) => {
            filtrosDosExtras.push([coluna, valor]);
            return q;
          },
          limit: async () => ({ data: extras, error: null }),
        };
        return { select: () => q };
      }
      return {
        select: () => {
          const q = { eq: () => q, maybeSingle: async () => ({ data: atual, error: null }) };
          return q;
        },
        update: (patch: Record<string, unknown>) => {
          gravados.push(patch);
          const q = { eq: () => q, select: () => q, maybeSingle: async () => ({ data: { ...atual, ...patch }, error: null }) };
          return q;
        },
      };
    },
    rpc: () => ({ then: (ok: (v: unknown) => unknown) => ok({ error: null }) }),
  };
}

async function apagarTelefone() {
  const { patchContactHandler } = await import("@/app/api/v1/contacts/_handler");
  return patchContactHandler(
    cliente() as never,
    { organization_id: ORG, actor: { type: "user", id: "c05e7a00-0000-4000-8000-0000000000a1" }, requestId: "req-1" },
    CONTATO,
    { phone_number: null },
  );
}

beforeEach(() => {
  extras = [];
  gravados = [];
  filtrosDosExtras = [];
});

describe("apagar o telefone principal do contato", () => {
  it("o PATCH aceita null e continua recusando vazio", () => {
    const schema = contactPatchSchemaDoPais(perfilDoPais("BR"));
    expect(schema.safeParse({ phone_number: null })).toMatchObject({ success: true, data: { phone_number: null } });
    expect(schema.safeParse({ phone_number: "" }).success).toBe(false);
    expect(schema.safeParse({ name: "Ana" }).data).not.toHaveProperty("phone_number");
  });

  it("sem telefone extra grava null", async () => {
    await apagarTelefone();
    expect(gravados).toEqual([expect.objectContaining({ phone_number: null })]);
    expect(filtrosDosExtras).toContainEqual(["organization_id", ORG]);
  });

  it("com telefone extra recusa com 409 e nada é gravado", async () => {
    extras = [{ id: "extra" }];
    await expect(apagarTelefone()).rejects.toMatchObject({ status: 409, code: "primary_phone_has_extras" });
    expect(gravados).toEqual([]);
  });
});
