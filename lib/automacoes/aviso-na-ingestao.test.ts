/**
 * D-261: o aviso da automação ao atendente não entra no chat, nas duas pontas,
 * e a mensagem comum do mesmo número continua entrando.
 *
 * O banco é um falso EM MEMÓRIA que filtra de verdade (`eq`, `in`, `gte`, `lt`),
 * para o teste medir a regra de casamento e não a forma da consulta. Os ids
 * seguem os formatos reais de cada provedor (o wamid é montado com a mesma
 * estrutura dos wamid reais do repositório); os números são inventados.
 */
import { describe, expect, it } from "vitest";

import {
  JANELA_DO_CONTEUDO_MS,
  TABELA_DOS_AVISOS,
  chaveDaMensagemNoWhatsapp,
  ehAvisoAoAtendente,
  registrarConteudoDoAviso,
  registrarIdDoAviso,
} from "./aviso-na-ingestao";

type Linha = Record<string, unknown>;

function bancoEmMemoria(inicial: Record<string, Linha[]> = {}) {
  const tabelas: Record<string, Linha[]> = { [TABELA_DOS_AVISOS]: [], ...inicial };
  let falharLeitura = false;
  const admin = {
    from(tabela: string) {
      const filtros: Array<(l: Linha) => boolean> = [];
      let modo: "select" | "delete" = "select";
      const linhas = () => (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
      const b: Record<string, unknown> = {};
      Object.assign(b, {
        select: () => b,
        delete: () => ((modo = "delete"), b),
        eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), b),
        in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(l[c])), b),
        gte: (c: string, v: string) => (filtros.push((l) => String(l[c]) >= v), b),
        lt: (c: string, v: string) => (filtros.push((l) => String(l[c]) < v), b),
        maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
        upsert: async (novas: Linha[]) => {
          const t = (tabelas[tabela] ??= []);
          for (const n of novas) {
            const i = t.findIndex((l) => l.organization_id === n.organization_id && l.impressao === n.impressao);
            if (i >= 0) t[i] = n;
            else t.push(n);
          }
          return { error: null };
        },
        then: (r: (v: unknown) => unknown) => {
          if (modo === "delete") {
            const fora = new Set(linhas());
            tabelas[tabela] = (tabelas[tabela] ?? []).filter((l) => !fora.has(l));
            return r({ data: null, error: null });
          }
          if (falharLeitura && tabela === TABELA_DOS_AVISOS) {
            return r({ data: null, error: { code: "57014", message: "timeout" } });
          }
          return r({ data: linhas(), error: null });
        },
      });
      return b;
    },
  };
  return { admin: admin as never, tabelas, falhar: () => void (falharLeitura = true) };
}

const ORG = "00000000-0000-4000-8000-000000000001";
const OUTRA_ORG = "00000000-0000-4000-8000-000000000002";
const DA_EMPRESA = "sess-empresa";
const DA_ATENDENTE = "sess-atendente";
const FONE_DA_EMPRESA = "+5535991110000";
const FONE_DA_ATENDENTE = "+5535992220000";
const TEXTO_DO_AVISO = "Novo lead: Maria Souza, +5535993334444";
const ID = "3EB0C767D26A3A1E7E2E";

/** Mesma estrutura de um wamid real: telefone da outra ponta, marca de direção e o id. */
function wamid(telefone: string, id: string, saida: boolean): string {
  const fone = Buffer.from(telefone.replace(/\D/g, ""), "latin1");
  const idB = Buffer.from(id, "latin1");
  const bytes = Buffer.concat([
    Buffer.from([0x1c, 0x18, fone.length]),
    fone,
    Buffer.from([0x15, 0x02, 0x00, saida ? 0x11 : 0x12, 0x18, idB.length]),
    idB,
    Buffer.from([0x00]),
  ]);
  return `wamid.${bytes.toString("base64")}`;
}

