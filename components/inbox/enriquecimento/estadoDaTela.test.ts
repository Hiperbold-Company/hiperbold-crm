import { describe, expect, it } from "vitest";

import { estadoDaTela, type EntradaDoEstado } from "./estadoDaTela";

/**
 * Qual tela o bloco "Sobre a empresa" mostra — a regra pura, sem React.
 * Plano: ~/temp/2026-12-04/enriquecimento-design/plano-da-tela.md (seção 2).
 */
const status = (extra: Record<string, unknown> = {}) => ({
  pode_buscar: true,
  motivo_sem_busca: null,
  tem_chave_provedor: true,
  parcial: false,
  proxima_busca_em: null,
  limite_org_atingido: false,
  pode_atualizar: true,
  ...extra,
});

const dados = (extra: Record<string, unknown> = {}) => ({
  name: "Clínica Sorriso",
  fonte: "site" as const,
  coletado_em: "2026-12-04T12:00:00.000Z",
  parcial: false,
  ...extra,
});

const base = (extra: Partial<EntradaDoEstado> = {}): EntradaDoEstado => ({
  anonimizado: false,
  carregando: false,
  erroAoCarregar: false,
  enrichment: null,
  status: status(),
  buscando: false,
  erroDaBusca: null,
  ...extra,
});

