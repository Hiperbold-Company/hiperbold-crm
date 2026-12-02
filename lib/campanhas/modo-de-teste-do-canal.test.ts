/**
 * A CONTAGEM QUE A TELA MOSTRA ANTES DE "INICIAR ENVIO".
 *
 * O que se prova aqui é a conta: com o número em modo de teste, `vao_falhar`
 * tem o tamanho da fila MENOS quem está na lista de teste (pelo telefone do
 * contato, o mesmo que a trava do envio compara); sem o modo de teste, não há
 * aviso. Sabotagem: desligar `preGoLiveAtivo` dentro de
 * `avisoDoModoDeTesteDoCanal` reprova "sem o modo de teste no canal".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { LIMITE_DE_LINHAS_LIDAS, TETO_DA_CONTAGEM, avisoDoModoDeTesteDoCanal } from "./modo-de-teste-do-canal";

type Linha = { contacts: { phone_number: string | null } | null };

const PRE_GO_LIVE = { ai_gate: "allowlist", ai_gate_mode: "pre_go_live", ai_test_phone_numbers: ["+5511999998888"] };

/** Um PostgREST de mentira: só as duas consultas que a função faz, com os filtros anotados. */
function banco(dados: { canal?: { metadata: unknown } | null; linhas?: Linha[]; erro?: boolean }) {
  const filtros: Array<[string, string, unknown]> = [];
  const paginas: Array<[number, number]> = [];
  const db = {
    filtros,
    paginas,
    from(tabela: string) {
      if (tabela === "channel_sessions") {
        const q = {
          select: () => q,
          eq: (coluna: string, valor: unknown) => (filtros.push([tabela, coluna, valor]), q),
          maybeSingle: async () => ({ data: dados.canal ?? null, error: null }),
        };
        return q;
      }
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => (filtros.push([tabela, coluna, valor]), q),
        order: () => q,
        range: async (de: number, ate: number) =>
          (paginas.push([de, ate]), dados.erro)
            ? { data: null, error: { message: "sem banco" } }
            : { data: (dados.linhas ?? []).slice(de, ate + 1), error: null },
      };
      return q;
    },
  };
  return db as unknown as SupabaseClient & { filtros: typeof filtros; paginas: typeof paginas };
}

const entrada = { organizationId: "org-1", channelSessionId: "sessao-1", campaignId: "campanha-1" };

function fila(quantos: number, testadores: number): Linha[] {
  return Array.from({ length: quantos }, (_, i) => ({
    contacts: { phone_number: i < testadores ? "+5511999998888" : `+551198888${String(1000 + i)}` },
  }));
}