describe("o id da mensagem no WhatsApp é o mesmo nas duas pontas", () => {
  it("wamid real do repositório: o id embutido", () => {
    expect(chaveDaMensagemNoWhatsapp("wamid.HBgLMTQxMjU1NTA4MjkVAgASGBQzQUNCNjk5RDUwNUZGMUZEM0VBRAA=")).toBe(
      "3ACB699D505FF1FD3EAD",
    );
    expect(chaveDaMensagemNoWhatsapp("wamid.HBgMNTk1OTkxNzMzNjg1FQIAERgSNDBFOTkzMUMxMEY4RjVERDZFAA==")).toBe(
      "40E9931C10F8F5DD6E",
    );
  });

  it("wamid de quem envia, de quem recebe, as duas pontes de QR reduzem ao mesmo id", () => {
    const formas = [
      wamid(FONE_DA_ATENDENTE, ID, true),
      wamid(FONE_DA_EMPRESA, ID, false),
      `true_553592220000@c.us_${ID}`,
      `false_553591110000@c.us_${ID}`,
      `false_123456789012345@lid_${ID}`,
      ID,
      `553591110000:${ID}`,
      ID.toLowerCase(),
    ];
    for (const f of formas) expect(chaveDaMensagemNoWhatsapp(f), f).toBe(ID);
  });

  it("sem id utilizável: nada", () => {
    expect(chaveDaMensagemNoWhatsapp(null)).toBeNull();
    expect(chaveDaMensagemNoWhatsapp("")).toBeNull();
    expect(chaveDaMensagemNoWhatsapp("wamid.HBgMNTUzMTk4OTY2Mzk4")).toBeNull();
  });
});

describe("(a) o aviso conhecido é descartado nas duas pontas", () => {
  it("texto pelo canal por QR: eco na conexão da empresa e entrada na da atendente", async () => {
    const { admin } = bancoEmMemoria();
    await registrarConteudoDoAviso(admin, {
      organizationId: ORG,
      channelSessionId: DA_EMPRESA,
      telefone: FONE_DA_ATENDENTE,
      texto: TEXTO_DO_AVISO,
    });
    await registrarIdDoAviso(admin, { organizationId: ORG, channelSessionId: DA_EMPRESA, externalId: ID });

    // Ponta 1: eco fromMe na conexão que enviou (a ponte de QR devolve o mesmo messageid).
    expect(
      await ehAvisoAoAtendente(admin, {
        organizationId: ORG,
        channelSessionId: DA_EMPRESA,
        direction: "outbound",
        externalId: ID,
        texto: TEXTO_DO_AVISO,
        telefoneDoDestino: FONE_DA_ATENDENTE,
      }),
    ).toBe(true);
    // Ponta 2: entrada na conexão da atendente (a outra ponte de QR compõe o id com o chat).
    expect(
      await ehAvisoAoAtendente(admin, {
        organizationId: ORG,
        channelSessionId: DA_ATENDENTE,
        direction: "inbound",
        externalId: `false_553591110000@c.us_${ID}`,
        texto: TEXTO_DO_AVISO,
        telefoneDoDestino: FONE_DA_ATENDENTE,
      }),
    ).toBe(true);
  });

  it("modelo pelo canal oficial: a entrada na conexão por QR da atendente casa pelo id do wamid", async () => {
    const { admin } = bancoEmMemoria();
    await registrarIdDoAviso(admin, {
      organizationId: ORG,
      channelSessionId: DA_EMPRESA,
      externalId: wamid(FONE_DA_ATENDENTE, ID, true),
    });
    expect(
      await ehAvisoAoAtendente(admin, {
        organizationId: ORG,
        channelSessionId: DA_ATENDENTE,
        direction: "inbound",
        externalId: ID,
        texto: "Novo lead: Maria Souza (modelo renderizado)",
      }),
    ).toBe(true);
  });

  it("o eco que chega ANTES de o envio devolver o id casa pelo conteúdo", async () => {
    const { admin } = bancoEmMemoria();
    await registrarConteudoDoAviso(admin, {
      organizationId: ORG,
      channelSessionId: DA_EMPRESA,
      telefone: FONE_DA_ATENDENTE,
      texto: TEXTO_DO_AVISO,
    });
    expect(
      await ehAvisoAoAtendente(admin, {
        organizationId: ORG,
        channelSessionId: DA_EMPRESA,
        direction: "outbound",
        externalId: "3EB0FFFFFFFFFFFF",
        texto: `${TEXTO_DO_AVISO}\r\n`,
        // O destino gravado sem o nono dígito: a mesma pessoa.
        telefoneDoDestino: "+553592220000",
      }),
    ).toBe(true);
  });
});

