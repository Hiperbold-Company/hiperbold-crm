import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { decidirConteudo, lerModoDoCanal } from "@/lib/campanhas/conteudo-do-canal";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * A CRIAÇÃO REPASSA O AVISO DE IMAGEM À CONFERÊNCIA DO MODELO.
 *
 * A imagem da campanha só sobe depois que a campanha existe. Sem o aviso
 * `imagem_a_seguir`, a conferência do modelo na criação recusava o cabeçalho de
 * imagem sem origem — e o assistente travava (medido na produção em 10/12/2026).
 * Este arquivo prova só o fio: o corpo → `decidirConteudo({ imagemDaCampanha })`.
 * A regra do cabeçalho em si está em `campanha-imagem-preenche-cabecalho.test.ts`.
 *
 * Medir: `pnpm exec vitest run tests/unit/campanha-imagem-a-seguir-na-rota.test.ts`
 */

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/campanhas/conteudo-do-canal", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  lerModoDoCanal: vi.fn(),
  decidirConteudo: vi.fn(),
}));

const { POST } = await import("@/app/api/v1/campaigns/route");

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "33333333-3333-4333-8333-333333333333";

const CORPO = {
  name: "Teste com imagem",
  channel_session_id: CANAL,
  message_mode: "template",
  provider_template_name: "website_test_v1",
  provider_template_language: "en",
  provider_template_variables: { first_name: { kind: "contact_first_name" } },
  base_legal: "consent",
  audience_filter: { com_alguma_tag: ["vip"] },
};

function post(corpo: unknown) {
  return POST(
    new NextRequest("http://localhost/api/v1/campaigns", {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json" },
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createAdminClient).mockReturnValue({} as never);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u", idioma: "pt-BR", full_name: "F", email: "f@exemplo.com" },
    org: { orgId: ORG, name: "Org", role: "manager" },
  } as never);
  vi.mocked(lerModoDoCanal).mockResolvedValue({ existe: true, modo: "template" } as never);
  // A rota para logo depois da decisão: o que importa aqui é o que ela recebeu.
  vi.mocked(decidirConteudo).mockResolvedValue({
    ok: false,
    codigo: "campanha_modelo_inexistente",
    mensagem: "parou aqui",
    status: 422,
  } as never);
});

const recebido = () => vi.mocked(decidirConteudo).mock.calls[0]![1] as { imagemDaCampanha?: boolean };

describe("POST /campaigns × imagem_a_seguir", () => {
  it("⭐ com o aviso, a conferência do modelo sabe que a imagem vem", async () => {
    await post({ ...CORPO, imagem_a_seguir: true });
    expect(decidirConteudo).toHaveBeenCalledTimes(1);
    expect(recebido().imagemDaCampanha).toBe(true);
  });

  it("CONTROLE: sem o aviso, a conferência exige o cabeçalho (como antes)", async () => {
    await post(CORPO);
    expect(recebido().imagemDaCampanha).toBe(false);
  });
});
