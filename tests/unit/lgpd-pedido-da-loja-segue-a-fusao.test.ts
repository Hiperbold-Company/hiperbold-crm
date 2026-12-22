/**
 * O pedido da Nuvemshop acha o cliente pelo id na loja, e a ficha com esse id pode ter sido
 * absorvida numa fusão. Anonimizar só ela concluía o pedido com nome e telefone intactos na
 * ficha ativa: o pedido tem de alcançar a principal, na mesma empresa.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type BancoEmMemoria, type Linha } from "../helpers/banco-em-memoria";

const ORG = "org-a";
const PEDIDO = "99999999-9999-4999-8999-999999999999";
let banco: BancoEmMemoria;
const cascata = vi.hoisted(() => vi.fn(async () => ({ alreadyAnonymized: true, counts: {}, mediaPaths: [] })));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/lgpd/redact-cascade", () => ({ cascadeRedactContact: cascata }));

import { findContactByExternalId } from "@/lib/lgpd/repository";
import { processLgpdRedact } from "@/workers/lgpd-redact-worker";

const ficha = (id: string, unidaEm: string | null, extra: Linha = {}): Linha => ({
  id, organization_id: ORG, source: "nuvemshop", source_metadata: {}, email_normalized: null, is_merged_into: unidaEm, ...extra,
});
const daLoja = { source_metadata: { nuvemshop_customer_id: "7" } };
const montar = (contacts: Linha[], pedido: Linha = {}) => {
  banco = criarBancoEmMemoria({
    contacts,
    organizations: [{ id: ORG, status: "active" }],
    lgpd_requests: [{ id: PEDIDO, organization_id: ORG, request_type: "redact", scope: "contact", status: "received", attempts: 0,
      received_at: "2026-12-01T00:00:00.000Z", contact_id: null, external_customer_id: "7", request_payload: {}, ...pedido }],
  });
};
const processar = () =>
  processLgpdRedact({
    id: "ev", organization_id: ORG, event_type: "lgpd.redact_received", entity_kind: "lgpd_request", entity_id: PEDIDO,
    payload: { request_id: PEDIDO, scope: "contact" }, metadata: {}, consumed_by: [], attempts: 0,
  });

beforeEach(() => cascata.mockClear());

describe("a ficha achada foi absorvida", () => {
  it("segue a cadeia até a principal, mesmo que ela não venha da loja", async () => {
    montar([ficha("velha", "meio", daLoja), ficha("meio", "ativa"), ficha("ativa", null, { source: "whatsapp" })]);
    expect(await findContactByExternalId(ORG, "7")).toEqual({ id: "ativa" });
  });

  it("a absorvida e a principal têm o mesmo id da loja: acha a principal, não desiste", async () => {
    montar([ficha("velha", "ativa", daLoja), ficha("ativa", null, daLoja)]);
    expect(await findContactByExternalId(ORG, "7")).toEqual({ id: "ativa" });
  });

  it("achada pelo e-mail, também segue", async () => {
    montar([ficha("velha", "ativa", { email_normalized: "x@example.test" }), ficha("ativa", null)]);
    expect(await findContactByExternalId(ORG, "7", "X@example.test ")).toEqual({ id: "ativa" });
  });

  it("não atravessa para a ficha de outra empresa", async () => {
    montar([ficha("velha", "vizinha", daLoja), ficha("vizinha", null, { organization_id: "org-b" })]);
    expect(await findContactByExternalId(ORG, "7")).toEqual({ id: "velha" });
  });

  it("um ciclo não prende o pedido", async () => {
    montar([ficha("a", "b", daLoja), ficha("b", "a")]);
    expect(await findContactByExternalId(ORG, "7")).toEqual({ id: "b" });
  });

  it("CONTROLE: duas fichas ativas com o mesmo id não escolhe nenhuma", async () => {
    montar([ficha("a", null, daLoja), ficha("b", null, daLoja)]);
    expect(await findContactByExternalId(ORG, "7")).toBeNull();
  });

  // Uma falha passageira não pode virar "essa pessoa não existe": a reentrega nunca refaria.
  it.each([
    ["pelo id da loja", 0],
    ["pelo e-mail", 1],
  ])("a consulta %s falha: lança, e não responde que não achou", async (_nome, qual) => {
    montar([]);
    let consulta = -1;
    const real = banco;
    const resposta = (erro: boolean) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "limit"]) q[m] = () => q;
      q.then = (ok: (r: unknown) => unknown) => ok(erro ? { data: null, error: { message: "conexão caiu" } } : { data: [], error: null });
      return q;
    };
    banco = { from: () => resposta(++consulta === qual) } as unknown as BancoEmMemoria;
    await expect(findContactByExternalId(ORG, "7", "x@example.test")).rejects.toThrow("conexão caiu");
    banco = real;
  });
});

describe("o worker", () => {
  it("anonimiza a principal, inclusive em pedido já gravado com a ficha absorvida", async () => {
    for (const contact_id of [null, "velha"]) {
      montar([ficha("velha", "ativa", daLoja), ficha("ativa", null, { source: "whatsapp" })], { contact_id });
      expect((await processar()).status).toBe("ok");
      expect(cascata).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: ORG, contactId: "ativa" }));
    }
  });

  it("principal já anonimizada, com ficha unida apagada agora: o pedido guarda a contagem", async () => {
    cascata.mockResolvedValueOnce({ alreadyAnonymized: true, counts: { fichas_unidas: 2 }, mediaPaths: ["a/b.jpg"] } as never);
    montar([ficha("ativa", null, daLoja)]);
    expect((await processar()).detail).toBe("already_anonymized");
    const { data } = await banco.from("lgpd_requests").select("*").eq("id", PEDIDO).maybeSingle();
    expect((data as Linha).cascaded_to).toEqual({ fichas_unidas: 2, media_queued: 1 });
  });
});
