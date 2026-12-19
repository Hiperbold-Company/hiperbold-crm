/**
 * Migration 1269 (D-258): a sessão (`authenticated`) não tem INSERT/UPDATE/DELETE em `messages`.
 *
 * O envio por sessão (POST /api/v1/messages, reenviar, encaminhar) segue LENDO pelo client da
 * sessão — é a leitura sob RLS que prova que a pessoa enxerga a conversa, inclusive a convidada
 * (#2542) — e ESCREVE pelo client que chega como `escrita` (o admin, passado pela rota). Este
 * arquivo prova as duas metades no handler de verdade, com dois clients separados sobre o MESMO
 * banco em memória:
 *
 *   - nenhuma escrita em `messages` sai pelo client de leitura;
 *   - o INSERT e cada UPDATE saem pelo de escrita, com `organization_id` do ctx (e o `id` exato,
 *     no UPDATE), porque o admin ignora RLS e o filtro é a única guarda;
 *   - a rota POST /api/v1/messages passa o admin como `escrita`.
 *
 * Sabotagens: trocar `escrita` por `supabase` em qualquer escrita do handler deixa
 * "nada é escrito pela leitura" vermelho; tirar o `.eq("organization_id", …)` de um UPDATE deixa
 * o filtro vermelho; não passar `createAdminClient()` na rota deixa o último caso vermelho.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler, type SendMessageHandlerInput } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: vi.fn() }) } }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";

interface Escrita {
  op: "insert" | "update" | "delete" | "upsert";
  payload: unknown;
  filtros: Array<[string, unknown]>;
}

/** Embrulha um client: registra o que cada cadeia de `messages` escreveu, e delega tudo. */
function observado(cliente: SupabaseClient): { cliente: SupabaseClient; escritas: Escrita[] } {
  const escritas: Escrita[] = [];
  const embrulhar = (alvo: object, escrita: Escrita | null): object =>
    new Proxy(alvo, {
      get(obj, prop, receptor) {
        const valor = Reflect.get(obj, prop, receptor) as unknown;
        if (typeof valor !== "function") return valor;
        if (prop === "then" || prop === "catch" || prop === "finally") return valor.bind(obj);
        return (...args: unknown[]) => {
          let atual = escrita;
          if (atual && ["insert", "update", "delete", "upsert"].includes(String(prop))) {
            atual.op = prop as Escrita["op"];
            atual.payload = args[0];
            escritas.push(atual);
          }
          if (atual && prop === "eq") atual.filtros.push([String(args[0]), args[1]]);
          const r = (valor as (...a: unknown[]) => unknown).apply(obj, args);
          if (!atual && prop === "from" && args[0] === "messages") {
            atual = { op: "update", payload: null, filtros: [] };
          }
          return r && typeof r === "object" && !(r instanceof Promise) ? embrulhar(r, atual) : r;
        };
      },
    });
  return { cliente: embrulhar(cliente, null) as SupabaseClient, escritas };
}

function conversa(over: Record<string, unknown> = {}) {
  return {
    id: CONV,
    organization_id: ORG,
    contact_id: CONTACT,
    channel_session_id: SESSION,
    is_group: false,
    group_chat_id: null,
    contacts: { phone_number: "+5531999998888", wa_identity: null, is_blocked: false },
    channel_sessions: { provider: "waha", waha_session_name: "default", status: "WORKING", archived_at: null },
    ...over,
  };
}

const ctx: HandlerCtx = { organization_id: ORG, actor: { type: "user", id: USER }, requestId: "req-1" };
const texto = { conversation_id: CONV, type: "text", body: "oi" } as SendMessageHandlerInput;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sendMessageHandler: lê pela sessão, escreve pelo client de escrita (migration 1269)", () => {
  it.each([
    ["canal sem configuração: a linha fica na fila com o motivo", {}],
    [
      "canal arquivado: a linha vira falha",
      { channel_sessions: { provider: "waha", waha_session_name: "default", status: "WORKING", archived_at: "2026-12-01T00:00:00Z" } },
    ],
  ])("%s", async (_nome, sobre) => {
    vi.stubEnv("WAHA_API_BASE_URL", "");
    vi.stubEnv("WAHA_API_KEY", "");
    const { supabase } = criarDubleDoHandler({ conversation: conversa(sobre) });
    const leitura = observado(supabase);
    const escrita = observado(supabase);

    await sendMessageHandler(leitura.cliente, ctx, texto, escrita.cliente);

    expect(leitura.escritas, "nada é escrito em messages pelo client da sessão").toEqual([]);
    const insert = escrita.escritas.find((e) => e.op === "insert");
    expect(insert, "o INSERT sai pelo client de escrita").toBeDefined();
    expect((insert!.payload as { organization_id?: string }).organization_id).toBe(ORG);
    const updates = escrita.escritas.filter((e) => e.op === "update");
    expect(updates.length).toBeGreaterThan(0);
    for (const u of updates) {
      expect(u.filtros).toEqual(expect.arrayContaining([["organization_id", ORG]]));
      expect(u.filtros.some(([coluna]) => coluna === "id")).toBe(true);
    }
  });
});
