/**
 * "Enviar um teste para mim" (parte B da campanha): a regra da ação, com as
 * portas de leitura e de transporte como dublês — o que se prova é QUANDO o
 * envio é chamado, PARA ONDE e COM QUE TEXTO, e o que volta para a tela.
 */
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
import { mascararTelefoneDoTeste, type PortasDoTesteParaMim } from "@/lib/campanhas/teste-para-mim";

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

function portas(opts: { whatsapp?: string | null; canal?: CanalDoAviso | null; falhaNoEnvio?: string } = {}) {
  const p = {
    whatsappDoUsuario: vi.fn(async () => (opts.whatsapp === undefined ? "+5511987651234" : opts.whatsapp)),
    carregaCanal: vi.fn(async () => (opts.canal === undefined ? CANAL_OK : opts.canal)),
    transporte: {
      configurado: vi.fn(async () => true),
      resolveDestino: vi.fn(async (_o: string, _c: CanalDoAviso, tel: string) => `${tel.slice(1)}@c.us`),
      enviaTexto: vi.fn(async () => {
        if (opts.falhaNoEnvio) throw new Error(opts.falhaNoEnvio);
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

  it("campo do negócio sem reserva: recusa com falha; com reserva, sai a reserva", async () => {
    const sem = portas();
    const r1 = await testarParaMimAcao(admin, campanha({ message_body: "Oi {{lead.cidade}}" }), USUARIO, AGORA, FUSO, sem);
    expect(r1).toMatchObject({ ok: false, codigo: "falha", status: 422 });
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
    expect(r).toMatchObject({ ok: false, codigo: "falha" });
    expect((r as { mensagem: string }).mensagem).toMatch(/O envio de teste falhou/);
    expect(p.pacing.registraEnvio).not.toHaveBeenCalled();
  });

  it("ritmo do número sem folga: falha, nada sai", async () => {
    const p = portas();
    p.pacing.decide.mockResolvedValueOnce({ liberado: false, motivo: "teto_diario", liberaEm: AGORA } as never);
    const r = await testarParaMimAcao(admin, campanha(), USUARIO, AGORA, FUSO, p);
    expect(r).toMatchObject({ ok: false, codigo: "falha" });
    expect(p.transporte.enviaTexto).not.toHaveBeenCalled();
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
