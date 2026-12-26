import { describe, expect, it } from "vitest";

import { recuperarPropostasTravadas } from "./route";

interface LinhaFalsa {
  id: string;
  organization_id: string;
  status: string;
  message_id?: string | null;
}

/**
 * Banco falso mínimo, mas que HONRA os filtros de verdade: o SELECT só
 * devolve linhas com `status = 'enviando'` (a sonda), e o UPDATE só toca
 * linha cujo status AINDA seja `enviando` no momento da escrita (a trava
 * atômica) — nunca as que a sonda listou. É essa diferença que prova o claim:
 * ignorar o `.eq("status","enviando")` do UPDATE faria o teste de corrida
 * (abaixo) reverter uma proposta que já tinha confirmado.
 *
 * `apósSelecionar` roda DEPOIS que a sonda já capturou seu retrato (mas antes
 * do UPDATE) — é o gancho que simula o ack chegando NO MEIO da rodada do cron.
 */
function bancoFalso(linhas: LinhaFalsa[], apósSelecionar?: () => void, mensagens: Record<string, string> = {}, falharLote?: number) {
  const avisos: Array<{ organization_id: string; ref_id: string }> = [];
  const tamanhosMensagens: number[] = [];
  const tamanhosAtualizacao: number[] = [];
  const admin = {
    from: (tabela: string) => {
      if (tabela === "messages") {
        return {
          select: () => ({
            in: async (_c: string, ids: string[]) => {
              tamanhosMensagens.push(ids.length);
              return { data: ids.filter((id) => id in mensagens).map((id) => ({ id, status: mensagens[id] })), error: null };
            },
          }),
        };
      }
      if (tabela === "crm_proposals") {
        return {
          select: () => {
            let cursor: string | null = null;
            const consulta = {
              eq: () => consulta,
              lt: () => consulta,
              order: () => consulta,
              gt: (_coluna: string, id: string) => { cursor = id; return consulta; },
              limit: async (max: number) => {
                const retrato = linhas
                  .filter((l) => l.status === "enviando" && (cursor === null || l.id > cursor))
                  .sort((a, b) => a.id.localeCompare(b.id))
                  .slice(0, max)
                  .map((l) => ({ id: l.id, organization_id: l.organization_id, message_id: l.message_id ?? null }));
                apósSelecionar?.();
                return { data: retrato, error: null };
              },
            };
            return consulta;
          },
          update: (_dados: unknown) => ({
            eq: (_org: string, orgId: string) => ({
            in: (_c: string, ids: string[]) => ({
              eq: (campo: string, valor: string) => ({
                select: async () => {
                  if (campo !== "status" || valor !== "enviando") throw new Error("UPDATE sem a trava .eq('status','enviando')");
                  tamanhosAtualizacao.push(ids.length);
                  if (tamanhosAtualizacao.length === falharLote) return { data: null, error: { message: "write failed" } };
                  const alvo = linhas.filter((l) => l.organization_id === orgId && ids.includes(l.id) && l.status === "enviando");
                  for (const l of alvo) l.status = "rascunho";
                  return { data: alvo.map((l) => ({ id: l.id })), error: null };
                },
              }),
            }),
            }),
          }),
        };
      }
      if (tabela === "agent_inbox_items") {
        return { insert: async (linha: { organization_id: string; ref_id: string }) => { avisos.push(linha); return { error: null }; } };
      }
      throw new Error(`tabela inesperada: ${tabela}`);
    },
  };
  return { admin: admin as never, avisos, linhas, tamanhosMensagens, tamanhosAtualizacao };
}