describe("(b) a mensagem comum do mesmo número continua entrando", () => {
  async function comAviso() {
    const banco = bancoEmMemoria({
      channel_sessions: [{ id: DA_ATENDENTE, organization_id: ORG, phone_number: FONE_DA_ATENDENTE }],
    });
    const agora = new Date("2026-12-21T12:00:00.000Z");
    await registrarConteudoDoAviso(
      banco.admin,
      { organizationId: ORG, channelSessionId: DA_EMPRESA, telefone: FONE_DA_ATENDENTE, texto: TEXTO_DO_AVISO },
      agora,
    );
    await registrarIdDoAviso(banco.admin, { organizationId: ORG, channelSessionId: DA_EMPRESA, externalId: ID }, agora);
    return { ...banco, agora };
  }

  it("outra mensagem da empresa para a atendente (outro id, outro texto) entra", async () => {
    const { admin, agora } = await comAviso();
    expect(
      await ehAvisoAoAtendente(
        admin,
        {
          organizationId: ORG,
          channelSessionId: DA_ATENDENTE,
          direction: "inbound",
          externalId: "3EB0AAAA22223333",
          texto: "Bom dia, chegou o lead da Maria?",
        },
        agora,
      ),
    ).toBe(false);
  });

  it("o mesmo texto, depois da janela do conteúdo, entra", async () => {
    const { admin, agora } = await comAviso();
    const depois = new Date(agora.getTime() + JANELA_DO_CONTEUDO_MS + 1000);
    expect(
      await ehAvisoAoAtendente(
        admin,
        {
          organizationId: ORG,
          channelSessionId: DA_ATENDENTE,
          direction: "inbound",
          externalId: "3EB0AAAA44445555",
          texto: TEXTO_DO_AVISO,
        },
        depois,
      ),
    ).toBe(false);
  });

  it("o mesmo texto ao mesmo número por OUTRA conexão da empresa é mensagem da equipe e entra", async () => {
    const { admin, agora } = await comAviso();
    const eco = (channelSessionId: string) =>
      ehAvisoAoAtendente(
        admin,
        {
          organizationId: ORG,
          channelSessionId,
          direction: "outbound",
          externalId: "3EB0BBBB88889999",
          texto: TEXTO_DO_AVISO,
          telefoneDoDestino: FONE_DA_ATENDENTE,
        },
        agora,
      );
    expect(await eco("sess-outra-da-empresa")).toBe(false);
    // Controle: o mesmo eco na conexão que ENVIOU continua descartado.
    expect(await eco(DA_EMPRESA)).toBe(true);
    // E a entrada na conexão da atendente segue casando, sem olhar a conexão de origem.
    expect(
      await ehAvisoAoAtendente(
        admin,
        {
          organizationId: ORG,
          channelSessionId: DA_ATENDENTE,
          direction: "inbound",
          externalId: "3EB0BBBB88889999",
          texto: TEXTO_DO_AVISO,
        },
        agora,
      ),
    ).toBe(true);
  });

  it("o mesmo texto chegando a OUTRO número não casa (o destino trava o conteúdo)", async () => {
    const { admin, agora } = await comAviso();
    expect(
      await ehAvisoAoAtendente(
        admin,
        {
          organizationId: ORG,
          channelSessionId: DA_EMPRESA,
          direction: "inbound",
          externalId: "3EB0AAAA66667777",
          texto: TEXTO_DO_AVISO,
          telefoneDoDestino: FONE_DA_EMPRESA,
        },
        agora,
      ),
    ).toBe(false);
  });

  it("o aviso de uma organização não descarta nada de outra", async () => {
    const { admin, agora } = await comAviso();
    expect(
      await ehAvisoAoAtendente(
        admin,
        {
          organizationId: OUTRA_ORG,
          channelSessionId: "sess-outra",
          direction: "inbound",
          externalId: ID,
          texto: TEXTO_DO_AVISO,
          telefoneDoDestino: FONE_DA_ATENDENTE,
        },
        agora,
      ),
    ).toBe(false);
  });

  it("leitura que falha deixa a mensagem entrar", async () => {
    const { admin, agora, falhar } = await comAviso();
    falhar();
    expect(
      await ehAvisoAoAtendente(
        admin,
        { organizationId: ORG, channelSessionId: DA_ATENDENTE, direction: "inbound", externalId: ID, texto: TEXTO_DO_AVISO },
        agora,
      ),
    ).toBe(false);
  });
});

