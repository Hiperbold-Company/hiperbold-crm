/**
 * "Enviar um teste para mim" (parte B da campanha): a regra da ação, com as
 * portas de leitura e de transporte como dublês — o que se prova é QUANDO o
 * envio é chamado, PARA ONDE e COM QUE TEXTO, e o que volta para a tela.
 */
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

// O teste para mim não passa pela cadeia do atendimento: se ela for chamada, o
// teste reprova (os dublês abaixo só existem para o módulo carregar sem rede).
const atendimento = vi.hoisted(() => ({
  enviar: vi.fn(async () => ({ status: "sent" })),
  origem: vi.fn(async () => ({ conversation_id: "conv-1" })),
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: atendimento.enviar }));
vi.mock("@/lib/atendimento/origem", () => ({ beginServiceAtOrigin: atendimento.origem }));

import { testarParaMimAcao, type CampanhaCarregada } from "@/lib/campanhas/acoes";
import type { CanalDoAviso } from "@/lib/escalacao/aviso-ao-suporte";
import { hashDoEndereco } from "@/lib/campanhas/exclusoes";
import {
  mascararTelefoneDoTeste,
  nomeDeQuemTesta,
  numeroVetadoNaOrganizacao,
  type PortasDoTesteParaMim,
} from "@/lib/campanhas/teste-para-mim";

const ORG = "org-da-sessao";
const USUARIO = { id: "user-da-sessao", nome: "Filipe Oliveira" };
const AGORA = new Date("2026-12-04T15:00:00Z");
const FUSO = "America/Sao_Paulo";

function campanha(extra: Partial<CampanhaCarregada> = {}): CampanhaCarregada {
  return {
    id: "c1",
    organization_id: ORG,
    name: "Convite",
    status: "ready",
    channel_session_id: "num-1",
    message_body: "Olá {{primeiro_nome}}, tudo bem?",
    message_mode: "text",
    base_legal: "consent",
    lia_ref: null,
    split_messages: false,
    ...extra,
  } as unknown as CampanhaCarregada;
}

const CANAL_OK: CanalDoAviso = { id: "num-1", status: "WORKING", archived_at: null, aceitaMensagemLivre: true };

function portas(
  opts: {
    whatsapp?: string | null;
    canal?: CanalDoAviso | null;
    falhaNoEnvio?: string;
    /** Falha só a partir deste balão (0 = o primeiro). */
    falhaNoBalao?: number;
    vetado?: boolean | "erro";
  } = {},
) {
  let balao = 0;
  const p = {
    whatsappDoUsuario: vi.fn(async () => (opts.whatsapp === undefined ? "+5511987651234" : opts.whatsapp)),
    numeroVetado: vi.fn(async () => {
      if (opts.vetado === "erro") throw new Error("banco fora");
      return opts.vetado === true;
    }),
    carregaCanal: vi.fn(async () => (opts.canal === undefined ? CANAL_OK : opts.canal)),
    transporte: {
      configurado: vi.fn(async () => true),
      resolveDestino: vi.fn(async (_o: string, _c: CanalDoAviso, tel: string) => `${tel.slice(1)}@c.us`),
      enviaTexto: vi.fn(async () => {
        const i = balao++;
        if (opts.falhaNoEnvio && i >= (opts.falhaNoBalao ?? 0)) throw new Error(opts.falhaNoEnvio);
        return { externalId: "ext-1" };
      }),
      enviaModelo: vi.fn(async () => ({ externalId: "ext-2" })),
    },
    pacing: {
      decide: vi.fn(async () => ({ liberado: true as const })),
      registraEnvio: vi.fn(async () => undefined),
    },
    pausaEntreBaloes: () => 0,
  };
  return p satisfies PortasDoTesteParaMim;
}

const admin = {} as never;

