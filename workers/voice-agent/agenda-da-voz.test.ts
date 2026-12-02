/**
 * `agenda-da-voz.ts` — a PONTE entre a ligação e as tools de agenda do texto.
 *
 * Aqui não há dublê de fala: o que se prova é o ENCANAMENTO. As cinco
 * operações chamam o `handler` de verdade de `lib/mcp/tools/agendamento.ts`
 * (dublado só no módulo, para não tocar banco), e o `McpContext` que chega
 * nelas carrega a organização e o contato DA LIGAÇÃO.
 *
 * (d) preparar+confirmar executa `crm_book_appointment`;
 * (e) preparo de REMARCAR executa `crm_reschedule_appointment`, não book;
 * (f) `organization_id` nos argumentos não muda a organização usada — ela é
 *     a da ligação, e o campo nem chega ao handler.
 *
 * SABOTAGEM: trocar `organizationId: entrada.organizationId` por
 * `args.organization_id` (ou espalhar os args no input do handler) derruba (f).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const chamadas = vi.hoisted(() => ({
  tipos: vi.fn(),
  horarios: vi.fn(),
  lista: vi.fn(),
  marcar: vi.fn(),
  remarcar: vi.fn(),
  auditoria: vi.fn(async () => undefined),
}));

vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: chamadas.auditoria }));

vi.mock("@/lib/mcp/tools/agendamento", async () => {
  const { z } = await import("zod");
  return {
    crmListEventTypes: { name: "crm_list_event_types", inputSchema: {}, handler: chamadas.tipos },
    crmFindFreeSlots: {
      name: "crm_find_free_slots",
      inputSchema: {
        event_type_slug: z.string(),
        dia: z.string().optional(),
        dias_a_frente: z.number().optional(),
      },
      handler: chamadas.horarios,
    },
    crmListAppointments: {
      name: "crm_list_appointments",
      inputSchema: {
        contact_id: z.string().optional(),
        dia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        de: z.string().datetime({ offset: true }).optional(),
        ate: z.string().datetime({ offset: true }).optional(),
        limite: z.number().int().min(1).max(50).optional(),
      },
      handler: chamadas.lista,
    },
    crmBookAppointment: {
      name: "crm_book_appointment",
      inputSchema: {
        event_type_slug: z.string(),
        starts_at: z.string(),
        contact_id: z.string(),
      },
      handler: chamadas.marcar,
    },
    crmRescheduleAppointment: {
      name: "crm_reschedule_appointment",
      inputSchema: { appointment_id: z.string(), new_starts_at: z.string() },
      handler: chamadas.remarcar,
    },
  };
});

import {
  falarQuando,
  MAX_ESCRITAS_POR_LIGACAO,
  montarAgendaDaVoz,
  normalizarHora,
  type AgendaDaVoz,
} from "./agenda-da-voz";

const INICIO = "2030-01-07T17:00:00.000Z";

function agendaDa(contactId = "contato-1", ferramentasDesligadas?: ReadonlySet<string>): AgendaDaVoz {
  return montarAgendaDaVoz({
    supabase: { from: vi.fn() } as never,
    organizationId: "org-da-ligacao",
    callId: "chamada-1",
    agentId: "agente-1",
    contactId,
    ...(ferramentasDesligadas ? { ferramentasDesligadas } : {}),
  });
}

/** O `McpContext` que chegou no handler (2º argumento). */
function contextoDa(handler: { mock: { calls: unknown[][] } }, indice = 0) {
  return handler.mock.calls[indice]![1] as {
    organizationId: string;
    contatoDoTurno?: string;
    role: string;
    actor: { type: string; id: string; agent_id?: string };
  };
}

