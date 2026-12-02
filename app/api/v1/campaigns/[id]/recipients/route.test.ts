/**
 * O CÓDIGO DA FALHA VAI AO LADO DA FRASE.
 *
 * A tela da campanha só consegue oferecer o caminho para liberar o modo de
 * teste do número se a linha do destinatário disser QUE falha foi — o texto
 * cru não diz de quem é o modo nem onde mudar. Este teste prende as duas
 * pontas do payload: `codigo_da_falha` novo, e `motivo_da_falha` com a MESMA
 * frase de antes para os outros consumidores.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import {
  FRASES_DA_PLATAFORMA,
  TEXTO_DO_ACESSO_NAO_VERIFICADO,
  TEXTO_DO_MODO_DE_TESTE,
} from "@/lib/channels/erro-da-plataforma";
import { createClient } from "@/lib/supabase/server";

import { GET } from "./route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";

type Linha = Record<string, unknown>;

function destinatario(extra: Linha): Linha {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    contact_id: "44444444-4444-4444-8444-444444444444",
    channel_session_id: "55555555-5555-4555-8555-555555555555",
    status: "failed",
    eligibility_status: "eligible",
    exclusion_reason: null,
    sent_at: null,
    delivered_at: null,
    read_at: null,
    replied_at: null,
    opted_out_at: null,
    last_error_code: null,
    last_error_detail: null,
    created_at: "2026-11-28T12:00:00.000Z",
    contacts: { name: "Ana", display_name: null },
    ...extra,
  };
}

/** Client PostgREST de mentira: só a cadeia que a rota usa; anota os filtros. */
function bancada(linhas: Linha[], filtros: Array<[string, unknown]>) {
  const consulta: Record<string, unknown> = {};
  for (const metodo of ["order", "limit", "select", "or"]) consulta[metodo] = () => consulta;
  consulta.eq = (coluna: string, valor: unknown) => (filtros.push([coluna, valor]), consulta);
  consulta.then = (resolver: (valor: { data: Linha[]; error: null }) => unknown) =>
    Promise.resolve({ data: linhas, error: null }).then(resolver);
  return { from: () => consulta };
}

async function listar(linhas: Linha[], filtros: Array<[string, unknown]> = []) {
  vi.mocked(createClient).mockResolvedValue(bancada(linhas, filtros) as never);
  const resposta = await GET(
    new NextRequest(`http://localhost/api/v1/campaigns/${CAMPANHA}/recipients?limit=10`),
    { params: Promise.resolve({ id: CAMPANHA }) },
  );
  expect(resposta.status).toBe(200);
  const corpo = (await resposta.json()) as { data: Array<Record<string, unknown>> };
  return corpo.data;
}

describe("destinatários: o código da falha ao lado da frase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: "u1", idioma: "pt-BR" },
      org: { orgId: ORG, name: "Org", role: "manager" },
    } as never);
  });

  it("rodada achatou o código em send_failed: o texto da trava devolve pre_go_live, e a frase crua fica", async () => {
    const filtros: Array<[string, unknown]> = [];
    const [linha] = await listar(
      [destinatario({ last_error_code: "send_failed", last_error_detail: TEXTO_DO_MODO_DE_TESTE })],
      filtros,
    );
    expect(linha!.codigo_da_falha).toBe("pre_go_live");
    expect(linha!.motivo_da_falha).toBe(TEXTO_DO_MODO_DE_TESTE);
    expect(filtros).toContainEqual(["organization_id", ORG]);
  });

  it("código simbólico cru passa como está", async () => {
    const [linha] = await listar([
      destinatario({ last_error_code: "pre_go_live", last_error_detail: TEXTO_DO_MODO_DE_TESTE }),
    ]);
    expect(linha!.codigo_da_falha).toBe("pre_go_live");
  });

  it("acesso não verificado tem código próprio, também quando achatado", async () => {
    const [linha] = await listar([
      destinatario({ last_error_code: "send_failed", last_error_detail: TEXTO_DO_ACESSO_NAO_VERIFICADO }),
    ]);
    expect(linha!.codigo_da_falha).toBe("pre_go_live_indisponivel");
  });

  it("outra falha continua com o código e a frase de antes", async () => {
    const [linha] = await listar([
      destinatario({ last_error_code: "131050", last_error_detail: "Meta chose not to deliver" }),
    ]);
    expect(linha!.codigo_da_falha).toBe("131050");
    expect(linha!.motivo_da_falha).toBe(FRASES_DA_PLATAFORMA["131050"]);
  });

  it("falha sem código conhecido não vira modo de teste", async () => {
    const [linha] = await listar([
      destinatario({ last_error_code: "send_failed", last_error_detail: "O provedor caiu" }),
    ]);
    expect(linha!.codigo_da_falha).toBe("send_failed");
    expect(linha!.motivo_da_falha).toBe("O provedor caiu");
  });

  it("destinatário que não falhou não carrega código nem frase", async () => {
    const [linha] = await listar([destinatario({ status: "pending" })]);
    expect(linha!.codigo_da_falha).toBeNull();
    expect(linha!.motivo_da_falha).toBeNull();
  });
});
