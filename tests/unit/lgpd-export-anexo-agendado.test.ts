/** O arquivo do titular declara o anexo da mensagem agendada: nome, tipo e tamanho, nunca o caminho interno. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarBancoEmMemoria, type Linha } from "@/tests/helpers/banco-em-memoria";

let cliente: unknown;
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => cliente }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { copiaDoTitular } from "@/lib/lgpd/copia-do-titular";
import { collectExportData } from "@/lib/lgpd/export-collector";

const ORG = "org-a";
const CONTATO = "contato-a";
const agendada = (id: string, extra: Linha = {}): Linha => ({
  id, organization_id: ORG, conversation_id: "conv-a", contact_id: CONTATO, body: "segue", template: null,
  status: "agendada", send_at: "2026-12-23T12:00:00Z", created_at: "2026-12-22T12:00:00Z",
  media_storage_path: `${ORG}/conv-a/${id}.pdf`, media_filename: `${id}.pdf`, media_mime: "application/pdf",
  media_size_bytes: 1234, ...extra,
});

beforeEach(() => {
  const banco = criarBancoEmMemoria({
    organizations: [{ id: ORG, legal_name: "Empresa", display_name: "Empresa", dpo_email: null }],
    contacts: [{ id: CONTATO, organization_id: ORG, name: "Titular", created_at: "2026-09-01T00:00:00Z" }],
    conversations: [{ id: "conv-a", organization_id: ORG, contact_id: CONTATO }],
    scheduled_messages: [
      agendada("contrato"),
      agendada("pela-conversa", { contact_id: null }),
      agendada("vizinho", { contact_id: "outro", conversation_id: "conv-b" }),
    ],
  });
  // O banco em memória ignora a lista de colunas; aqui a agendada só volta com o que foi pedido, como no PostgREST.
  cliente = {
    rpc: async () => ({ data: null, error: null }),
    from: (tabela: string) => {
      const q = banco.from(tabela);
      if (tabela !== "scheduled_messages") return q;
      return {
        select: (colunas: string) => {
          const pedidas = colunas.split(",").map((c) => c.trim());
          const consulta = q.select(colunas);
          const then = consulta.then.bind(consulta);
          consulta.then = ((ok: (r: unknown) => unknown, falha: (e: unknown) => unknown) =>
            then((r) => ({
              ...r,
              data: ((r.data ?? []) as Linha[]).map((l) => Object.fromEntries(pedidas.map((c) => [c, l[c]]))),
            })).then(ok, falha)) as typeof consulta.then;
          return consulta;
        },
      };
    },
  };
});

describe("anexo da mensagem agendada no arquivo do titular", () => {
  it.each(["BR", "PT"] as const)("%s: leva nome, tipo e tamanho das mensagens dele, sem o caminho", async (pais) => {
    const data = await collectExportData({
      organizationId: ORG, requestId: "r1", contactId: CONTATO, externalCustomerId: null, pais,
    });
    const copia = copiaDoTitular(data, pais);
    const linhas = copia.scheduled_messages as Linha[];
    expect(linhas.map((l) => [l.media_filename, l.media_mime, l.media_size_bytes])).toEqual([
      ["contrato.pdf", "application/pdf", 1234],
      ["pela-conversa.pdf", "application/pdf", 1234],
    ]);
    expect(JSON.stringify(copia)).not.toContain("media_storage_path\":\"org-a/conv-a/contrato");
    expect(JSON.stringify(copia)).not.toContain("vizinho.pdf");
  });
});