/** O input que chegou no handler (1º argumento). */
function entradaDe(handler: { mock: { calls: unknown[][] } }, indice = 0) {
  return handler.mock.calls[indice]![0] as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  chamadas.tipos.mockResolvedValue({
    tipos: [
      { slug: "consulta-inicial", nome: "Consulta inicial", duracao_minutos: 30 },
      { slug: "retorno", nome: "Retorno", duracao_minutos: 15 },
    ],
  });
  chamadas.horarios.mockResolvedValue({
    horarios: [
      { inicio: INICIO, quando: "segunda-feira 07/01 às 14:00" },
      { inicio: "2030-01-08T12:00:00.000Z", quando: "terça-feira 08/01 às 09:00" },
    ],
    publicou_horarios: true,
  });
  chamadas.lista.mockResolvedValue({
    compromissos: [
      // PASSADO: não é falado nem conta como compromisso a remarcar.
      {
        id: "0b0b0b0b-1111-4c1f-9a55-8f0f2f9e1d00",
        titulo: "Resultado de biópsia",
        inicio: "2020-03-02T13:00:00.000Z",
        quando: "segunda-feira 02/03 às 10:00",
        situacao: "confirmed",
        tipo: { slug: "retorno", nome: "Retorno" },
      },
      {
        id: "3f0c1b7a-2d7e-4c1f-9a55-8f0f2f9e1d10",
        // Título livre, diferente do tipo: a voz NUNCA o fala.
        titulo: "Exame de HIV da Maria",
        inicio: "2030-01-07T17:00:00.000Z",
        quando: "segunda-feira 07/01 às 14:00",
        situacao: "confirmed",
        tipo: { slug: "consulta-inicial", nome: "Consulta inicial" },
      },
    ],
  });
  chamadas.marcar.mockResolvedValue({
    marcado: true,
    compromisso: { quando: "segunda-feira 07/01 às 14:00" },
    aguarda_confirmacao: false,
  });
  chamadas.remarcar.mockResolvedValue({
    remarcado: true,
    compromisso: { quando: "terça-feira 08/01 às 09:00" },
  });
});

describe("fala curta", () => {
  it("traduz o rótulo do calendário para a fala", () => {
    expect(falarQuando("segunda-feira 07/01 às 14:00")).toBe("segunda-feira, 7 de janeiro, às 14 horas");
    expect(falarQuando("terça-feira 08/01 às 09:30")).toBe("terça-feira, 8 de janeiro, às 9 e 30");
  });

  it("aceita as formas que o modelo fala", () => {
    expect(normalizarHora("14")).toBe("14:00");
    expect(normalizarHora("14h")).toBe("14:00");
    expect(normalizarHora("14h30")).toBe("14:30");
    expect(normalizarHora("9:05")).toBe("09:05");
    expect(normalizarHora("meio-dia")).toBeNull();
    expect(normalizarHora("25:00")).toBeNull();
  });
});

