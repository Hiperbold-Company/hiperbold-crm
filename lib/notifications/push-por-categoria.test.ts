/**
 * Push por categoria: o leitor tolerante do metadata e o filtro no funil.
 *
 * A biblioteca `web-push` (a rede) e o banco são dublês; o leitor e o funil
 * (`web_push.ts`) são os de produção.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendNotification } = vi.hoisted(() => ({ sendNotification: vi.fn() }));

vi.mock("web-push", () => ({ default: { setVapidDetails: vi.fn(), sendNotification } }));
vi.mock("./vapid", () => ({
  vapidPronto: () => true,
  vapidPublica: () => "pub",
  vapidSubject: async () => "mailto:x@example.com",
}));
vi.mock("@/lib/env", () => ({ env: { VAPID_PRIVATE_KEY: "priv" } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { createAdminClient } from "@/lib/supabase/admin";

import {
  CHAVE_DO_PUSH_POR_CATEGORIA,
  lerPushPorCategoria,
  pushPorCategoriaPadrao,
  pushPorCategoriaSchema,
} from "./push-por-categoria";
import { NOTIFY_UI_CATEGORIES } from "./prefs";
import { enviarPushAoUsuario, enviarPushAQuemVeAConversa, enviarPushDaOrg } from "./web_push";

describe("lerPushPorCategoria: o metadata é dado alheio", () => {
  it("metadata ausente: todas as categorias ligadas", () => {
    for (const cru of [undefined, null, {}, { outra_chave: 1 }]) {
      const p = lerPushPorCategoria(cru);
      for (const c of NOTIFY_UI_CATEGORIES) expect(p[c], `${String(cru)} ${c}`).toBe(true);
    }
  });

  it("campo inválido volta ao padrão daquela categoria", () => {
    const p = lerPushPorCategoria({
      [CHAVE_DO_PUSH_POR_CATEGORIA]: { message: "não", task_due: 0, lead_won: null },
    });
    expect(p).toEqual(pushPorCategoriaPadrao());
    expect(lerPushPorCategoria({ [CHAVE_DO_PUSH_POR_CATEGORIA]: "texto" })).toEqual(pushPorCategoriaPadrao());
  });

  it("valores false são preservados, e o resto segue o padrão", () => {
    const p = lerPushPorCategoria({ [CHAVE_DO_PUSH_POR_CATEGORIA]: { message: false, task_due: true } });
    expect(p.message).toBe(false);
    expect(p.task_due).toBe(true);
    expect(p.lead_won).toBe(true);
  });

  it("a schema exige todas as categorias, só booleanas, sem chave a mais", () => {
    expect(pushPorCategoriaSchema.safeParse(pushPorCategoriaPadrao()).success).toBe(true);
    expect(pushPorCategoriaSchema.safeParse({ ...pushPorCategoriaPadrao(), message: "sim" }).success).toBe(false);
    const { task_due: _, ...semUma } = pushPorCategoriaPadrao();
    expect(pushPorCategoriaSchema.safeParse(semUma).success).toBe(false);
    expect(pushPorCategoriaSchema.safeParse({ ...pushPorCategoriaPadrao(), extra: true }).success).toBe(false);
  });
});

type Metadata = Record<string, unknown> | "erro" | "lanca";

const USUARIOS = ["u-ana", "u-bruno", "u-carla"] as const;
const endpoint = (u: string) => `https://fcm.googleapis.com/fcm/send/${u}`;

/** Banco falso: inscrições e vínculos de três pessoas, e o metadata de cada uma. */
function adminFalso(metadata: Partial<Record<string, Metadata>>) {
  const lidos: string[] = [];
  const inscricoes = USUARIOS.map((u, i) => ({
    id: `s${i}`,
    user_id: u,
    endpoint: endpoint(u),
    p256dh: "k",
    auth: "a",
    organization_id: "org-1",
  }));
  const tabelas: Record<string, Array<Record<string, unknown>>> = {
    push_subscriptions: inscricoes,
    user_organizations: USUARIOS.map((u) => ({ organization_id: "org-1", user_id: u, role: "agent", revoked_at: null })),
  };
  const admin = {
    auth: {
      admin: {
        getUserById: async (id: string) => {
          lidos.push(id);
          const m = metadata[id];
          if (m === "lanca") throw new Error("rede");
          if (m === "erro") return { data: { user: null }, error: { message: "falhou" } };
          return { data: { user: { id, user_metadata: m ?? {} } }, error: null };
        },
      },
    },
    rpc: async () => ({ data: inscricoes, error: null }),
    from: (tabela: string) => {
      if (tabela === "organizations") {
        const o = { select: () => o, eq: () => o, maybeSingle: async () => ({ data: { settings: {}, locale: "pt-BR" }, error: null }) };
        return o;
      }
      const filtros: Array<[string, unknown]> = [];
      const q = {
        select: () => q,
        delete: () => q,
        eq: (c: string, v: unknown) => {
          filtros.push([c, v]);
          return q;
        },
        is: (c: string, v: unknown) => {
          filtros.push([c, v]);
          return q;
        },
        then: (resolve: (r: unknown) => void) =>
          resolve({ data: (tabelas[tabela] ?? []).filter((l) => filtros.every(([c, v]) => l[c] === v)), error: null }),
      };
      return q;
    },
  };
  return { admin, lidos };
}

