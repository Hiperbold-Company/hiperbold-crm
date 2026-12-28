/**
 * O MESMO ÁUDIO ENVIADO A MUITOS CONTATOS É TRANSCRITO E COBRADO UMA VEZ.
 *
 * Um áudio de 79 s disparado pelo celular a 435 contatos virou 435 linhas em
 * `messages`, cada uma com o próprio arquivo, e o worker pagou a transcrição de
 * cada cópia. Aqui o worker é o real, da leitura à gravação; de mentira são só o
 * banco (em memória, que APLICA os filtros recebidos), a credencial e o serviço
 * de transcrição — o que se conta é quantas vezes ele foi chamado e quantas
 * linhas de custo nasceram em `llm_calls`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ModuloDeTranscricao from "@/lib/messaging/media/transcription";

const { transcrever, reagir, pedidosFalados } = vi.hoisted(() => ({
  transcrever: vi.fn<(audio: Buffer, mime: string) => Promise<string>>(),
  reagir: vi.fn(async () => undefined),
  pedidosFalados: vi.fn(async () => undefined),
}));

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => criarAdmin() }));
// Os dois efeitos seguintes têm testes próprios; aqui só interessa que continuem sendo chamados.
vi.mock("@/lib/escalacao/handoff-tecnico", () => ({ reagirAConclusaoDeDerivacao: reagir }));
vi.mock("@/workers/media-derive-worker.pedidos", () => ({ avaliarPedidosFalados: pedidosFalados }));
vi.mock("@/lib/messaging/media/transcription", async (importOriginal) => ({
  ...(await importOriginal<typeof ModuloDeTranscricao>()),
  apiTranscriptionProvider: () => ({ transcribe: transcrever }),
}));
vi.mock("@/lib/agent-engine/edge/llm/credentials", () => ({
  resolveOrgLlmConfig: vi.fn(async () => ({
    provider: "openai",
    providerPedido: "openai",
    apiKey: "chave-de-teste",
    origemDaChave: "credencial_da_organizacao",
    defaultModel: "gpt-5",
    params: {},
    enabledModels: [],
    orcamento: { modo: "off", tetoCents: 0, efetivoEm: null, limiarPct: 80 },
    orcamentoIndisponivelPorque: null,
    baseUrl: null,
    visionModels: {},
  })),
}));

import { logger } from "@/lib/logger";
import { MENSAGEM_REDIGIDA } from "@/lib/lgpd/cascata";
import { JANELA_DO_REAPROVEITAMENTO_DIAS, TETO_DA_ESPERA_MS } from "@/lib/messaging/media/transcricao-repetida";
import { deriveMessageMedia, MARCADOR_NAO_LIDA } from "@/workers/media-derive-worker";

type Linha = Record<string, unknown>;

let banco: Record<string, Linha[]> = {};
let arquivos: Record<string, Buffer> = {};
/** Faz falhar só a busca por cópia (a consulta que filtra pelo hash). */
let buscaQuebrada: null | "devolve_erro" | "lanca" = null;
/** Outro escritor mexe na linha logo depois do UPDATE do `ready`. */
let aposFicarPronta: ((linha: Linha) => void) | null = null;
let relogio = 0;
const versao = (): string => `v${++relogio}`;

const valorDe = (l: Linha, coluna: string): unknown => {
  const [base, chave] = coluna.split("->>");
  return chave ? ((l[base!] as Linha | null)?.[chave] ?? null) : (l[coluna] ?? null);
};