describe("leitura", () => {
  it("lista os tipos pelo handler de texto, na organização da ligação", async () => {
    const fala = await agendaDa().listarTipos();

    expect(chamadas.tipos).toHaveBeenCalledTimes(1);
    expect(contextoDa(chamadas.tipos).organizationId).toBe("org-da-ligacao");
    expect(fala).toContain("Consulta inicial, 30 minutos");
    expect(fala.split(/(?<=[.!?])\s+/).length).toBeLessThanOrEqual(2);
  });

  it("acha horário livre sem deixar a organização vir dos argumentos", async () => {
    const fala = await agendaDa().horariosLivres({
      tipo: "consulta-inicial",
      dias_a_frente: 7,
      // O modelo pode mandar isto; o tipo não declara, e nada pode encaminhar.
      organization_id: "org-intrusa",
    } as never);

    expect(entradaDe(chamadas.horarios)).toEqual({ event_type_slug: "consulta-inicial", dias_a_frente: 7 });
    expect(contextoDa(chamadas.horarios).organizationId).toBe("org-da-ligacao");
    expect(fala).toContain("segunda-feira, 7 de janeiro, às 14 horas");
  });

  it("lista só os compromissos do contato da ligação", async () => {
    const fala = await agendaDa().listarCompromissos({});

    // O contato vai explícito: sem ele a tool de texto listaria a agenda da organização inteira.
    // E a janela começa AGORA: a tool corta do mais antigo, e passados não podem esconder o próximo.
    const pedido = entradaDe(chamadas.lista);
    expect(pedido).toMatchObject({ limite: 20, contact_id: "contato-1" });
    const de = new Date(pedido.de as string).getTime();
    const ate = new Date(pedido.ate as string).getTime();
    expect(Math.abs(de - Date.now())).toBeLessThan(60_000);
    expect(ate - de).toBe(60 * 24 * 60 * 60 * 1000);
    expect(contextoDa(chamadas.lista).contatoDoTurno).toBe("contato-1");
    expect(fala).toContain("segunda-feira, 7 de janeiro, às 14 horas");
    // O id do compromisso morre dentro da ponte: fala não leva UUID.
    expect(fala).not.toMatch(/3f0c1b7a/);
  });

  it("fala só o TIPO e a data/hora dos FUTUROS — nunca o título, nunca um passado", async () => {
    const fala = await agendaDa().listarCompromissos({});

    expect(fala).toBe("Você tem Consulta inicial em segunda-feira, 7 de janeiro, às 14 horas.");
    expect(fala).not.toMatch(/HIV|Maria|biópsia/i);
    expect(fala).not.toContain("março");
    // "e mais N" contaria o passado: com um só futuro, não aparece.
    expect(fala).not.toContain("e mais");
  });

  it("só passados: diz que não há compromisso futuro, sem falar o que passou", async () => {
    chamadas.lista.mockResolvedValueOnce({
      compromissos: [
        {
          id: "0b0b0b0b-1111-4c1f-9a55-8f0f2f9e1d00",
          titulo: "Resultado de biópsia",
          inicio: "2020-03-02T13:00:00.000Z",
          quando: "segunda-feira 02/03 às 10:00",
          situacao: "confirmed",
          tipo: { slug: "retorno", nome: "Retorno" },
        },
      ],
      mensagem: "Retorno, Resultado de biópsia, 02/03",
    });

    const fala = await agendaDa().listarCompromissos({});

    expect(fala).toBe("Não encontrei nenhum compromisso futuro marcado no seu nome.");
  });
});