describe("testarParaMimAcao", () => {
  it("perfil sem WhatsApp: 422 perfil_sem_whatsapp e nada sai", async () => {
    const p = portas({ whatsapp: null });
    const r = await testarParaMimAcao(admin, campanha(), USUARIO, AGORA, FUSO, p);
    expect(r).toMatchObject({ ok: false, codigo: "perfil_sem_whatsapp", status: 422 });
    expect(r).not.toHaveProperty("baloesEnviados");
    expect(p.transporte.enviaTexto).not.toHaveBeenCalled();
  });

  it.each([
    ["fora de WORKING", { ...CANAL_OK, status: "STOPPED" }],
    ["arquivado", { ...CANAL_OK, archived_at: "2026-12-01T00:00:00Z" }],
    ["pausado pelo operador", { ...CANAL_OK, desativado: true }],
    ["inexistente", null],
  ])("número %s: 409 numero_desconectado e nada sai", async (_nome, canal) => {
    const p = portas({ canal: canal as CanalDoAviso | null });
    const r = await testarParaMimAcao(admin, campanha(), USUARIO, AGORA, FUSO, p);
    expect(r).toMatchObject({ ok: false, codigo: "numero_desconectado", status: 409 });
    expect(p.transporte.enviaTexto).not.toHaveBeenCalled();
    expect(p.pacing.registraEnvio).not.toHaveBeenCalled();
  });

  it("sucesso: manda para o WhatsApp do perfil, com o nome de quem clicou, e devolve o número mascarado", async () => {
    const p = portas();
    const r = await testarParaMimAcao(admin, campanha(), USUARIO, AGORA, FUSO, p);
    expect(r).toEqual({ ok: true, status: "sent", destino_mascarado: "(11) 9••••-1234" });
    // Organização e usuário são os que a ação recebeu (os da sessão).
    expect(p.whatsappDoUsuario).toHaveBeenCalledWith(ORG, USUARIO.id);
    expect(p.carregaCanal).toHaveBeenCalledWith(ORG, "num-1");
    expect(p.transporte.enviaTexto).toHaveBeenCalledWith(
      ORG,
      CANAL_OK,
      "5511987651234@c.us",
      "Olá Filipe, tudo bem?",
      null,
    );
    // Gastou uma do teto do número; e não abriu conversa nenhuma.
    expect(p.pacing.registraEnvio).toHaveBeenCalledTimes(1);
    expect(atendimento.origem).not.toHaveBeenCalled();
    expect(atendimento.enviar).not.toHaveBeenCalled();
  });

  it("campo do negócio sem reserva: recusa com teste_falhou; com reserva, sai a reserva", async () => {
    const sem = portas();
    const r1 = await testarParaMimAcao(admin, campanha({ message_body: "Oi {{lead.cidade}}" }), USUARIO, AGORA, FUSO, sem);
    expect(r1).toMatchObject({ ok: false, codigo: "teste_falhou", status: 422 });
    expect(sem.transporte.enviaTexto).not.toHaveBeenCalled();

    const com = portas();
    const r2 = await testarParaMimAcao(
      admin,
      campanha({ message_body: 'Oi, cliente de {{lead.cidade|"sua cidade"}}' }),
      USUARIO,
      AGORA,
      FUSO,
      com,
    );
    expect(r2).toMatchObject({ ok: true });
    expect((com.transporte.enviaTexto.mock.calls[0] as unknown[] | undefined)?.[3]).toBe("Oi, cliente de sua cidade");
  });

  it("o canal recusa o envio: falha com o motivo, e o teto do número não é gasto", async () => {
    const p = portas({ falhaNoEnvio: "recipient not on whatsapp" });
    const r = await testarParaMimAcao(admin, campanha(), USUARIO, AGORA, FUSO, p);
    expect(r).toMatchObject({ ok: false, codigo: "teste_falhou", baloesEnviados: 0 });
    expect((r as { mensagem: string }).mensagem).toMatch(/O envio de teste falhou/);
    expect(p.pacing.registraEnvio).not.toHaveBeenCalled();
  });

  it("envio parcial em balões: o primeiro saiu e o segundo falhou — recusa com baloesEnviados = 1", async () => {
    const p = portas({ falhaNoEnvio: "recipient not on whatsapp", falhaNoBalao: 1 });
    const r = await testarParaMimAcao(
      admin,
      campanha({ message_body: "Primeiro parágrafo.\n\nSegundo parágrafo.", split_messages: true }),
      USUARIO,
      AGORA,
      FUSO,
      p,
    );
    expect(p.transporte.enviaTexto).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ ok: false, codigo: "teste_falhou", baloesEnviados: 1 });
    expect(p.pacing.registraEnvio).toHaveBeenCalledTimes(1);
  });

  it("número que só aceita modelo, campanha de texto: recusa clara antes de tentar, nada sai", async () => {
    const p = portas({ canal: { ...CANAL_OK, aceitaMensagemLivre: false } });
    const r = await testarParaMimAcao(admin, campanha(), USUARIO, AGORA, FUSO, p);
    expect(r).toMatchObject({
      ok: false,
      codigo: "teste_falhou",
      status: 422,
      mensagem: "Este número só envia modelo aprovado agora.",
    });
    expect(r).not.toHaveProperty("baloesEnviados");
    expect(p.transporte.enviaTexto).not.toHaveBeenCalled();
    expect(p.pacing.decide).not.toHaveBeenCalled();
  });

  it("número de quem testa vetado (exclusão ou opt-out): recusa e nada sai", async () => {
    const p = portas({ vetado: true });
    const r = await testarParaMimAcao(admin, campanha(), USUARIO, AGORA, FUSO, p);
    expect(r).toMatchObject({
      ok: false,
      codigo: "teste_falhou",
      status: 422,
      mensagem: "Seu número está na lista de exclusão ou pediu para não receber.",
    });
    expect(p.numeroVetado).toHaveBeenCalledWith(ORG, "+5511987651234");
    expect(p.transporte.enviaTexto).not.toHaveBeenCalled();
  });

  it("conferência do veto falha: recusa (fecha), nada sai", async () => {
    const p = portas({ vetado: "erro" });
    const r = await testarParaMimAcao(admin, campanha(), USUARIO, AGORA, FUSO, p);
    expect(r).toMatchObject({ ok: false, codigo: "teste_falhou", status: 503 });
    expect(p.transporte.enviaTexto).not.toHaveBeenCalled();
  });

  it("ritmo do número sem folga: falha, nada sai", async () => {
    const p = portas();
    p.pacing.decide.mockResolvedValueOnce({ liberado: false, motivo: "teto_diario", liberaEm: AGORA } as never);
    const r = await testarParaMimAcao(admin, campanha(), USUARIO, AGORA, FUSO, p);
    expect(r).toMatchObject({ ok: false, codigo: "teste_falhou" });
    expect(p.transporte.enviaTexto).not.toHaveBeenCalled();
  });
});

