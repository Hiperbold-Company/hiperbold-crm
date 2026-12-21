/**
 * A queda que acontece com o time FORA do navegador.
 *
 * ─── O buraco que estes casos prendem ───────────────────────────────────────
 *
 * A Central e a faixa vermelha resolvem quem está com o CRM aberto. A queda
 * cara é a outra: 19h, ninguém olhando, número parado a noite inteira, e a
 * descoberta acontece pelo cliente reclamando no dia seguinte. O e-mail é o
 * único dos três avisos que chega até lá.
 *
 * Os casos cobrem o que faz esse aviso ser lido em vez de virar ruído:
 * quem recebe, que sai UMA vez por queda, que a volta também avisa, e que
 * nenhuma falha de envio derruba o vigia — que é o mesmo laço de todos os
 * tenants.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const enviados: { to: string | string[]; subject: string; text?: string }[] = [];
let respostaDoEnvio: { ok: boolean; error?: string } = { ok: true };

vi.mock("@/lib/email/roteador", () => ({
  sendEmail: vi.fn(async (args: { to: string | string[]; subject: string; text?: string }) => {
    enviados.push(args);
    return respostaDoEnvio;
  }),
}));

vi.mock("@/lib/branding/saida", async (original) => {
  const real = (await original()) as Record<string, unknown>;
  return {
    ...real,
    marcaDaSaida: vi.fn(async () => ({
      nome: "Hiperbold CRM",
      logoUrl: null,
      accent: "#2563eb",
      accentFg: "#ffffff",
      origens: { nome: "instalacao", cor: "instalacao" },
    })),
  };
});

import { avisarConexaoPorEmail } from "@/lib/channels/aviso-por-email";
import {
  ESPERA_PARA_EMAIL_DE_QUEDA_MS,
  METADATA_QUEDA_EM_CURSO,
  enviarEmailDeQuedaPendente,
  sincronizarSaudeDaConexao,
} from "@/lib/channels/health";

/** Vínculos da organização, na forma em que o banco os devolve. */
let membros: { user_id: string; role: string; revogado?: boolean }[] = [];
let donaDaSessao: string | null = null;
let emailPorUsuario: Record<string, string | null> = {};
let escalado: string | null = null;
/** `channel_sessions.metadata` da conexão: é onde mora a marca da queda em curso. */
let metadataDaSessao: Record<string, unknown> | null = null;

/** Uma queda aberta há `minutos`, cujo e-mail ainda não saiu. */
function quedaHa(minutos: number): Record<string, unknown> {
  return {
    [METADATA_QUEDA_EM_CURSO]: {
      desde: new Date(Date.now() - minutos * 60_000).toISOString(),
      titulo: 'WhatsApp "Comercial" fora do ar (FAILED)',
      corpo: null,
    },
  };
}

/**
 * Um Supabase de mentira que responde por TABELA — e que sabe filtrar por
 * papel, porque é justamente o filtro que este aviso não pode errar: mandar
 * "sua conexão caiu" para quem não pode reconectar é o ruído que ensina a
 * ignorar o alarme.
 */
function fakeAdmin() {
  const chain = (tabela: string) => {
    const filtros: Record<string, unknown> = {};
    const proxy: Record<string, unknown> = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "maybeSingle") {
            return async () => {
              if (tabela === "channel_sessions") {
                return { data: { owner_user_id: donaDaSessao, metadata: metadataDaSessao }, error: null };
              }
              if (tabela === "user_organizations") {
                // Só vínculo ATIVO (`revoked_at is null`) e da pessoa pedida.
                const m = membros.find(
                  (x) => x.user_id === filtros["user_id"] && (filtros["revoked_at"] !== null || !x.revogado),
                );
                const ativo = m && !m.revogado ? m : undefined;
                return { data: ativo ? { role: ativo.role } : null, error: null };
              }
              return {
                data:
                  tabela === "channel_session_health"
                    ? { escalated_status: escalado }
                    : { display_name: "Hiperbold" },
                error: null,
              };
            };
          }
          if (prop === "then") {
            return (ok: (v: unknown) => unknown) => {
              const linhas =
                tabela === "user_organizations"
                  ? membros
                      .filter((m) => !m.revogado && m.role === filtros["role"])
                      .map((m) => ({ user_id: m.user_id }))
                  : [{ id: "x" }];
              return ok({ data: linhas, error: null });
            };
          }
          return (...args: unknown[]) => {
            if (prop === "eq") filtros[String(args[0])] = args[1];
            if (prop === "is") filtros[String(args[0])] = args[1];
            return proxy;
          };
        },
      },
    ) as Record<string, unknown>;
    return proxy;
  };

  return {
    from: (t: string) => ({
      select: () => chain(t),
      insert: () => chain(t),
      update: () => chain(t),
      upsert: () => chain(t),
    }),
    auth: {
      admin: {
        getUserById: async (id: string) => ({
          data: { user: { email: emailPorUsuario[id] ?? null } },
        }),
      },
    },
  } as never;
}