describe("(d) preparar não escreve, confirmar marca", () => {
  it("preparo de MARCAR resolve o horário no handler e só escreve no segundo passo", async () => {
    const agenda = agendaDa();

    const preparo = await agenda.preparar({ tipo: "consulta-inicial", hora: "14:00", dias_a_frente: 7 });

    expect("recusa" in preparo).toBe(false);
    if ("recusa" in preparo) return;
    expect(preparo.operacao).toBe("marcar");
    expect(preparo.args).toEqual({ event_type_slug: "consulta-inicial", starts_at: INICIO });
    expect(preparo.resumo).toBe("Consulta inicial, segunda-feira, 7 de janeiro, às 14 horas.");
    // Dia e hora estruturados: a ponte confere que a leitura os disse.
    expect(preparo.horario).toEqual({ dia: 7, mes: 1, hora: 14, minuto: 0, diaDaSemana: 1 });
    // Preparar NÃO escreve.
    expect(chamadas.marcar).not.toHaveBeenCalled();

    const fala = await agenda.executar(preparo.operacao, preparo.args);

    expect(chamadas.marcar).toHaveBeenCalledTimes(1);
    expect(entradaDe(chamadas.marcar)).toEqual({
      event_type_slug: "consulta-inicial",
      starts_at: INICIO,
      contact_id: "contato-1",
    });
    expect(contextoDa(chamadas.marcar).organizationId).toBe("org-da-ligacao");
    expect(fala).toBe("Pronto: marquei segunda-feira, 7 de janeiro, às 14 horas.");
    expect(fala).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
  });

  it("quando o tipo exige aprovação, a fala NÃO diz que está confirmado", async () => {
    chamadas.marcar.mockResolvedValueOnce({
      marcado: true,
      compromisso: { quando: "segunda-feira 07/01 às 14:00" },
      aguarda_confirmacao: true,
    });
    const agenda = agendaDa();

    const fala = await agenda.executar("marcar", {
      event_type_slug: "consulta-inicial",
      starts_at: INICIO,
    });

    expect(fala).toContain("equipe confirma");
    expect(fala.toLowerCase()).not.toContain("está marcado");
  });

  it("sem contato identificado, não prepara e não escreve", async () => {
    const agenda = agendaDa("");

    const preparo = await agenda.preparar({ tipo: "consulta-inicial", hora: "14:00" });

    expect("recusa" in preparo).toBe(true);
    if (!("recusa" in preparo)) return;
    expect(preparo.recusa).toContain("não identifiquei seu cadastro");
    expect(chamadas.horarios).not.toHaveBeenCalled();
    expect(chamadas.marcar).not.toHaveBeenCalled();
  });

  it("tipo que a organização não cadastrou não consulta nem prepara (fala não vira filtro)", async () => {
    const agenda = agendaDa();

    const fala = await agenda.horariosLivres({ tipo: "qualquer-coisa-dita" });
    const preparo = await agenda.preparar({ tipo: "qualquer-coisa-dita", hora: "14:00" });

    expect(fala).toContain("Não encontrei esse atendimento");
    expect("recusa" in preparo).toBe(true);
    expect(chamadas.horarios).not.toHaveBeenCalled();
  });

  it("dia fora do formato não chega ao handler de consulta", async () => {
    const agenda = agendaDa();

    const fala = await agenda.listarCompromissos({ dia: "amanhã de manhã" });

    expect(fala).toContain("Não entendi o dia");
    expect(chamadas.lista).not.toHaveBeenCalled();
  });

  it("horário sem vaga é recusado com alternativas — e nada é escrito", async () => {
    const agenda = agendaDa();

    const preparo = await agenda.preparar({ tipo: "consulta-inicial", hora: "16:00" });

    expect("recusa" in preparo).toBe(true);
    if (!("recusa" in preparo)) return;
    expect(preparo.recusa).toContain("Não tem vaga nesse horário");
    expect(preparo.recusa).toContain("segunda-feira, 7 de janeiro");
    expect(chamadas.marcar).not.toHaveBeenCalled();
  });
});

describe("rótulo de horário fora do formato", () => {
  it("vira recusa: sem dia e hora estruturados a leitura não teria como ser conferida", async () => {
    chamadas.horarios.mockResolvedValue({
      horarios: [{ inicio: INICIO, quando: "amanhã às 14:00" }],
      publicou_horarios: true,
    });
    const preparo = await agendaDa().preparar({ tipo: "consulta-inicial", hora: "14:00" });
    expect("recusa" in preparo).toBe(true);
    if (!("recusa" in preparo)) return;
    expect(preparo.recusa).toMatch(/equipe confirma/i);
    expect(chamadas.marcar).not.toHaveBeenCalled();
  });
});

describe("(e) remarcar", () => {
  it("preparo de REMARCAR executa remarcar, nunca book", async () => {
    const agenda = agendaDa();

    const preparo = await agenda.preparar({
      tipo: "consulta-inicial",
      hora: "09:00",
      remarcar: true,
      dias_a_frente: 7,
    });

    expect("recusa" in preparo).toBe(false);
    if ("recusa" in preparo) return;
    expect(preparo.operacao).toBe("remarcar");
    expect(preparo.args).toEqual({
      appointment_id: "3f0c1b7a-2d7e-4c1f-9a55-8f0f2f9e1d10",
      new_starts_at: "2030-01-08T12:00:00.000Z",
    });
    // O horário NOVO, não o do compromisso que sai.
    expect(preparo.horario).toEqual({ dia: 8, mes: 1, hora: 9, minuto: 0, diaDaSemana: 2 });
    // O mesmo compromisso: o handler de marcar não é chamado em ponto nenhum.
    expect(chamadas.marcar).not.toHaveBeenCalled();

    const fala = await agenda.executar(preparo.operacao, preparo.args);

    expect(chamadas.remarcar).toHaveBeenCalledTimes(1);
    expect(chamadas.marcar).not.toHaveBeenCalled();
    expect(fala).toBe("Pronto: remarquei para terça-feira, 8 de janeiro, às 9 horas.");
  });
});

