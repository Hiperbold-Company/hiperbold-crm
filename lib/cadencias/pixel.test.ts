import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/v1/webhooks/cadencia-pixel/[token]/route";
const m = vi.hoisted(() => ({ ligado: vi.fn(), verificar: vi.fn(), rpc: vi.fn(), eq: vi.fn(), consentimento: false, destino: null as null | Record<string, string | null>, limite: vi.fn(), falha: vi.fn() }));
vi.mock("@/lib/cadencias/modulo", () => ({ cadenciasLigadas: m.ligado }));
vi.mock("@/lib/cadencias/token", () => ({ verifyCadenciaLink: m.verificar }));
vi.mock("@/lib/auth/rate-limit", () => ({ tokenFailureLimited: m.limite, registrarFalhaDeToken: m.falha }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: (tabela: string) => {
    const q = {
      select: () => q,
      eq: (campo: string, valor: string) => { m.eq(tabela, campo, valor); return q; },
      maybeSingle: async () => tabela === "email_cadence_recipients"
        ? { data: m.destino, error: null }
        : { data: { id: "inscricao", rastreio_consentido: m.consentimento }, error: null },
    };
    return q;
  },
  rpc: m.rpc,
}) }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
const abrir = () => GET({ headers: new Headers() } as NextRequest, { params: Promise.resolve({ token: "token-sintetico" }) });
beforeEach(() => {
  vi.clearAllMocks(); m.ligado.mockResolvedValue(true); m.verificar.mockReturnValue({ destinatario_id: "destinatario" });
  m.rpc.mockResolvedValue({ error: null }); m.limite.mockResolvedValue(false); m.consentimento = false;
  m.destino = { organization_id: "empresa", enrollment_id: "inscricao", passo_id: "email-1" };
});
describe("pixel só produz efeito com consentimento e módulo atuais", () => {
  it("sem autorização devolve imagem sem registrar abertura", async () => {
    const res = await abrir(); expect(res.headers.get("content-type")).toBe("image/gif"); expect(m.rpc).not.toHaveBeenCalled();
    expect(m.eq).toHaveBeenCalledWith("email_cadence_enrollments", "organization_id", "empresa");
  });
  it("desligado não consulta a inscrição nem chama RPC", async () => {
    m.ligado.mockResolvedValue(false); await abrir();
    expect(m.eq).not.toHaveBeenCalledWith("email_cadence_enrollments", expect.anything(), expect.anything()); expect(m.rpc).not.toHaveBeenCalled();
  });
  it("B2: empresa, inscrição e passo saem do destinatário gravado, nunca do token", async () => {
    m.consentimento = true; await abrir(); expect(m.verificar).toHaveBeenCalledWith("token-sintetico", "abertura");
    expect(m.eq).toHaveBeenCalledWith("email_cadence_recipients", "id", "destinatario");
    expect(m.rpc).toHaveBeenCalledWith("fn_cadencia_registrar_abertura", { p_enrollment_id: "inscricao", p_organization_id: "empresa", p_passo_id: "email-1" });
  });
  it("destinatário sem inscrição (negócio apagado) não conta", async () => {
    m.consentimento = true; m.destino = { organization_id: "empresa", enrollment_id: null, passo_id: "email-1" };
    await abrir(); expect(m.rpc).not.toHaveBeenCalled();
  });
  it("token inválido ou vencido debita o limite canônico, sem efeito de negócio", async () => {
    m.verificar.mockReturnValue(null); await abrir(); expect(m.falha).toHaveBeenCalledWith("token-sintetico"); expect(m.rpc).not.toHaveBeenCalled();
  });
});