describe("nomeDeQuemTesta", () => {
  it("o nome do perfil, quando há", () => {
    expect(nomeDeQuemTesta({ full_name: "  Filipe Oliveira ", email: "filipe@exemplo.com" })).toBe("Filipe Oliveira");
  });
  it("sem nome: a parte do e-mail antes do @", () => {
    expect(nomeDeQuemTesta({ full_name: null, email: "maria.souza@exemplo.com" })).toBe("maria.souza");
    expect(nomeDeQuemTesta({ full_name: "   ", email: "joao@exemplo.com" })).toBe("joao");
  });
  it("sem os dois: null (vale o texto de reserva)", () => {
    expect(nomeDeQuemTesta({ full_name: null, email: null })).toBeNull();
    expect(nomeDeQuemTesta({})).toBeNull();
  });
});

describe("mascararTelefoneDoTeste", () => {
  it("celular brasileiro: (DDD) 9••••-1234", () => {
    expect(mascararTelefoneDoTeste("+5511987651234")).toBe("(11) 9••••-1234");
  });
  it("fixo brasileiro: (DDD) ••••-1234", () => {
    expect(mascararTelefoneDoTeste("+551133331234")).toBe("(11) ••••-1234");
  });
  it("fora do Brasil: só os quatro últimos", () => {
    expect(mascararTelefoneDoTeste("+14155551234")).toBe("••••1234");
    expect(mascararTelefoneDoTeste("+351912341234")).toBe("••••1234");
  });
});