describe("(g) remarcar com mais de um compromisso", () => {
  it("recusa e passa à equipe, sem ler horário nem escrever", async () => {
    chamadas.lista.mockResolvedValue({
      compromissos: [
        {
          id: "3f0c1b7a-2d7e-4c1f-9a55-8f0f2f9e1d10",
          titulo: "Consulta inicial",
          inicio: "2030-01-07T17:00:00.000Z",
          quando: "segunda-feira 07/01 às 14:00",
          situacao: "confirmed",
          tipo: { slug: "consulta-inicial", nome: "Consulta inicial" },
        },
        {
          id: "9a1d2c3b-0000-4c1f-9a55-8f0f2f9e1d11",
          titulo: "Retorno",
          inicio: "2030-01-09T17:00:00.000Z",
          quando: "quarta-feira 09/01 às 14:00",
          situacao: "confirmed",
          tipo: { slug: "retorno", nome: "Retorno" },
        },
      ],
    });

    const preparo = await agendaDa().preparar({ tipo: "retorno", hora: "09:00", remarcar: true });

    expect("recusa" in preparo).toBe(true);
    if (!("recusa" in preparo)) return;
    expect(preparo.recusa).toContain("mais de um compromisso");
    expect(chamadas.horarios).not.toHaveBeenCalled();
    expect(chamadas.remarcar).not.toHaveBeenCalled();
  });
});

describe("(h) a escrita deixa rastro do agente de voz e da ligação", () => {
  type Rastro = {
    toolName: string;
    chamadaDeVoz: string;
    success: boolean;
    desfecho?: string;
    motivo?: string;
    ctx: { requestId: string; actor: { type: string; id: string; agent_id?: string } };
  };
  const rastro = (i = 0) => (chamadas.auditoria.mock.calls as unknown as Rastro[][])[i]![0]!;

  it("marcar grava mcp.tool_called com ator = agente e voice_call_id = a ligação", async () => {
    await agendaDa().executar("marcar", { event_type_slug: "consulta-inicial", starts_at: INICIO });

    expect(chamadas.auditoria).toHaveBeenCalledTimes(1);
    expect(rastro()).toMatchObject({
      toolName: "crm_book_appointment",
      chamadaDeVoz: "chamada-1",
      success: true,
      ctx: { requestId: "chamada-1", actor: { type: "ai_agent", id: "agente-1", agent_id: "agente-1" } },
    });
    // O handler recebe o MESMO ator: é ele que vai à timeline (actor_agent_id).
    expect(contextoDa(chamadas.marcar).actor).toMatchObject({ id: "agente-1", agent_id: "agente-1" });
  });

  it("recusa do handler entra como recusa, não como sucesso", async () => {
    chamadas.marcar.mockResolvedValueOnce({ marcado: false, motivo: "agenda_horario_indisponivel", mensagem: "x" });

    await agendaDa().executar("marcar", { event_type_slug: "consulta-inicial", starts_at: INICIO });

    expect(rastro()).toMatchObject({ success: false, desfecho: "recusa", motivo: "agenda_horario_indisponivel" });
  });

  it("horário livre não grava rastro (não toca dado do contato)", async () => {
    await agendaDa().horariosLivres({ tipo: "consulta-inicial" });
    expect(chamadas.auditoria).not.toHaveBeenCalled();
  });

  it("ler a agenda do contato grava mcp.tool_called com a ligação, sem conteúdo", async () => {
    await agendaDa().listarCompromissos({ dia: "2030-01-07" });

    expect(chamadas.auditoria).toHaveBeenCalledTimes(1);
    const r = rastro() as Rastro & { args: Record<string, unknown>; resultSummary?: string };
    expect(r).toMatchObject({
      toolName: "crm_list_appointments",
      chamadaDeVoz: "chamada-1",
      success: true,
      ctx: { requestId: "chamada-1", actor: { type: "ai_agent", id: "agente-1" } },
    });
    // Só o dia pedido: nada do resultado (título, horário) vai para a trilha.
    expect(r.args).toEqual({ dia: "2030-01-07" });
    expect(r.resultSummary).toBeUndefined();
    expect(JSON.stringify(r.args)).not.toMatch(/HIV|Maria/);
  });

  it("a leitura interna do remarcar também deixa rastro", async () => {
    await agendaDa().preparar({ tipo: "consulta-inicial", hora: "09:00", remarcar: true });

    const nomes = (chamadas.auditoria.mock.calls as unknown as Rastro[][]).map((c) => c[0]!.toolName);
    expect(nomes).toEqual(["crm_list_appointments"]);
  });
});