const payload = { title: "t", body: "b" } as never;
const enviados = () => sendNotification.mock.calls.map((c) => (c[0] as { endpoint: string }).endpoint).sort();
const BRUNO_SEM_TAREFA = { "u-bruno": { [CHAVE_DO_PUSH_POR_CATEGORIA]: { task_due: false } } };

beforeEach(() => {
  sendNotification.mockReset();
  sendNotification.mockResolvedValue(undefined);
});

describe("o funil respeita a categoria que a pessoa desligou", () => {
  it("enviarPushDaOrg com task_due: não envia a quem desligou, envia aos outros", async () => {
    const { admin } = adminFalso(BRUNO_SEM_TAREFA);
    const r = await enviarPushDaOrg("org-1", payload, { categoria: "task_due" }, admin as never);
    expect(r.sent).toBe(2);
    expect(enviados()).toEqual([endpoint("u-ana"), endpoint("u-carla")]);
  });

  it("enviarPushAoUsuario com task_due: quem desligou não recebe; quem não desligou recebe", async () => {
    const { admin } = adminFalso(BRUNO_SEM_TAREFA);
    vi.mocked(createAdminClient).mockReturnValue(admin as never);
    expect((await enviarPushAoUsuario("org-1", "u-bruno", payload, "task_due")).sent).toBe(0);
    expect((await enviarPushAoUsuario("org-1", "u-ana", payload, "task_due")).sent).toBe(1);
    expect(enviados()).toEqual([endpoint("u-ana")]);
  });

  it("outra categoria ligada: quem só desligou task_due recebe", async () => {
    const { admin } = adminFalso(BRUNO_SEM_TAREFA);
    await enviarPushDaOrg("org-1", payload, { categoria: "lead_won" }, admin as never);
    expect(enviados()).toEqual(USUARIOS.map(endpoint).sort());
  });

  it("sem categoria: envia a todos e nem lê o metadata", async () => {
    const { admin, lidos } = adminFalso(BRUNO_SEM_TAREFA);
    await enviarPushDaOrg("org-1", payload, {}, admin as never);
    expect(enviados()).toEqual(USUARIOS.map(endpoint).sort());
    expect(lidos).toEqual([]);
  });

  it("erro ou exceção na leitura do metadata: envia assim mesmo", async () => {
    const { admin } = adminFalso({ "u-ana": "erro", "u-bruno": "lanca" });
    await enviarPushDaOrg("org-1", payload, { categoria: "task_due" }, admin as never);
    expect(enviados()).toEqual(USUARIOS.map(endpoint).sort());
  });

  it("conversa com categoria message: quem desligou mensagem não recebe; uma leitura por pessoa", async () => {
    const { admin, lidos } = adminFalso({ "u-carla": { [CHAVE_DO_PUSH_POR_CATEGORIA]: { message: false } } });
    await enviarPushAQuemVeAConversa("org-1", "conv-1", payload, undefined, admin as never, "message");
    expect(enviados()).toEqual([endpoint("u-ana"), endpoint("u-bruno")]);
    expect([...lidos].sort()).toEqual([...USUARIOS]);
  });
});