describe("(c) remetente só com @lid, sem telefone", () => {
  it("casa pelo id, sem olhar o remetente", async () => {
    const { admin } = bancoEmMemoria();
    await registrarIdDoAviso(admin, { organizationId: ORG, channelSessionId: DA_EMPRESA, externalId: ID });
    expect(
      await ehAvisoAoAtendente(admin, {
        organizationId: ORG,
        channelSessionId: DA_ATENDENTE,
        direction: "inbound",
        externalId: `false_123456789012345@lid_${ID}`,
        texto: TEXTO_DO_AVISO,
      }),
    ).toBe(true);
  });

  it("sem o id (envio sem confirmação), casa pelo conteúdo e pelo número da PRÓPRIA conexão", async () => {
    const { admin } = bancoEmMemoria({
      channel_sessions: [{ id: DA_ATENDENTE, organization_id: ORG, phone_number: FONE_DA_ATENDENTE }],
    });
    await registrarConteudoDoAviso(admin, {
      organizationId: ORG,
      channelSessionId: DA_EMPRESA,
      telefone: FONE_DA_ATENDENTE,
      texto: TEXTO_DO_AVISO,
    });
    expect(
      await ehAvisoAoAtendente(admin, {
        organizationId: ORG,
        channelSessionId: DA_ATENDENTE,
        direction: "inbound",
        externalId: "3EB0BBBB00001111",
        texto: TEXTO_DO_AVISO,
      }),
    ).toBe(true);
  });
});

describe("o registro não guarda telefone nem texto", () => {
  it("só impressões sha256, e a poda leva o vencido da organização", async () => {
    const { admin, tabelas } = bancoEmMemoria({
      [TABELA_DOS_AVISOS]: [
        { organization_id: ORG, impressao: "velha", tipo: "id", created_at: "2026-12-01T00:00:00.000Z" },
        { organization_id: OUTRA_ORG, impressao: "de-outra", tipo: "id", created_at: "2026-12-01T00:00:00.000Z" },
      ],
    });
    await registrarConteudoDoAviso(
      admin,
      { organizationId: ORG, channelSessionId: DA_EMPRESA, telefone: FONE_DA_ATENDENTE, texto: TEXTO_DO_AVISO },
      new Date("2026-12-21T12:00:00.000Z"),
    );
    const linhas = tabelas[TABELA_DOS_AVISOS]!;
    expect(linhas.map((l) => l.impressao)).not.toContain("velha");
    expect(linhas.map((l) => l.impressao)).toContain("de-outra");
    const gravado = JSON.stringify(linhas);
    expect(gravado).not.toContain("Maria");
    expect(gravado).not.toContain("92220000");
    for (const l of linhas.filter((x) => x.organization_id === ORG)) expect(l.impressao).toMatch(/^[0-9a-f]{64}$/);
  });
});