describe("(i) a régua do texto", () => {
  // No texto, a agenda passa por `tool_ids` da versão + `deModuloDesligado` +
  // `deCapacidadeDesligada` (`lib/ai/runtime/tools.ts`). Hoje nenhuma das cinco
  // declara módulo nem capacidade, então só a escolha do dono decide — e na voz
  // essa escolha é `config.agenda_na_ligacao`. Se uma delas ganhar `modulo` ou
  // `capacidade`, este caso reprova: a voz passa a ter de filtrar igual.
  it("as ferramentas que a voz usa não dependem de módulo nem de capacidade da organização", async () => {
    const { catalogEntry } = await import("@/lib/mcp/tools/catalogo");
    for (const nome of [
      "crm_list_event_types",
      "crm_find_free_slots",
      "crm_list_appointments",
      "crm_book_appointment",
      "crm_reschedule_appointment",
    ]) {
      const entrada = catalogEntry(nome);
      expect(entrada, nome).toBeDefined();
      expect(entrada?.modulo, nome).toBeUndefined();
      expect(entrada?.capacidade, nome).toBeUndefined();
    }
  });
});

describe("ferramenta desligada e confirmação humana", () => {
  it("tool de agenda desligada pela organização não roda pela voz, nem leitura nem escrita", async () => {
    const agenda = agendaDa(
      "contato-1",
      new Set(["crm_find_free_slots", "crm_book_appointment", "crm_list_appointments"]),
    );

    expect(await agenda.horariosLivres({ tipo: "consulta-inicial" })).toContain("não consigo mexer na agenda");
    expect(await agenda.listarCompromissos({})).toContain("não consigo mexer na agenda");
    const preparo = await agenda.preparar({ tipo: "consulta-inicial", hora: "14:00" });
    expect("recusa" in preparo).toBe(true);
    expect(
      await agenda.executar("marcar", { event_type_slug: "consulta-inicial", starts_at: INICIO }),
    ).toContain("não consigo mexer na agenda");
    expect(chamadas.horarios).not.toHaveBeenCalled();
    expect(chamadas.lista).not.toHaveBeenCalled();
    expect(chamadas.marcar).not.toHaveBeenCalled();
  });

  // Hoje a agenda fica FORA da confirmação humana e da lista de ferramentas que
  // podem ser desligadas (`lib/ai/confirmacao/ferramentas.ts`): no texto ela
  // roda direto, e na voz a confirmação é a falada. Se isso mudar, este caso
  // reprova e a voz tem de passar a encaminhar em vez de marcar.
  it("as tools de escrita da agenda seguem fora da confirmação humana e do desligar", async () => {
    const { podePedirConfirmacao } = await import("@/lib/ai/confirmacao/ferramentas");
    const { podeSerDesligada } = await import("@/lib/ai/ferramentas/desligadas");
    for (const nome of ["crm_book_appointment", "crm_reschedule_appointment"]) {
      expect(podePedirConfirmacao(nome), nome).toBe(false);
      expect(podeSerDesligada(nome), nome).toBe(false);
    }
  });
});