beforeEach(() => {
  enviados.length = 0;
  respostaDoEnvio = { ok: true };
  escalado = null;
  metadataDaSessao = null;
  donaDaSessao = null;
  membros = [
    { user_id: "u-admin", role: "admin" },
    { user_id: "u-atendente", role: "agent" },
  ];
  emailPorUsuario = { "u-admin": "dono@empresa.com", "u-atendente": "atendente@empresa.com" };
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("quem recebe o aviso", () => {
  it("vai para o admin, e NÃO para quem não pode reconectar", async () => {
    const desfecho = await avisarConexaoPorEmail(fakeAdmin(), {
      organizationId: "org-1",
      apelido: "Comercial",
      evento: { tipo: "caiu", titulo: 'WhatsApp "Comercial" fora do ar', corpo: null },
    });

    expect(desfecho).toBe("enviado");
    expect(enviados).toHaveLength(1);
    expect(enviados[0]?.to).toEqual(["dono@empresa.com"]);
  });

  it("sem nenhum admin, não inventa destinatário", async () => {
    membros = [{ user_id: "u-atendente", role: "agent" }];

    expect(
      await avisarConexaoPorEmail(fakeAdmin(), {
        organizationId: "org-1",
        apelido: "Comercial",
        evento: { tipo: "caiu" },
      }),
    ).toBe("sem_destinatario");
    expect(enviados).toHaveLength(0);
  });

  it("leitura do admin que falha é FALHA (tenta de novo), não falta de destinatário", async () => {
    const admin = fakeAdmin() as unknown as { auth: { admin: { getUserById: unknown } } };
    admin.auth.admin.getUserById = async () => ({ data: { user: null }, error: { message: "timeout" } });

    expect(
      await avisarConexaoPorEmail(admin as never, {
        organizationId: "org-1",
        apelido: "Comercial",
        evento: { tipo: "caiu" },
      }),
    ).toBe("falhou");
    expect(enviados).toHaveLength(0);
  });

  it("o assunto diz QUAL número caiu — com dois ligados, 'caiu' obriga a adivinhar", async () => {
    await avisarConexaoPorEmail(fakeAdmin(), {
      organizationId: "org-1",
      apelido: "Comercial",
      evento: { tipo: "caiu" },
    });

    expect(enviados[0]?.subject).toContain("Comercial");
  });

  it("e-mail não configurado é estado normal, não falha", async () => {
    respostaDoEnvio = { ok: false, error: "not_configured" };

    expect(
      await avisarConexaoPorEmail(fakeAdmin(), {
        organizationId: "org-1",
        apelido: "Comercial",
        evento: { tipo: "caiu" },
      }),
    ).toBe("email_nao_configurado");
  });
});

describe("o aviso sai uma vez por queda, e a volta também avisa", () => {
  const sessao = { id: "sess-1", organization_id: "org-1", status: "FAILED" };
  const caiu = { reachable: true, status: "FAILED", detail: null };
  const viva = { reachable: true, status: "WORKING", detail: null };

  it("cai → a Central avisa, e o e-mail ainda NÃO sai (espera 30 min)", async () => {
    // Quedas que voltaram sozinhas em 5 min mandaram queda + volta de madrugada.
    expect(ESPERA_PARA_EMAIL_DE_QUEDA_MS).toBe(30 * 60_000);
    expect(await sincronizarSaudeDaConexao(fakeAdmin(), sessao, caiu, "Comercial")).toBe("avisado");
    expect(enviados).toHaveLength(0);
  });

  it("queda aberta há 35 min, e-mail ainda não enviado → sai UM e-mail de queda", async () => {
    escalado = "FAILED";
    metadataDaSessao = quedaHa(35);
    expect(await enviarEmailDeQuedaPendente(fakeAdmin(), sessao, "Comercial", metadataDaSessao)).toBe("enviado");
    expect(enviados).toHaveLength(1);
    expect(enviados[0]?.subject).toMatch(/desconectado/i);
  });

  it("queda aberta há 25 min → nada ainda", async () => {
    escalado = "FAILED";
    metadataDaSessao = quedaHa(25);
    expect(await enviarEmailDeQuedaPendente(fakeAdmin(), sessao, "Comercial", metadataDaSessao)).toBe("aguardando");
    expect(enviados).toHaveLength(0);
  });

  it("queda vencida mas o episódio já fechou → nada", async () => {
    escalado = null;
    metadataDaSessao = quedaHa(35);
    expect(await enviarEmailDeQuedaPendente(fakeAdmin(), sessao, "Comercial", metadataDaSessao)).toBe("nada");
    expect(enviados).toHaveLength(0);
  });

  it("segue caída → NENHUM e-mail novo", async () => {
    // Um alarme a cada 5 minutos é um alarme que se aprende a apagar sem ler.
    escalado = "FAILED";
    expect(await sincronizarSaudeDaConexao(fakeAdmin(), sessao, caiu, "Comercial")).toBe("ja_avisado");
    expect(enviados).toHaveLength(0);
  });

  it("voltou depois do e-mail de queda → avisa o desfecho, senão o alarme fica sem fim", async () => {
    escalado = "FAILED";
    const q = quedaHa(40)[METADATA_QUEDA_EM_CURSO] as Record<string, unknown>;
    metadataDaSessao = { [METADATA_QUEDA_EM_CURSO]: { ...q, email_enviado_em: new Date().toISOString() } };
    expect(await sincronizarSaudeDaConexao(fakeAdmin(), sessao, viva, "Comercial")).toBe("resolvido");
    expect(enviados).toHaveLength(1);
    expect(enviados[0]?.subject).toMatch(/voltou/i);
  });

  it("voltou ANTES do e-mail de queda → nenhum e-mail", async () => {
    escalado = "FAILED";
    metadataDaSessao = quedaHa(5);
    expect(await sincronizarSaudeDaConexao(fakeAdmin(), sessao, viva, "Comercial")).toBe("resolvido");
    expect(enviados).toHaveLength(0);
  });

  it("episódio anterior à regra (sem marca) → o 'voltou' sai, porque a queda foi avisada na abertura", async () => {
    escalado = "FAILED";
    metadataDaSessao = null;
    expect(await sincronizarSaudeDaConexao(fakeAdmin(), sessao, viva, "Comercial")).toBe("resolvido");
    expect(enviados.map((e) => e.subject).join()).toMatch(/voltou/i);
  });

  it("nunca esteve caída → nada de e-mail", async () => {
    expect(await sincronizarSaudeDaConexao(fakeAdmin(), sessao, viva, "Comercial")).toBe("sem_mudanca");
    expect(enviados).toHaveLength(0);
  });
});

describe("o envio não pode derrubar o vigia", () => {
  it("falha de e-mail não interrompe o envio atrasado do vigia", async () => {
    // O vigia roda de 5 em 5 minutos para TODAS as sessões de TODOS os tenants:
    // uma exceção aqui deixaria as conexões seguintes sem vigia nenhuma.
    const { sendEmail } = await import("@/lib/email/roteador");
    vi.mocked(sendEmail).mockRejectedValueOnce(new Error("rede caiu"));
    escalado = "FAILED";
    metadataDaSessao = quedaHa(35);

    expect(
      await enviarEmailDeQuedaPendente(
        fakeAdmin(),
        { id: "sess-1", organization_id: "org-1" },
        "Comercial",
        metadataDaSessao,
      ),
    ).toBe("falhou");
  });
});

describe("a dona da conexão também é avisada", () => {
  const input = (tipo: "caiu" | "voltou") => ({
    organizationId: "org-1",
    channelSessionId: "sess-1",
    apelido: "Comercial",
    evento: { tipo },
  });

  it("dona agent recebe um e-mail SEPARADO, sem o endereço dos admins", async () => {
    donaDaSessao = "u-atendente";

    expect(await avisarConexaoPorEmail(fakeAdmin(), input("caiu"))).toBe("enviado");

    expect(enviados).toHaveLength(2);
    const paraAdmins = enviados.find((e) => JSON.stringify(e.to).includes("dono@empresa.com"));
    const paraDona = enviados.find((e) => e.to === "atendente@empresa.com");
    expect(paraAdmins).toBeDefined();
    expect(paraDona).toBeDefined();
    expect(JSON.stringify(paraAdmins?.to)).not.toContain("atendente@empresa.com");
    expect(paraDona?.subject).toContain("Seu WhatsApp");
    expect(paraDona?.text).toContain("minha-conexao?reconectar=sess-1");
    expect(paraDona?.text).toContain("QR code");
    expect(paraDona?.text).not.toContain("dono@empresa.com");
  });

  it("dona que também é admin recebe UM e-mail só", async () => {
    donaDaSessao = "u-admin";

    await avisarConexaoPorEmail(fakeAdmin(), input("caiu"));

    expect(enviados).toHaveLength(1);
    expect(enviados[0]?.to).toEqual(["dono@empresa.com"]);
  });

  it("dona com vínculo revogado não recebe", async () => {
    donaDaSessao = "u-atendente";
    membros = [
      { user_id: "u-admin", role: "admin" },
      { user_id: "u-atendente", role: "agent", revogado: true },
    ];

    await avisarConexaoPorEmail(fakeAdmin(), input("caiu"));

    expect(enviados).toHaveLength(1);
    expect(enviados[0]?.to).toEqual(["dono@empresa.com"]);
  });

  it("conexão sem dona fica como antes: só os admins", async () => {
    donaDaSessao = null;

    await avisarConexaoPorEmail(fakeAdmin(), input("caiu"));

    expect(enviados).toHaveLength(1);
    expect(enviados[0]?.to).toEqual(["dono@empresa.com"]);
  });

  it("sem admin, a dona ainda recebe", async () => {
    donaDaSessao = "u-atendente";
    membros = [{ user_id: "u-atendente", role: "agent" }];

    expect(await avisarConexaoPorEmail(fakeAdmin(), input("caiu"))).toBe("enviado");
    expect(enviados).toHaveLength(1);
    expect(enviados[0]?.to).toBe("atendente@empresa.com");
  });

  it("falha no envio aos admins não impede o da dona, e vice-versa", async () => {
    donaDaSessao = "u-atendente";
    const { sendEmail } = await import("@/lib/email/roteador");

    vi.mocked(sendEmail).mockRejectedValueOnce(new Error("rede caiu"));
    expect(await avisarConexaoPorEmail(fakeAdmin(), input("caiu"))).toBe("enviado");
    expect(enviados.map((e) => e.to)).toEqual(["atendente@empresa.com"]);

    enviados.length = 0;
    vi.mocked(sendEmail).mockResolvedValueOnce({ ok: false, error: "boom" } as never);
    expect(await avisarConexaoPorEmail(fakeAdmin(), input("caiu"))).toBe("enviado");
    expect(enviados.map((e) => e.to)).toEqual(["atendente@empresa.com"]);

    enviados.length = 0;
    vi.mocked(sendEmail)
      .mockImplementationOnce(async (a) => {
        enviados.push(a);
        return { ok: true } as never;
      })
      .mockRejectedValueOnce(new Error("rede caiu"));
    expect(await avisarConexaoPorEmail(fakeAdmin(), input("caiu"))).toBe("enviado");
    expect(enviados).toHaveLength(1);
  });

  it("a volta também avisa a dona, com texto de volta", async () => {
    donaDaSessao = "u-atendente";

    await avisarConexaoPorEmail(fakeAdmin(), input("voltou"));

    expect(enviados).toHaveLength(2);
    const paraDona = enviados.find((e) => e.to === "atendente@empresa.com");
    expect(paraDona?.subject).toMatch(/voltou/i);
  });

  it("pelo envio atrasado do vigia: queda vencida avisa a dona", async () => {
    donaDaSessao = "u-atendente";
    escalado = "FAILED";
    metadataDaSessao = quedaHa(35);
    await enviarEmailDeQuedaPendente(
      fakeAdmin(),
      { id: "sess-1", organization_id: "org-1" },
      "Comercial",
      metadataDaSessao,
    );
    expect(enviados.map((e) => e.to)).toContain("atendente@empresa.com");
  });
});