/** Banco em memória no formato do supabase-js. Operador que ele não conhece quebra o teste. */
function criarAdmin(): unknown {
  const from = (tabela: string) => {
    const filtros: Array<(l: Linha) => boolean> = [];
    let ordem: string | null = null;
    let limite = Infinity;
    let patch: Linha | null = null;
    let buscaPorHash = false;

    const executar = async (): Promise<{ data: Linha[] | null; error: { message: string } | null }> => {
      if (buscaPorHash && buscaQuebrada === "lanca") throw new Error("tempo esgotado");
      if (buscaPorHash && buscaQuebrada) return { data: null, error: { message: "canceling statement" } };
      let ls = (banco[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
      if (ordem) ls = [...ls].sort((a, b) => String(b[ordem!]).localeCompare(String(a[ordem!])));
      ls = ls.slice(0, limite);
      if (patch) for (const l of ls) Object.assign(l, patch, { updated_at: versao() });
      const devolvidas = ls.map((l) => ({ ...l }));
      if (patch?.media_derived_status === "ready") for (const l of ls) aposFicarPronta?.(l);
      return { data: devolvidas, error: null };
    };
    const filtrar = (f: (l: Linha) => boolean) => {
      filtros.push(f);
      return cadeia;
    };
    const cadeia = {
      select: () => cadeia,
      eq: (c: string, v: unknown) => {
        if (c.startsWith("metadata->>")) buscaPorHash = true;
        return filtrar((l) => valorDe(l, c) !== null && valorDe(l, c) === v);
      },
      neq: (c: string, v: unknown) => filtrar((l) => valorDe(l, c) !== null && valorDe(l, c) !== v),
      is: (c: string, v: unknown) => filtrar((l) => valorDe(l, c) === v),
      gte: (c: string, v: string) => filtrar((l) => String(valorDe(l, c)) >= v),
      filter: (c: string, op: string, v: unknown) => {
        if (op !== "isdistinct") throw new Error(`operador não emulado: ${op}`);
        return filtrar((l) => valorDe(l, c) !== v);
      },
      order: (c: string) => {
        ordem = c;
        return cadeia;
      },
      limit: (n: number) => {
        limite = n;
        return cadeia;
      },
      abortSignal: () => cadeia,
      update: (p: Linha) => {
        patch = p;
        return cadeia;
      },
      insert: async (l: Linha) => {
        (banco[tabela] ??= []).push(l);
        return { error: null };
      },
      maybeSingle: async () => {
        const { data, error } = await executar();
        return { data: data?.[0] ?? null, error };
      },
      then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) => executar().then(ok, falha),
    };
    return cadeia;
  };
  return {
    from,
    storage: {
      from: () => ({
        download: async (caminho: string) => ({ data: new Blob([new Uint8Array(arquivos[caminho]!)]), error: null }),
      }),
    },
  };
}

const AUDIO = Buffer.from("audio-da-campanha");
const OUTRO_AUDIO = Buffer.from("audio-da-campanhb"); // mesmo tamanho, outro conteúdo

function mensagem(id: string, org: string, conteudo: Buffer, extra: Linha = {}): Linha {
  const contato = `contato-${id}`;
  const caminho = `${org}/conversa-${id}/${id}.ogg`;
  arquivos[caminho] = conteudo;
  banco.contacts!.push({ id: contato, organization_id: org, is_personal: false, is_anonymized: false });
  banco.conversations!.push({ id: `conversa-${id}`, organization_id: org, contact_id: contato });
  const linha: Linha = {
    id,
    organization_id: org,
    conversation_id: `conversa-${id}`,
    contact_id: contato,
    type: "audio",
    media_mime: "audio/ogg",
    media_storage_path: caminho,
    media_size_bytes: conteudo.length,
    media_derived_text: null,
    media_derived_status: null,
    metadata: { origem: id },
    direction: "outbound",
    sent_via: "external_device",
    body: null,
    revoked_at: null,
    sent_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: versao(),
    ...extra,
  };
  banco.messages!.push(linha);
  return linha;
}

const derivar = (m: Linha) =>
  deriveMessageMedia({
    id: `ev-${String(m.id)}`,
    organization_id: String(m.organization_id),
    event_type: "media.derive_requested",
    entity_kind: "message",
    entity_id: String(m.id),
    payload: { message_id: m.id },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  });

const custos = () => banco.llm_calls ?? [];

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("OPENROUTER_API_KEY", "");
  banco = {
    messages: [],
    contacts: [],
    conversations: [],
    organizations: [
      { id: "org1", status: "active", settings: {} },
      { id: "org2", status: "active", settings: {} },
    ],
    llm_calls: [],
  };
  arquivos = {};
  buscaQuebrada = null;
  aposFicarPronta = null;
  let n = 0;
  transcrever.mockReset().mockImplementation(async () => `transcrição ${++n}`);
});