describe("(j) teto de escritas por ligação", () => {
  it(`depois de ${MAX_ESCRITAS_POR_LIGACAO} escritas gravadas, nem prepara nem grava mais`, async () => {
    expect(MAX_ESCRITAS_POR_LIGACAO).toBe(2);
    const agenda = agendaDa();

    for (let i = 0; i < MAX_ESCRITAS_POR_LIGACAO; i++) {
      await agenda.executar("marcar", { event_type_slug: "consulta-inicial", starts_at: INICIO });
    }
    expect(chamadas.marcar).toHaveBeenCalledTimes(MAX_ESCRITAS_POR_LIGACAO);

    const preparo = await agenda.preparar({ tipo: "consulta-inicial", hora: "14:00" });
    expect("recusa" in preparo).toBe(true);
    if (!("recusa" in preparo)) return;
    expect(preparo.recusa).toContain("já fiz o que podia");

    const fala = await agenda.executar("remarcar", {
      appointment_id: "3f0c1b7a-2d7e-4c1f-9a55-8f0f2f9e1d10",
      new_starts_at: INICIO,
    });
    expect(fala).toContain("já fiz o que podia");
    expect(chamadas.marcar).toHaveBeenCalledTimes(MAX_ESCRITAS_POR_LIGACAO);
    expect(chamadas.remarcar).not.toHaveBeenCalled();
  });

  it("escrita recusada pelo handler não gasta o teto", async () => {
    chamadas.marcar.mockResolvedValueOnce({ marcado: false, motivo: "agenda_horario_indisponivel", mensagem: "x" });
    chamadas.marcar.mockResolvedValueOnce({ marcado: false, motivo: "agenda_horario_indisponivel", mensagem: "x" });
    const agenda = agendaDa();

    await agenda.executar("marcar", { event_type_slug: "consulta-inicial", starts_at: INICIO });
    await agenda.executar("marcar", { event_type_slug: "consulta-inicial", starts_at: INICIO });
    const fala = await agenda.executar("marcar", { event_type_slug: "consulta-inicial", starts_at: INICIO });

    expect(fala).toContain("Pronto: marquei");
  });

  it("um contador por ligação: a ligação seguinte começa do zero", async () => {
    const primeira = agendaDa();
    for (let i = 0; i < MAX_ESCRITAS_POR_LIGACAO; i++) {
      await primeira.executar("marcar", { event_type_slug: "consulta-inicial", starts_at: INICIO });
    }
    const fala = await agendaDa().executar("marcar", { event_type_slug: "consulta-inicial", starts_at: INICIO });
    expect(fala).toContain("Pronto: marquei");
  });
});

describe("(f) organização dos argumentos", () => {
  it("organization_id de outra org não chega ao handler e a escrita usa a org da ligação", async () => {
    const agenda = agendaDa();

    await agenda.executar("marcar", {
      event_type_slug: "consulta-inicial",
      starts_at: INICIO,
      organization_id: "org-intrusa",
      org_id: "org-intrusa",
    });

    const entrada = entradaDe(chamadas.marcar);
    expect(entrada).not.toHaveProperty("organization_id");
    expect(entrada).not.toHaveProperty("org_id");
    expect(entrada).toEqual({
      event_type_slug: "consulta-inicial",
      starts_at: INICIO,
      contact_id: "contato-1",
    });
    expect(contextoDa(chamadas.marcar).organizationId).toBe("org-da-ligacao");
  });
});