describe("recuperarPropostasTravadas", () => {
  it("volta a rascunho proposta presa em enviando ha mais de 5 minutos, sem reenviar nada", async () => {
    const { admin } = bancoFalso([{ id: "prop-1", organization_id: "org-1", status: "enviando" }]);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 1, revertidas: 1, organizations: 1 });
  });

  it("nao mexe em nada quando nao ha proposta presa", async () => {
    const { admin } = bancoFalso([]);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 0, revertidas: 0, organizations: 0 });
  });

  it("agrupa por organizacao: duas propostas da mesma org geram UM aviso, nao dois", async () => {
    const { admin, avisos } = bancoFalso([
      { id: "prop-1", organization_id: "org-1", status: "enviando" },
      { id: "prop-2", organization_id: "org-1", status: "enviando" },
    ]);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 2, revertidas: 2, organizations: 1 });
    expect(avisos.length).toBe(1);
  });

  it("corrida: a mensagem confirmou entre o SELECT e o UPDATE — a trava .eq('status','enviando') protege, não reverte", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando" }];
    const { admin, avisos } = bancoFalso(linhas, () => {
      linhas[0]!.status = "enviada"; // o ack chega ENTRE o SELECT e o UPDATE.
    });

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 1, revertidas: 0, organizations: 0 });
    expect(avisos.length).toBe(0);
    expect(linhas[0]!.status).toBe("enviada"); // continua enviada — não foi revertida.
  });

  it("mensagem ainda 'queued' (sem credencial, o agent-engine reagenda): nao reverte, nao e' presa de verdade (I1)", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando", message_id: "msg-1" }];
    const { admin, avisos } = bancoFalso(linhas, undefined, { "msg-1": "queued" });

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 1, revertidas: 0, organizations: 0 });
    expect(avisos.length).toBe(0);
    expect(linhas[0]!.status).toBe("enviando"); // continua tentando — não é presa de verdade.
  });

  it("mensagem 'failed' de verdade: reverte normalmente", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando", message_id: "msg-1" }];
    const { admin, avisos } = bancoFalso(linhas, undefined, { "msg-1": "failed" });

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 1, revertidas: 1, organizations: 1 });
    expect(avisos.length).toBe(1);
    expect(linhas[0]!.status).toBe("rascunho");
  });

  it("alcança a proposta presa que vem depois de 500 com a mensagem ainda na fila", async () => {
    const linhas: LinhaFalsa[] = Array.from({ length: 500 }, (_, i) => ({
      id: `a-${String(i).padStart(3, "0")}`, organization_id: "org-1", status: "enviando", message_id: `msg-${i}`,
    }));
    const mensagens = Object.fromEntries(linhas.map((l) => [l.message_id!, "queued"]));
    linhas.push({ id: "z-stuck", organization_id: "org-1", status: "enviando" });
    const { admin, avisos, tamanhosMensagens } = bancoFalso(linhas, undefined, mensagens);

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 501, revertidas: 1, organizations: 1 });
    expect(linhas[500]!.status).toBe("rascunho");
    expect(linhas.slice(0, 500).every((l) => l.status === "enviando")).toBe(true);
    expect(Math.max(...tamanhosMensagens)).toBeLessThanOrEqual(100);
    expect(avisos).toHaveLength(1);
  });

  it("limita a rodada a 500, grava em lotes e abre um aviso só por organização", async () => {
    const linhas: LinhaFalsa[] = Array.from({ length: 501 }, (_, i) => ({
      id: `a-${String(i).padStart(3, "0")}`, organization_id: "org-1", status: "enviando",
    }));
    const { admin, avisos, tamanhosAtualizacao } = bancoFalso(linhas);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 500, revertidas: 500, organizations: 1 });
    expect(linhas[500]!.status).toBe("enviando");
    expect(tamanhosAtualizacao).toEqual([100, 100, 100, 100, 100]);
    expect(avisos).toHaveLength(1);
  });

  it("conta só o que foi gravado e o aviso aponta para uma proposta de fato recuperada", async () => {
    const linhas: LinhaFalsa[] = Array.from({ length: 101 }, (_, i) => ({
      id: `a-${String(i).padStart(3, "0")}`, organization_id: "org-1", status: "enviando",
    }));
    const { admin, avisos } = bancoFalso(linhas, undefined, {}, 1);
    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 101, revertidas: 1, organizations: 1 });
    expect(linhas.slice(0, 100).every((l) => l.status === "enviando")).toBe(true);
    expect(avisos[0]).toMatchObject({ ref_id: "a-100" });
    expect(linhas[100]!.status).toBe("rascunho");
  });

  it("sem message_id (processo morreu antes de enviar): reverte normalmente", async () => {
    const linhas: LinhaFalsa[] = [{ id: "prop-1", organization_id: "org-1", status: "enviando", message_id: null }];
    const { admin } = bancoFalso(linhas);

    const result = await recuperarPropostasTravadas(admin, new Date(), "req-1");
    expect(result).toEqual({ scanned: 1, revertidas: 1, organizations: 1 });
  });
});
