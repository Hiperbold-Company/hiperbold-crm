/** Um passo do reprocessamento que falha não impede os outros da mesma rodada. */
import { beforeEach, expect, it, vi } from "vitest";

const p = vi.hoisted(() => ({ efeitos: vi.fn(), qr: vi.fn(), canais: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/cron/piso-ocioso", () => ({ recursoOcioso: async () => false }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/audit", () => ({ audit: p.audit }));
vi.mock("@/lib/channels/refazer-efeitos", () => ({ refazerEfeitosPendentes: p.efeitos }));
vi.mock("@/lib/channels/reprocessar-arquivo-de-webhook", () => ({ reprocessarArquivoDeWebhooks: p.qr }));
vi.mock("@/lib/channels/reprocessar-canais", () => ({ reprocessarArquivoDosCanais: p.canais }));

import { GET } from "@/app/api/v1/cron/webhook-replay/route";

const chamar = () => GET(new Request("http://x/api/v1/cron/webhook-replay") as never);
const replay = (processadas: number) => ({ lidas: 1, processadas, ainda_falhando: 0, desistidas: 0 });

beforeEach(() => {
  vi.clearAllMocks();
  p.efeitos.mockResolvedValue({ efeitos_refeitos: 0, efeitos_ainda_falhando: 0 });
  p.qr.mockResolvedValue(replay(1));
  p.canais.mockResolvedValue(replay(2));
});

it("o primeiro passo cai: os outros rodam, o que fizeram é auditado e a resposta é 500", async () => {
  p.qr.mockRejectedValue(new Error("query_failed"));
  const res = await chamar();
  expect(res.status).toBe(500);
  expect(p.canais).toHaveBeenCalledTimes(1);
  expect(p.efeitos).toHaveBeenCalledTimes(1);
  expect(p.audit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ processadas: 2 }) }));
});

it("tudo certo: soma os passos e responde 200", async () => {
  const res = await chamar();
  expect(res.status).toBe(200);
  expect((await res.json()).data).toMatchObject({ lidas: 2, processadas: 3 });
});

it("o arquivo entra antes dos efeitos: o PARE guardado vale antes de pedir resposta da IA", async () => {
  await chamar();
  const ordem = [p.qr, p.canais, p.efeitos].map((f) => f.mock.invocationCallOrder[0]!);
  expect(ordem).toEqual([...ordem].sort((a, b) => a - b));
});