describe("aviso do modo de teste antes do envio", () => {
  it("conta quem a trava vai recusar: a fila menos os testadores", async () => {
    const r = await avisoDoModoDeTesteDoCanal(banco({ canal: { metadata: PRE_GO_LIVE }, linhas: fila(3, 1) }), entrada);
    expect(r).toEqual({ vao_falhar: 2, mais_de: false });
  });

  it("o testador cadastrado sem o nono dígito também recebe (mesma regra da trava)", async () => {
    const linhas: Linha[] = [{ contacts: { phone_number: "+551199998888" } }, { contacts: { phone_number: null } }];
    const r = await avisoDoModoDeTesteDoCanal(
      banco({ canal: { metadata: { ...PRE_GO_LIVE, ai_test_phone_numbers: ["+5511999998888"] } }, linhas }),
      entrada,
    );
    // Contato sem telefone não passa pela trava: conta como falha.
    expect(r).toEqual({ vao_falhar: 1, mais_de: false });
  });

  it("atravessa a página de 1.000 do PostgREST — no teto exato, a conta ainda é exata", async () => {
    const r = await avisoDoModoDeTesteDoCanal(
      banco({ canal: { metadata: PRE_GO_LIVE }, linhas: fila(1200, 200) }),
      entrada,
    );
    expect(r).toEqual({ vao_falhar: TETO_DA_CONTAGEM, mais_de: false });
  });

  it("passando do teto, para de ler e diz 'mais de N' — sem contagem ilimitada", async () => {
    const db = banco({ canal: { metadata: PRE_GO_LIVE }, linhas: fila(50_000, 0) });
    const r = await avisoDoModoDeTesteDoCanal(db, entrada);
    expect(r).toEqual({ vao_falhar: TETO_DA_CONTAGEM, mais_de: true });
    // Parou na segunda página (a falha nº 1.001 está nela), nunca nas 50.
    expect(db.paginas).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it("fila quase toda na lista de teste: a leitura também tem teto de linhas", async () => {
    // 1 em cada 10 falha: em 20.000 linhas seriam 2.000, mas a leitura para no limite.
    const linhas: Linha[] = Array.from({ length: 20_000 }, (_, i) => ({
      contacts: { phone_number: i % 10 === 0 ? `+551198888${String(1000 + (i % 9000))}` : "+5511999998888" },
    }));
    const db = banco({ canal: { metadata: PRE_GO_LIVE }, linhas });
    const r = await avisoDoModoDeTesteDoCanal(db, entrada);
    expect(r).toEqual({ vao_falhar: LIMITE_DE_LINHAS_LIDAS / 10, mais_de: true });
    expect(db.paginas.length * 1000).toBe(LIMITE_DE_LINHAS_LIDAS);
  });

  it("limite de linhas lido sem ninguém fora da lista e com fila sobrando: aviso sem número, nunca null", async () => {
    // As primeiras 5.000 estão todas na lista de teste; quem falharia vem depois do limite.
    const linhas: Linha[] = [
      ...Array.from({ length: LIMITE_DE_LINHAS_LIDAS }, () => ({ contacts: { phone_number: "+5511999998888" } })),
      ...Array.from({ length: 3000 }, (_, i) => ({ contacts: { phone_number: `+551197777${String(1000 + i)}` } })),
    ];
    const db = banco({ canal: { metadata: PRE_GO_LIVE }, linhas });
    const r = await avisoDoModoDeTesteDoCanal(db, entrada);
    expect(r).toEqual({ vao_falhar: 0, mais_de: false, nao_conferido: true });
    expect(db.paginas.length * 1000).toBe(LIMITE_DE_LINHAS_LIDAS);
  });

  it("sem o modo de teste no canal, não há aviso", async () => {
    const r = await avisoDoModoDeTesteDoCanal(banco({ canal: { metadata: { ai_gate: "open" } }, linhas: fila(5, 0) }), entrada);
    expect(r).toBeNull();
  });

  it("fila toda dentro da lista de teste: nada a avisar", async () => {
    const r = await avisoDoModoDeTesteDoCanal(banco({ canal: { metadata: PRE_GO_LIVE }, linhas: fila(4, 4) }), entrada);
    expect(r).toBeNull();
  });

  it("toda consulta filtra a organização (o cliente é admin)", async () => {
    const db = banco({ canal: { metadata: PRE_GO_LIVE }, linhas: fila(2, 0) });
    await avisoDoModoDeTesteDoCanal(db, entrada);
    expect(db.filtros).toContainEqual(["channel_sessions", "organization_id", "org-1"]);
    expect(db.filtros).toContainEqual(["campaign_recipients", "organization_id", "org-1"]);
    expect(db.filtros).toContainEqual(["campaign_recipients", "status", "pending"]);
  });

  it("canal inexistente, sem número ou leitura com erro: sem aviso, e sem derrubar a tela", async () => {
    expect(await avisoDoModoDeTesteDoCanal(banco({ canal: null, linhas: fila(2, 0) }), entrada)).toBeNull();
    expect(
      await avisoDoModoDeTesteDoCanal(banco({ canal: { metadata: PRE_GO_LIVE }, linhas: fila(2, 0) }), {
        ...entrada,
        channelSessionId: null,
      }),
    ).toBeNull();
    expect(await avisoDoModoDeTesteDoCanal(banco({ canal: { metadata: PRE_GO_LIVE }, erro: true }), entrada)).toBeNull();
  });
});