describe("áudio idêntico na mesma organização", () => {
  it("a 2ª cópia não chama o serviço, não gera custo e grava o mesmo texto como ready", async () => {
    const a = mensagem("a", "org1", AUDIO);
    const b = mensagem("b", "org1", AUDIO);

    expect(await derivar(a)).toMatchObject({ status: "ok" });
    // Controle: a primeira É paga. Sem isto, "nenhum custo novo" não provaria nada.
    expect(transcrever).toHaveBeenCalledTimes(1);
    expect(custos()).toHaveLength(1);

    expect(await derivar(b)).toMatchObject({ status: "ok" });
    expect(transcrever).toHaveBeenCalledTimes(1);
    expect(custos()).toHaveLength(1);
    expect(b).toMatchObject({ media_derived_text: "transcrição 1", media_derived_status: "ready" });
    // As outras chaves do metadata ficam, e a cópia também passa a servir de fonte.
    expect(a.metadata).toEqual({ origem: "a", media_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(b.metadata).toEqual({ ...(a.metadata as Linha), origem: "b" });
    expect(reagir).toHaveBeenCalledTimes(2);
  });

  it("vale para áudio recebido, e o pedido falado continua sendo avaliado na cópia", async () => {
    const entrada = { direction: "inbound", sent_via: "crm" };
    await derivar(mensagem("a", "org1", AUDIO, entrada));
    await derivar(mensagem("b", "org1", AUDIO, entrada));

    expect(transcrever).toHaveBeenCalledTimes(1);
    expect(pedidosFalados).toHaveBeenCalledTimes(2);
    expect(pedidosFalados).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ messageId: "b", transcricao: "transcrição 1" }),
    );
  });

  it("duas cópias simultâneas fazem uma chamada só", async () => {
    const copias = ["a", "b", "c"].map((id) => mensagem(id, "org1", AUDIO));
    await Promise.all(copias.map(derivar));

    expect(transcrever).toHaveBeenCalledTimes(1);
    expect(copias.map((c) => c.media_derived_text)).toEqual(Array(3).fill("transcrição 1"));
  });

  it("se a primeira das simultâneas falha, a outra transcreve por conta própria", async () => {
    transcrever.mockReset().mockRejectedValueOnce(new Error("503")).mockResolvedValue("agora foi");
    const a = mensagem("a", "org1", AUDIO);
    const b = mensagem("b", "org1", AUDIO);
    const [ra, rb] = await Promise.all([derivar(a), derivar(b)]);

    expect([ra.status, rb.status]).toEqual(["error", "ok"]);
    expect(b.media_derived_text).toBe("agora foi");
    // E a vez foi solta: a nova tentativa da primeira não fica esperando ninguém.
    expect(await derivar(a)).toMatchObject({ status: "ok" });
    expect(a.media_derived_text).toBe("agora foi");
  });

  it("se a primeira trava, a outra volta para a fila sem pagar e sem ficar presa", async () => {
    vi.useFakeTimers();
    try {
      let soltar: (texto: string) => void = () => {};
      transcrever.mockReset().mockImplementation(() => new Promise((resolve) => (soltar = resolve)));
      const a = mensagem("a", "org1", AUDIO);
      const b = mensagem("b", "org1", AUDIO);
      const [ra, rb] = [derivar(a), derivar(b)];
      await vi.advanceTimersByTimeAsync(TETO_DA_ESPERA_MS + 1);

      expect(await rb).toMatchObject({ status: "retry", retry_at: expect.any(String) });
      expect(transcrever).toHaveBeenCalledTimes(1);
      expect(b.media_derived_status).toBeNull();

      soltar("enfim");
      expect(await ra).toMatchObject({ status: "ok" });
      expect(await derivar(b)).toMatchObject({ status: "ok" });
      expect(b.media_derived_text).toBe("enfim");
      expect(transcrever).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("o que NÃO serve de fonte", () => {
  it("áudio de outra organização, em sequência e ao mesmo tempo", async () => {
    await derivar(mensagem("a", "org1", AUDIO));
    const b = mensagem("b", "org2", AUDIO);
    await derivar(b);
    expect(transcrever).toHaveBeenCalledTimes(2);
    expect(b.media_derived_text).toBe("transcrição 2");

    const novo = Buffer.from("outro áudio, simultâneo");
    await Promise.all([derivar(mensagem("c", "org1", novo)), derivar(mensagem("d", "org2", novo))]);
    expect(transcrever).toHaveBeenCalledTimes(4);
  });

  it("áudio do mesmo tamanho com outro conteúdo", async () => {
    expect(OUTRO_AUDIO.length).toBe(AUDIO.length);
    await derivar(mensagem("a", "org1", AUDIO));
    await derivar(mensagem("b", "org1", OUTRO_AUDIO));
    expect(transcrever).toHaveBeenCalledTimes(2);
  });

  it("marcador de mídia não lida, mesmo gravado como ready", async () => {
    transcrever.mockResolvedValueOnce(MARCADOR_NAO_LIDA);
    const a = mensagem("a", "org1", AUDIO);
    await derivar(a);
    expect(a).toMatchObject({ media_derived_status: "ready", media_derived_text: MARCADOR_NAO_LIDA });

    const b = mensagem("b", "org1", AUDIO);
    await derivar(b);
    expect(transcrever).toHaveBeenCalledTimes(2);
    expect(b.media_derived_text).toBe("transcrição 1");
  });

  it.each<[string, (fonte: Linha) => void]>([
    ["marcador numa linha que tem hash", (f) => (f.media_derived_text = MARCADOR_NAO_LIDA)],
    ["texto vazio", (f) => (f.media_derived_text = " ")],
    ["mensagem redigida", (f) => (f.body = MENSAGEM_REDIGIDA)],
    ["mensagem apagada", (f) => (f.revoked_at = new Date().toISOString())],
    [
      "contato anonimizado",
      (f) => (banco.contacts!.find((c) => c.id === f.contact_id)!.is_anonymized = true),
    ],
    [
      "mensagem fora da janela",
      (f) =>
        (f.sent_at = new Date(Date.now() - (JANELA_DO_REAPROVEITAMENTO_DIAS + 1) * 86_400_000).toISOString()),
    ],
  ])("%s", async (_nome, estragar) => {
    const a = mensagem("a", "org1", AUDIO);
    await derivar(a);
    estragar(a);

    const b = mensagem("b", "org1", AUDIO);
    await derivar(b);
    expect(transcrever).toHaveBeenCalledTimes(2);
    expect(b.media_derived_text).toBe("transcrição 2");
  });
});

describe("reaproveitar nunca atrapalha", () => {
  it.each(["devolve_erro", "lanca"] as const)("a busca que falha (%s) cai na transcrição normal", async (modo) => {
    await derivar(mensagem("a", "org1", AUDIO));
    buscaQuebrada = modo;
    const b = mensagem("b", "org1", AUDIO);

    expect(await derivar(b)).toMatchObject({ status: "ok" });
    expect(b).toMatchObject({ media_derived_text: "transcrição 2", media_derived_status: "ready" });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("não consegui procurar transcrição igual"),
      expect.objectContaining({ message_id: "b" }),
    );
  });

  it("anotar o hash não desfaz o que outro gravou no metadata no meio", async () => {
    aposFicarPronta = (l) => Object.assign(l, { metadata: { ...(l.metadata as Linha), clima: 0.4 }, updated_at: versao() });
    const a = mensagem("a", "org1", AUDIO);
    await derivar(a);
    expect(a).toMatchObject({ media_derived_status: "ready", metadata: { origem: "a", clima: 0.4 } });
  });

  it("o interruptor desligado continua valendo antes do reaproveitamento", async () => {
    await derivar(mensagem("a", "org1", AUDIO));
    banco.organizations![0]!.settings = { crm: { transcrever_audios: false } };
    const b = mensagem("b", "org1", AUDIO);
    expect(await derivar(b)).toMatchObject({ status: "skipped", detail: "transcricao_desligada" });
    expect(b.media_derived_text).toBeNull();
  });
});
