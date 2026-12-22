import fs from "node:fs";
import path from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { abrirArquivoDoWebhook } from "@/lib/channels/arquivo-de-webhook";
import { capturarLoteDoHistorico, ehLoteDoHistorico, hashDoLote } from "@/lib/channels/meta/historico-captura";

/**
 * A CAPTURA do lote do histórico do app (D-172): reentrega da Meta não vira linha nova (o hash do
 * `value` é único por organização), e o corpo cru do lote não ganha uma segunda cópia sem prazo no
 * arquivo do webhook.
 */

const value = {
  messaging_product: "whatsapp",
  metadata: { display_phone_number: "15550783881", phone_number_id: "pn-1" },
  history: [{ metadata: { phase: 0, chunk_order: 1, progress: 100 }, threads: [] }],
};
const evento = { phoneNumberId: "pn-1", value } as unknown as Parameters<typeof capturarLoteDoHistorico>[2];
const dono = { organizationId: "org-1", channelSessionId: "s1" };

/** Banco que aplica o único `(organization_id, payload_sha256)` como o Postgres aplicaria. */
function bancoComUnico() {
  const linhas: Array<Record<string, unknown>> = [];
  const admin = {
    from: (tabela: string) => ({
      insert: async (linha: Record<string, unknown>) => {
        expect(tabela).toBe("meta_historico_lotes");
        if (linhas.some((l) => l.organization_id === linha.organization_id && l.payload_sha256 === linha.payload_sha256)) {
          return { error: { code: "23505", message: "duplicate key" } };
        }
        linhas.push(linha);
        return { error: null };
      },
    }),
  } as unknown as SupabaseClient;
  return { admin, linhas };
}

describe("capturarLoteDoHistorico · reentrega", () => {
  it("⭐ o mesmo lote duas vezes: uma linha só, e a segunda responde ok (2xx) como repetida", async () => {
    const { admin, linhas } = bancoComUnico();
    const primeira = await capturarLoteDoHistorico(admin, dono, evento);
    const segunda = await capturarLoteDoHistorico(admin, dono, evento);
    expect(primeira).toEqual({ ok: true, repetido: false });
    expect(segunda).toEqual({ ok: true, repetido: true });
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.payload_sha256).toBe(hashDoLote(value));
  });

  it("o mesmo lote em OUTRA organização não é repetido", async () => {
    const { admin, linhas } = bancoComUnico();
    await capturarLoteDoHistorico(admin, dono, evento);
    const outra = await capturarLoteDoHistorico(admin, { organizationId: "org-2", channelSessionId: "s2" }, evento);
    expect(outra).toEqual({ ok: true, repetido: false });
    expect(linhas).toHaveLength(2);
  });

  it("erro que não é de único continua falha (o webhook responde 503 e a Meta reentrega)", async () => {
    const admin = {
      from: () => ({ insert: async () => ({ error: { code: "57014", message: "timeout" } }) }),
    } as unknown as SupabaseClient;
    const r = await capturarLoteDoHistorico(admin, dono, evento);
    expect(r.ok).toBe(false);
  });

  it("o hash é estável para o mesmo conteúdo e muda com o conteúdo", () => {
    expect(hashDoLote(value)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDoLote(JSON.parse(JSON.stringify(value)))).toBe(hashDoLote(value));
    expect(hashDoLote({ ...value, history: [] })).not.toBe(hashDoLote(value));
  });
});

describe("ehLoteDoHistorico", () => {
  const corpo = (field: string) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field, value }] }] });

  it("reconhece o change `history` e só ele", () => {
    expect(ehLoteDoHistorico(corpo("history"))).toBe(true);
    expect(ehLoteDoHistorico(corpo("messages"))).toBe(false);
    // A palavra no TEXTO de uma mensagem não basta: o campo é que decide.
    expect(ehLoteDoHistorico(JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { t: '"history"' } }] }] }))).toBe(false);
    expect(ehLoteDoHistorico('{"history" quebrado')).toBe(false);
  });
});

describe("o arquivo do webhook não guarda o corpo cru do lote", () => {
  it("⭐ com `corpoOmitido`, a linha leva só motivo e tamanho, nenhum trecho da conversa", async () => {
    const gravadas: Array<Record<string, unknown>> = [];
    const admin = {
      from: () => ({
        insert: (linha: Record<string, unknown>) => {
          gravadas.push(linha);
          return { select: () => ({ maybeSingle: async () => ({ data: { id: "w1" }, error: null }) }) };
        },
      }),
    } as unknown as SupabaseClient;
    const cru = JSON.stringify({ entry: [{ changes: [{ field: "history", value: { segredo: "conversa de meses" } }] }] });
    await abrirArquivoDoWebhook(admin, {
      organizationId: "org-1",
      channelSessionId: "s1",
      provider: "x",
      rawBody: "",
      corpoOmitido: { motivo: "lote do histórico do app", bytes: Buffer.byteLength(cru, "utf8") },
      headers: new Headers(),
    });
    expect(gravadas).toHaveLength(1);
    expect(JSON.stringify(gravadas[0])).not.toContain("conversa de meses");
    expect(gravadas[0]?.payload_parsed).toBeNull();
    expect(String(gravadas[0]?.raw_body)).toContain("lote do histórico do app");
  });

  it("a entrada do canal omite o corpo quando o change é `history`", () => {
    // A ligação (quem decide omitir) mora em `_entrada-do-canal.ts`; montar a ingestão inteira num
    // unitário mediria os dublês. O que se trava aqui é que a decisão passa por `ehLoteDoHistorico`.
    const s = fs.readFileSync(path.resolve(__dirname, "../../app/api/v1/webhooks/_entrada-do-canal.ts"), "utf8");
    expect(s).toMatch(/const motivoDaOmissao = ehLoteDoHistorico\(rawBody\)\s*\? "lote do histórico do app"/);
    expect(s).toMatch(/rawBody: motivoDaOmissao \? "" : rawBody/);
    expect(s).toMatch(/corpoOmitido: \{ motivo: motivoDaOmissao/);
  });
});