describe("estadoDaTela", () => {
  it("contato anonimizado: o bloco não aparece", () => {
    expect(estadoDaTela(base({ anonimizado: true, enrichment: dados() })).tipo).toBe("oculto");
  });

  it("erro ao carregar vence tudo, menos o anonimizado", () => {
    expect(estadoDaTela(base({ erroAoCarregar: true, enrichment: dados() })).tipo).toBe("erro_ao_carregar");
  });

  it("carregando sem dados: esqueleto", () => {
    expect(estadoDaTela(base({ carregando: true, status: null })).tipo).toBe("carregando");
  });

  it("⭐ sem dados e pode buscar: o botão (estado vazio)", () => {
    expect(estadoDaTela(base()).tipo).toBe("vazio");
  });

  it("sem status (a leitura falhou mole): ainda oferece o botão; a rota decide", () => {
    expect(estadoDaTela(base({ status: null })).tipo).toBe("vazio");
  });

  it("⭐ buscando sem dados", () => {
    expect(estadoDaTela(base({ buscando: true })).tipo).toBe("buscando");
  });

  it("⭐ sem como buscar: carrega o motivo do status", () => {
    const e = estadoDaTela(
      base({ status: status({ pode_buscar: false, motivo_sem_busca: "sem_email_corporativo_nem_empresa" }) }),
    );
    expect(e).toMatchObject({ tipo: "sem_como_buscar", motivo: "sem_email_corporativo_nem_empresa" });
  });

  it("sem chave e sem e-mail corporativo: o outro motivo", () => {
    const e = estadoDaTela(
      base({ status: status({ pode_buscar: false, motivo_sem_busca: "sem_chave_e_sem_email", tem_chave_provedor: false }) }),
    );
    expect(e).toMatchObject({ tipo: "sem_como_buscar", motivo: "sem_chave_e_sem_email" });
  });

  it("422 sem_dados na busca: vira 'sem como buscar' com o motivo do erro", () => {
    const e = estadoDaTela(base({ erroDaBusca: { codigo: "sem_dados", motivo: "sem_chave_e_sem_email" } }));
    expect(e).toMatchObject({ tipo: "sem_como_buscar", motivo: "sem_chave_e_sem_email" });
  });

  it("⭐ limite da empresa (pelo status ou pelo 429)", () => {
    expect(estadoDaTela(base({ status: status({ pode_buscar: false, limite_org_atingido: true }) })).tipo).toBe("limite_org");
    expect(estadoDaTela(base({ erroDaBusca: { codigo: "limite_org" } })).tipo).toBe("limite_org");
  });

  it("limite por hora (429): estado próprio, não o da empresa", () => {
    expect(estadoDaTela(base({ erroDaBusca: { codigo: "limite_hora" } })).tipo).toBe("limite_hora");
  });

  it("limite por hora: minutos arredondados para cima; sem prazo, null", () => {
    expect(estadoDaTela(base({ erroDaBusca: { codigo: "limite_hora" } }))).toEqual({ tipo: "limite_hora", minutos: null });
    expect(estadoDaTela(base({ erroDaBusca: { codigo: "limite_hora", retry_after_segundos: 61 } }))).toEqual({ tipo: "limite_hora", minutos: 2 });
    expect(estadoDaTela(base({ erroDaBusca: { codigo: "limite_hora", retry_after_segundos: 1 } }))).toEqual({ tipo: "limite_hora", minutos: 1 });
    expect(estadoDaTela(base({ erroDaBusca: { codigo: "limite_hora", retry_after_segundos: 3600 } }))).toEqual({ tipo: "limite_hora", minutos: 60 });
  });

  it("limite por hora com resultado: mantém o resultado e expõe o erro", () => {
    expect(estadoDaTela(base({ enrichment: dados(), erroDaBusca: { codigo: "limite_hora" } }))).toMatchObject({
      tipo: "resultado",
      erroAoAtualizar: { codigo: "limite_hora" },
    });
  });

  it("limite do contato sem dados: diz a data da próxima busca", () => {
    const e = estadoDaTela(base({ erroDaBusca: { codigo: "limite_contato", proxima_busca_em: "2026-12-11T12:00:00.000Z" } }));
    expect(e).toMatchObject({ tipo: "limite_contato", proxima_busca_em: "2026-12-11T12:00:00.000Z" });
  });

  it("⭐ falha (502 ou qualquer outro): erro da busca", () => {
    expect(estadoDaTela(base({ erroDaBusca: { codigo: "falhou" } })).tipo).toBe("erro_da_busca");
  });

  it("409 em andamento (clique duplo): continua como buscando", () => {
    expect(estadoDaTela(base({ erroDaBusca: { codigo: "em_andamento" } })).tipo).toBe("buscando");
  });

  it("⭐ busca paga que não achou nada: 'não encontrado' com a data, não o vazio", () => {
    const e = estadoDaTela(
      base({ status: status({ pode_buscar: false, proxima_busca_em: "2026-12-11T12:00:00.000Z" }) }),
    );
    expect(e).toMatchObject({ tipo: "nao_encontrado", proxima_busca_em: "2026-12-11T12:00:00.000Z" });
  });

  it("não encontrado, mas buscando de novo: buscando", () => {
    const e = estadoDaTela(
      base({ buscando: true, status: status({ pode_buscar: false, proxima_busca_em: "2026-12-11T12:00:00.000Z" }) }),
    );
    expect(e.tipo).toBe("buscando");
  });

  describe("com resultado", () => {
    it("⭐ resultado com fonte, data e Atualizar", () => {
      const e = estadoDaTela(base({ enrichment: dados() }));
      expect(e).toMatchObject({
        tipo: "resultado",
        fonte: "site",
        coletado_em: "2026-12-04T12:00:00.000Z",
        podeAtualizar: true,
        atualizando: false,
        parcial: false,
        erroAoAtualizar: null,
      });
    });

    it("⭐ atualizando mantém o resultado na tela", () => {
      expect(estadoDaTela(base({ enrichment: dados(), buscando: true }))).toMatchObject({
        tipo: "resultado",
        atualizando: true,
      });
    });

    it("⭐ erro ao atualizar mantém o resultado e expõe o erro", () => {
      expect(estadoDaTela(base({ enrichment: dados(), erroDaBusca: { codigo: "falhou" } }))).toMatchObject({
        tipo: "resultado",
        erroAoAtualizar: { codigo: "falhou" },
      });
    });

    it("parcial (sem chave do provedor): pelo dado ou pelo status", () => {
      expect(estadoDaTela(base({ enrichment: dados({ parcial: true }) }))).toMatchObject({ parcial: true });
      expect(estadoDaTela(base({ enrichment: dados(), status: status({ parcial: true }) }))).toMatchObject({ parcial: true });
    });

    it("limite do contato: sem Atualizar, com a data da próxima busca", () => {
      const e = estadoDaTela(
        base({
          enrichment: dados(),
          status: status({ pode_atualizar: false, proxima_busca_em: "2026-12-11T12:00:00.000Z" }),
        }),
      );
      expect(e).toMatchObject({ tipo: "resultado", podeAtualizar: false, proxima_busca_em: "2026-12-11T12:00:00.000Z" });
    });

    it("limite da empresa: sem Atualizar", () => {
      const e = estadoDaTela(base({ enrichment: dados(), status: status({ limite_org_atingido: true }) }));
      expect(e).toMatchObject({ tipo: "resultado", podeAtualizar: false });
    });

    it("dado da Prospecção (sem fonte nova): fonte 'busca' e data de collected_at", () => {
      const e = estadoDaTela(
        base({ enrichment: { name: "X", collected_at: "2026-11-01T00:00:00.000Z" } as never, status: null }),
      );
      expect(e).toMatchObject({ tipo: "resultado", fonte: "busca", coletado_em: "2026-11-01T00:00:00.000Z", podeAtualizar: false });
    });
  });
});
