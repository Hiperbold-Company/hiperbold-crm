/**
 * GET /api/v1/cron/catalog-whatsapp-sync — sobre o mesmo banco em memória da rota. A regra da
 * rodada está provada lá; aqui, o que é só do cron: quem entra, quem é pulado, a falha que não
 * derruba as outras, o aviso na Central e a auditoria só com efeito.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Remoto from "@/lib/channels/catalogo-do-whatsapp";
import type { BancoEmMemoria } from "@/tests/helpers/banco-em-memoria";
import {
  CONEXAO_DA_OUTRA,
  fonteGravada,
  lojaEmMemoria,
  ORG,
  OUTRA_ORG,
  poolDaTrava,
  produtoDoWhatsApp,
  produtoGravado,
} from "@/tests/unit/helpers/loja-do-whatsapp";

const estado = vi.hoisted(() => ({
  banco: null as unknown,
  autorizado: true,
  ocioso: false,
  instalado: true,
  ocupadas: new Set<string>(),
  leitura: vi.fn(),
  audit: vi.fn(async (_entrada: unknown) => undefined),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.banco }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => estado.autorizado }));
vi.mock("@/lib/cron/piso-ocioso", () => ({ recursoOcioso: vi.fn(async () => estado.ocioso) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => estado.instalado) }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => poolDaTrava(estado.ocupadas) }));
vi.mock("@/lib/audit", () => ({ audit: estado.audit }));
vi.mock("@/lib/channels/catalogo-do-whatsapp", async (original) => ({
  ...(await original<typeof Remoto>()),
  lerCatalogoDoWhatsApp: estado.leitura,
}));

import { GET, sincronizarCatalogos } from "@/app/api/v1/cron/catalog-whatsapp-sync/route";

const banco = () => estado.banco as BancoEmMemoria;
const fonte = (org = ORG) => banco().tabelas.catalog_whatsapp_sources!.find((f) => f.organization_id === org)!;
const avisos = () => banco().tabelas.agent_inbox_items!;
const rodar = async () => {
  const res = await GET(new NextRequest("http://localhost/api/v1/cron/catalog-whatsapp-sync"));
  return { status: res.status, data: ((await res.json()) as { data?: { pulado?: string; fontes?: unknown[] } }).data };
};
const FALHOU = { ok: false, motivo: "este número está desconectado — reconecte em Conexões e tente de novo" };

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(estado, { autorizado: true, ocioso: false, instalado: true });
  estado.ocupadas.clear();
  estado.banco = lojaEmMemoria({ fontes: [fonteGravada()] });
  estado.leitura.mockResolvedValue({ ok: true, produtos: [produtoDoWhatsApp("1")] });
});

describe("portões", () => {
  it.each([
    ["sem o segredo", { autorizado: false }, 401, undefined],
    ["piso ocioso", { ocioso: true }, 200, "recurso_ocioso"],
    ["módulo desligado", { instalado: false }, 200, "modulo_desligado"],
  ])("%s: nada é lido", async (_nome, mudanca, status, pulado) => {
    Object.assign(estado, mudanca);
    const r = await rodar();
    expect(r.status).toBe(status);
    expect(r.data?.pulado).toBe(pulado);
    expect(estado.leitura).not.toHaveBeenCalled();
  });

  it("fonte desligada ou de empresa parada não entra", async () => {
    estado.banco = lojaEmMemoria({
      fontes: [
        fonteGravada({ ativo: false }),
        fonteGravada({ organization_id: OUTRA_ORG, organizations: { status: "suspended" }, "organizations.status": "suspended" }),
      ],
    });
    expect((await rodar()).data!.fontes).toEqual([]);
    expect(estado.leitura).not.toHaveBeenCalled();
  });

  it("rodada em andamento na tela: pula sem gravar falha", async () => {
    estado.ocupadas.add(`catalog-whatsapp-sync:${ORG}`);
    expect((await rodar()).data!.fontes).toEqual([{ organization_id: ORG, pulada: "rodada_em_andamento" }]);
    expect(fonte()).toMatchObject({ falhas_seguidas: 0, ultima_leitura_em: null });
  });

  it("batida sem tempo: a fonte fica para a próxima", async () => {
    const r = await sincronizarCatalogos(estado.banco as never, { requestId: "r", prazoDaBatida: 0 });
    expect(r).toEqual([{ organization_id: ORG, pulada: "sem_tempo_na_batida" }]);
  });
});

describe("rodada", () => {
  it("aplica, grava o resumo e audita só quando houve efeito", async () => {
    expect((await rodar()).data!.fontes).toEqual([expect.objectContaining({ organization_id: ORG, criados: 1 })]);
    expect(fonte()).toMatchObject({ falhas_seguidas: 0, ultimo_resumo: { criados: 1 } });
    expect(estado.audit).toHaveBeenCalledOnce();
    await rodar();
    expect(estado.audit).toHaveBeenCalledOnce();
  });

  it("uma empresa que falha não derruba a outra, e nada dela é desativado", async () => {
    estado.banco = lojaEmMemoria({
      produtos: [produtoGravado("5")],
      fontes: [fonteGravada(), fonteGravada({ organization_id: OUTRA_ORG, channel_session_id: CONEXAO_DA_OUTRA })],
    });
    estado.leitura.mockResolvedValueOnce(FALHOU);
    const { fontes } = (await rodar()).data!;
    expect(fontes).toEqual([
      { organization_id: ORG, falhou: FALHOU.motivo },
      expect.objectContaining({ organization_id: OUTRA_ORG, criados: 1 }),
    ]);
    expect(banco().tabelas.catalog_products!.find((p) => p.id === "linha-5")!.ativo).toBe(true);
    expect(fonte()).toMatchObject({ falhas_seguidas: 1, ultimo_erro: FALHOU.motivo });
  });

  it("a conexão passou para outro número: falha com o motivo, sem ler nem mexer em produto", async () => {
    estado.banco = lojaEmMemoria({ produtos: [produtoGravado("5")], fontes: [fonteGravada({ numero_lido: "5511911112222" })] });
    const antes = structuredClone(banco().tabelas.catalog_products);
    await rodar();
    expect(estado.leitura).not.toHaveBeenCalled();
    expect(banco().tabelas.catalog_products).toEqual(antes);
    expect(fonte()).toMatchObject({ falhas_seguidas: 1, numero_lido: "5511911112222" });
    expect(fonte().ultimo_erro).toContain("o número desta conexão mudou");
  });

  it("na 3ª falha seguida abre um aviso só, e o acerto o resolve", async () => {
    estado.leitura.mockResolvedValue(FALHOU);
    for (let i = 0; i < 5; i += 1) await rodar();
    expect(avisos()).toHaveLength(1);
    expect(avisos()[0]).toMatchObject({ organization_id: ORG, status: "open", ref_kind: "catalog_whatsapp_source" });
    expect(avisos()[0]!.body).toContain(FALHOU.motivo);
    estado.leitura.mockResolvedValue({ ok: true, produtos: [produtoDoWhatsApp("1")] });
    await rodar();
    expect(avisos()[0]!.status).toBe("resolved");
    expect(fonte()).toMatchObject({ falhas_seguidas: 0, ultimo_erro: null });
  });
});