describe("numeroVetadoNaOrganizacao: o nono dígito não fura o veto", () => {
  const CELULAR_13 = "+5511987651234";
  const CELULAR_12 = "+551187651234";

  /**
   * Um PostgREST de mentira: a URL sai do `postgrest-js` de verdade e o dublê
   * aplica `organization_id=eq.` e o `in.(…)` da coluna que a consulta filtra.
   */
  function bancoFalso(dados: {
    contatos?: Array<{ organization_id: string; phone_number: string; is_blocked: boolean; consent: unknown }>;
    exclusoes?: Array<{ organization_id: string; recipient_address_hash: string }>;
  }) {
    const urls: string[] = [];
    const lista = (v: string | null) => (v && v.startsWith("in.") ? v.slice(4, -1).split(",").map((x) => x.replace(/^"|"$/g, "")) : null);
    const sb = createClient("http://127.0.0.1:54321", "x".repeat(200), {
      global: {
        fetch: async (entrada: RequestInfo | URL) => {
          const url = new URL(String(entrada));
          urls.push(url.toString());
          const org = url.searchParams.get("organization_id");
          const daOrg = <T extends { organization_id: string }>(l: T) => org === `eq.${l.organization_id}`;
          let corpo: unknown[] = [];
          if (url.pathname.endsWith("/campaign_suppressions")) {
            const hashes = lista(url.searchParams.get("recipient_address_hash"));
            corpo = (dados.exclusoes ?? []).filter((l) => daOrg(l) && !!hashes && hashes.includes(l.recipient_address_hash));
          } else if (url.pathname.endsWith("/contacts")) {
            const fones = lista(url.searchParams.get("phone_number"));
            corpo = (dados.contatos ?? []).filter((l) => daOrg(l) && !!fones && fones.includes(l.phone_number));
          }
          return new Response(JSON.stringify(corpo), { status: 200, headers: { "content-type": "application/json" } });
        },
      },
    });
    return { sb, urls };
  }

  it("⭐ perfil com 12 dígitos, contato bloqueado com 13: vetado", async () => {
    const banco = bancoFalso({
      contatos: [{ organization_id: ORG, phone_number: CELULAR_13, is_blocked: true, consent: null }],
    });
    expect(await numeroVetadoNaOrganizacao(banco.sb, ORG, CELULAR_12)).toBe(true);
    for (const u of banco.urls) expect(u).toContain(`organization_id=eq.${ORG}`);
  });

  it("perfil com 12 dígitos, contato com 13 que recusou marketing: vetado", async () => {
    const banco = bancoFalso({
      contatos: [
        {
          organization_id: ORG,
          phone_number: CELULAR_13,
          is_blocked: false,
          consent: { marketing: { declined_at: "2026-03-01T00:00:00Z" } },
        },
      ],
    });
    expect(await numeroVetadoNaOrganizacao(banco.sb, ORG, CELULAR_12)).toBe(true);
  });

  it("⭐ perfil com 12 dígitos, número de 13 na lista de exclusão: vetado", async () => {
    const banco = bancoFalso({
      exclusoes: [{ organization_id: ORG, recipient_address_hash: hashDoEndereco(CELULAR_13) }],
    });
    expect(await numeroVetadoNaOrganizacao(banco.sb, ORG, CELULAR_12)).toBe(true);
  });

  it("perfil com 13 dígitos, contato antigo gravado só com os 12 dígitos e sem `+`: vetado", async () => {
    const banco = bancoFalso({
      contatos: [{ organization_id: ORG, phone_number: CELULAR_12.slice(1), is_blocked: true, consent: null }],
    });
    expect(await numeroVetadoNaOrganizacao(banco.sb, ORG, CELULAR_13)).toBe(true);
  });

  it("controle: contato de 13 sem veto, e o veto em outra organização, não vetam", async () => {
    const banco = bancoFalso({
      contatos: [
        { organization_id: ORG, phone_number: CELULAR_13, is_blocked: false, consent: null },
        { organization_id: "outra-org", phone_number: CELULAR_13, is_blocked: true, consent: null },
      ],
      exclusoes: [{ organization_id: "outra-org", recipient_address_hash: hashDoEndereco(CELULAR_13) }],
    });
    expect(await numeroVetadoNaOrganizacao(banco.sb, ORG, CELULAR_12)).toBe(false);
  });
});
