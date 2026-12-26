// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";

import { enviarPushAoUsuario } from "@/lib/notifications/web_push";
import { GET } from "./route";

let admin: SupabaseClient;
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/cron/piso-ocioso", () => ({ recursoOcioso: async () => false }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin }));
vi.mock("@/lib/organizacao/operante", () => ({ idsDeOrgsParadas: async () => [] }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/notifications/web_push", () => ({ enviarPushAoUsuario: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function run(
  minutes: number[],
  overdue = false,
  inbox: Record<string, unknown>[] = [],
  orgOf: (i: number) => string = () => "org",
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T09:00:00Z"));
  const owner = "51520000-0000-4000-8000-000000000001";
  const tasks = minutes.map((offset, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    title: "Call back",
    status: "pending",
    due_date: new Date(Date.now() + offset * 60_000).toISOString(),
    organization_id: orgOf(i),
    assigned_to: owner,
  }));
  admin = createClient("http://database.test", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const { pathname, searchParams } = new URL(String(input));
        if (pathname.endsWith("/crm_tasks")) {
          // Apply the cursor and both date bounds before the limit, as PostgREST does.
          const after = searchParams.get("id")?.replace("gt.", "") ?? "";
          const rows = tasks.filter(({ id, due_date }) => id > after && searchParams.getAll("due_date").every((filter) => {
            const [op] = filter.split(".");
            const edge = filter.slice(filter.indexOf(".") + 1);
            if (op === "gt") return due_date > edge;
            if (op === "gte") return due_date >= edge;
            if (op === "lte") return due_date <= edge;
            return true;
          }));
          return Response.json(rows.slice(0, Math.min(1000, Number(searchParams.get("limit")))));
        }
        if (pathname.includes("/auth/")) {
          return Response.json({ id: owner, user_metadata: { lembretes_de_tarefa: { task_overdue: overdue } } });
        }
        if (pathname.endsWith("/user_organizations")) {
          return Response.json([...new Set(tasks.map((t) => t.organization_id))].map((organization_id) => ({ organization_id, user_id: owner })));
        }
        if (init?.method === "POST") {
          inbox.push(JSON.parse(String(init.body)));
          return new Response(null, { status: 201 });
        }
        if (String(input).length > 8192) return new Response(null, { status: 414 });
        // What earlier rounds already wrote is what blocks a second reminder.
        const refs = searchParams.get("ref_id") ?? "";
        return Response.json(inbox.filter((item) => refs.includes(String(item.ref_id))));
      },
    },
  });
  const response = await GET(new NextRequest("http://localhost/api/v1/cron/task-reminder"));
  expect(response.status).toBe(200);
  return { inbox, tasks, result: (await response.json()).data };
}

it("still notifies an upcoming task when recent overdue tasks fill a batch", async () => {
  const { inbox, tasks, result } = await run([...Array(200).fill(-60), 30]);
  expect(result).toMatchObject({ examinadas: 201, avisadas: 1 });
  expect(inbox).toEqual([expect.objectContaining({ ref_id: tasks[200]!.id, kind: "task_due" })]);
  expect(enviarPushAoUsuario).toHaveBeenCalledTimes(1);
});

it("includes the exact deadline once and examines the whole window", async () => {
  const { inbox, result } = await run([0, ...Array(201).fill(120)], true);
  expect(result).toMatchObject({ examinadas: 202, avisadas: 1 });
  expect(inbox).toEqual([expect.objectContaining({ kind: "task_overdue" })]);
});

it("keeps the history lookup within the gateway URL limit when both windows fill up", async () => {
  const { result } = await run([...Array(200).fill(-60), ...Array(200).fill(120)]);
  expect(result).toMatchObject({ examinadas: 400, avisadas: 0 });
});

it("caps what goes out per round, and the next round notifies the ones left behind", async () => {
  const minutes = [...Array(201).fill(30), 40];
  const first = await run(minutes);
  expect(first.result).toMatchObject({ examinadas: 202, avisadas: 200, pulados: { proxima_rodada: 2 } });
  const second = await run(minutes, false, first.inbox);
  expect(second.result).toMatchObject({ examinadas: 202, avisadas: 2, pulados: {} });
  expect(new Set(second.inbox.map((item) => item.ref_id)).size).toBe(202);
});

it("reads past the 1,000-row response cap", async () => {
  const { inbox, tasks, result } = await run([...Array(1000).fill(120), 30]);
  expect(result).toMatchObject({ examinadas: 1001, avisadas: 1 });
  expect(inbox).toEqual([expect.objectContaining({ ref_id: tasks[1000]!.id })]);
});

it("takes turns between organizations when the cap cuts the round", async () => {
  // The busy organization's 300 tasks are due earlier than the other one's single task.
  const { inbox } = await run([...Array(300).fill(20), 30], false, [], (i) => (i < 300 ? "busy" : "small"));
  expect(inbox).toHaveLength(200);
  expect(inbox.filter((item) => item.organization_id === "small")).toHaveLength(1);
});

it("stops before the scheduler gives up, and leaves the rest for the next round", async () => {
  vi.mocked(enviarPushAoUsuario).mockImplementation(async () => {
    vi.setSystemTime(Date.now() + 1_000);
    return undefined as never;
  });
  const { result } = await run(Array(100).fill(30));
  vi.mocked(enviarPushAoUsuario).mockReset();
  expect(result.avisadas).toBeLessThan(40);
  expect(result.avisadas + result.pulados.proxima_rodada).toBe(100);
});