describe("aviso ao contato depois da remarcação por voz", () => {
  const COMPROMISSO = "33333333-3333-4333-8333-333333333333";
  const NOVO = "2030-01-08T12:00:00.000Z";

  /** Banco mínimo: o `starts_at` de antes e o `event_log`, com os filtros aplicados. */
  function bancoDaLigacao(opcoes: { falhaNoInsert?: boolean } = {}) {
    const eventos: Array<Record<string, unknown>> = [];
    const filtrosLidos: Array<Array<[string, unknown]>> = [];
    const supabase = {
      from(tabela: string) {
        const filtros: Array<[string, unknown]> = [];
        const q = {
          select: () => q,
          eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
          limit: () => q,
          maybeSingle: async () => {
            filtrosLidos.push(filtros);
            return { data: tabela === "calendar_appointments" ? { starts_at: INICIO } : null, error: null };
          },
          insert: async (linha: Record<string, unknown>) => {
            if (opcoes.falhaNoInsert) return { error: { message: "falhou" } };
            eventos.push(linha);
            return { error: null };
          },
          then: (ok: (r: unknown) => unknown) =>
            Promise.resolve({
              data: tabela === "event_log" ? eventos.filter((e) => filtros.every(([c, v]) => e[c] === v)) : [],
              error: null,
            }).then(ok),
        };
        return q;
      },
    };
    return { supabase, eventos, filtrosLidos };
  }

  function agendaCom(supabase: unknown): AgendaDaVoz {
    return montarAgendaDaVoz({
      supabase: supabase as never,
      organizationId: "org-da-ligacao",
      callId: "chamada-1",
      agentId: "agente-1",
      contactId: "contato-1",
    });
  }

  it("remarcação gravada: publica UM pedido de aviso com o horário de antes e o novo", async () => {
    const banco = bancoDaLigacao();
    const fala = await agendaCom(banco.supabase).executar("remarcar", { appointment_id: COMPROMISSO, new_starts_at: NOVO });

    expect(fala).toContain("remarquei");
    expect(banco.eventos).toHaveLength(1);
    expect(banco.eventos[0]).toMatchObject({
      organization_id: "org-da-ligacao",
      event_type: "appointment.voice_reschedule_notice_requested",
      entity_id: COMPROMISSO,
      payload: {
        appointment_id: COMPROMISSO,
        contact_id: "contato-1",
        voice_call_id: "chamada-1",
        starts_at_antigo: INICIO,
        starts_at_novo: NOVO,
      },
    });
    // O horário de antes foi lido recortado à organização e ao contato da ligação.
    expect(banco.filtrosLidos[0]).toEqual(
      expect.arrayContaining([
        ["organization_id", "org-da-ligacao"],
        ["contact_id", "contato-1"],
      ]),
    );
  });

  it("remarcação recusada pela agenda não publica aviso", async () => {
    const banco = bancoDaLigacao();
    chamadas.remarcar.mockResolvedValueOnce({ remarcado: false, motivo: "outro", mensagem: "Não deu." });
    await agendaCom(banco.supabase).executar("remarcar", { appointment_id: COMPROMISSO, new_starts_at: NOVO });
    expect(banco.eventos).toHaveLength(0);
  });

  it("falha ao publicar o aviso não muda a fala nem desfaz a remarcação", async () => {
    const banco = bancoDaLigacao({ falhaNoInsert: true });
    const fala = await agendaCom(banco.supabase).executar("remarcar", { appointment_id: COMPROMISSO, new_starts_at: NOVO });
    expect(fala).toContain("remarquei");
    expect(chamadas.remarcar).toHaveBeenCalledTimes(1);
  });

  it("marcação nova pela voz não publica este aviso", async () => {
    const banco = bancoDaLigacao();
    await agendaCom(banco.supabase).executar("marcar", { event_type_slug: "consulta-inicial", starts_at: INICIO });
    expect(banco.eventos).toHaveLength(0);
  });
});
