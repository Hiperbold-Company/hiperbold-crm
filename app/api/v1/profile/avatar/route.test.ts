// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";
import type { AuthUser } from "@/lib/auth/types";

/**
 * A foto do perfil por arquivo, provada pela ROTA.
 *
 * O que a rota entrega é o arquivo no Storage e uma URL do próprio app. Os casos
 * que precisam reprovar se alguém afrouxar:
 *
 *  1. PNG até o limite entra, o campo do USUÁRIO é gravado e a URL devolvida é
 *     relativa (`/api/v1/profile/avatar/…`).
 *  2. GIF (e qualquer coisa fora de png/jpeg/webp) sai com recusa NOMEADA.
 *  3. Arquivo acima do limite sai 413 antes de ser lido.
 *  4. Sem sessão, 401 — não existe upload anônimo.
 *  5. Quem manda `user_id` de OUTRA pessoa no corpo não sobrescreve nada dela:
 *     o id vem da sessão, e o objeto anterior DELA não é apagado.
 */

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: vi.fn(), mfaEmDivida: vi.fn(async () => false) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: vi.fn(async () => null),
}));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarUsuario: vi.fn() }));

import { loadAuthUser, mfaEmDivida } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { BUCKET_DO_AVATAR_DO_PERFIL, TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL } from "@/lib/profile/avatar";
import { DELETE, POST } from "./route";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OUTRA_PESSOA = "22222222-2222-4222-8222-222222222222";

const URL_DA_ROTA = "http://localhost:3000/api/v1/profile/avatar";

/** Só o que o farejador precisa: assinatura PNG + dois bytes de conteúdo. */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

type Espiao = ReturnType<typeof criarEspiao>;

function criarEspiao() {
  const uploads: Array<{ caminho: string; contentType?: string; tamanho: number }> = [];
  const removidos: string[] = [];
  const updates: Array<Record<string, unknown>> = [];
  /** A pasta no Storage: nome do arquivo e quando nasceu. */
  const pasta: Array<{ name: string; created_at: string }> = [];
  const listados: string[] = [];
  const estado = { gravada: null as string | null, aoGravar: null as (() => void) | null, leituraFora: false };

  const admin = {
    auth: {
      admin: {
        getUserById: async (id: string) =>
          estado.leituraFora
            ? { data: { user: null }, error: { message: "fora do ar" } }
            : { data: { user: { id, user_metadata: { avatar_url: estado.gravada } } }, error: null },
      },
    },
    storage: {
      from: (bucket: string) => ({
        upload: async (caminho: string, bytes: Uint8Array, opcoes?: { contentType?: string }) => {
          uploads.push({ caminho, contentType: opcoes?.contentType, tamanho: bytes.byteLength });
          pasta.push({ name: caminho.split("/").at(-1)!, created_at: new Date().toISOString() });
          return { error: null, bucket };
        },
        list: async (prefixo: string, o?: { limit?: number; offset?: number }) => {
          listados.push(prefixo);
          const de = o?.offset ?? 0;
          return { data: pasta.slice(de, de + (o?.limit ?? 100)), error: null };
        },
        remove: async (caminhos: string[]) => {
          removidos.push(...caminhos);
          for (const c of caminhos) {
            const i = pasta.findIndex((f) => c.endsWith(`/${f.name}`));
            if (i >= 0) pasta.splice(i, 1);
          }
          return { error: null };
        },
      }),
    },
  };

  const sessao = {
    auth: {
      updateUser: async (dados: { data: Record<string, unknown> }) => {
        updates.push(dados.data);
        estado.gravada = (dados.data.avatar_url as string | null) ?? null;
        estado.aoGravar?.();
        return { error: null };
      },
    },
  };

  return { admin, sessao, uploads, removidos, updates, pasta, listados, estado };
}

function usuario(avatarUrl: string | null = null): AuthUser {
  return {
    id: USER_ID,
    email: "pessoa@empresa.pt",
    full_name: "Pessoa",
    avatar_url: avatarUrl,
    is_platform_admin: false,
    idioma: "pt-BR",
    organizations: [],
  } as unknown as AuthUser;
}

function arquivo(bytes: Uint8Array, nome: string, tipo: string): File {
  // `Uint8Array<ArrayBufferLike>` não é `BlobPart` para o TS: o `File` recebe a
  // CÓPIA com buffer próprio, que é `ArrayBuffer` de verdade.
  const copia = new Uint8Array(bytes.byteLength);
  copia.set(bytes);
  return new File([copia], nome, { type: tipo });
}

async function postar(form: FormData, extra: Record<string, string> = {}): Promise<NextRequest> {
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  return pedidoComTamanho(URL_DA_ROTA, { method: "POST", body: form });
}

async function corpo(resposta: Response): Promise<{ error?: { code: string; message: string }; data?: { avatar_url?: string } }> {
  return (await resposta.json()) as {
    error?: { code: string; message: string };
    data?: { avatar_url?: string };
  };
}

let espiao: Espiao;

beforeEach(() => {
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true } as never);
  vi.mocked(loadAuthUser).mockResolvedValue(usuario());
  vi.mocked(mfaEmDivida).mockResolvedValue(false);
  espiao = criarEspiao();
  vi.mocked(createAdminClient).mockReturnValue(espiao.admin as never);
  vi.mocked(createClient).mockResolvedValue(espiao.sessao as never);
});

describe("POST /api/v1/profile/avatar", () => {
  it("aceita PNG até o limite, grava o campo do usuário e devolve URL SAME-ORIGIN", async () => {
    // No limite exato: o teto do BUCKET e o da ROTA têm de ser o mesmo número.
    const quaseNoLimite = new Uint8Array(TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL);
    quaseNoLimite.set(PNG_BYTES, 0);

    const form = new FormData();
    form.append("file", arquivo(quaseNoLimite, "foto.png", "image/png"));

    const resposta = await POST(await postar(form));

    expect(resposta.status).toBe(200);
    const json = await corpo(resposta);
    // RELATIVA e no nosso host: cabe no `img-src 'self'` da política alvo. Uma
    // URL absoluta para o Storage de um bucket privado não abriria a foto.
    expect(json.data?.avatar_url).toMatch(
      new RegExp(`^/api/v1/profile/avatar/${USER_ID}\\.[0-9a-f-]{36}$`),
    );

    expect(espiao.uploads).toHaveLength(1);
    expect(espiao.uploads[0]!.contentType).toBe("image/png");
    // O caminho é a pasta do DONO da sessão.
    expect(espiao.uploads[0]!.caminho).toMatch(
      new RegExp(`^perfil/${USER_ID}/[0-9a-f-]{36}$`),
    );
    expect(espiao.uploads[0]!.tamanho).toBe(TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL);

    // O campo gravado é o do PRÓPRIO usuário da sessão.
    expect(espiao.updates).toEqual([{ avatar_url: json.data?.avatar_url }]);
  });

  it("recusa image/gif com erro NOMEADO (415 unsupported_media_type)", async () => {
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0]);
    const form = new FormData();
    form.append("file", arquivo(gif, "anim.gif", "image/gif"));

    const resposta = await POST(await postar(form));

    expect(resposta.status).toBe(415);
    const json = await corpo(resposta);
    expect(json.error?.code).toBe("unsupported_media_type");
    // Nada foi gravado nem enviado.
    expect(espiao.uploads).toHaveLength(0);
    expect(espiao.updates).toHaveLength(0);
  });

  it("recusa SVG (o formato seria servido no NOSSO endereço)", async () => {
    const svg = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`);
    const form = new FormData();
    form.append("file", arquivo(svg, "foto.svg", "image/svg+xml"));

    const resposta = await POST(await postar(form));

    expect(resposta.status).toBe(415);
    expect((await corpo(resposta)).error?.code).toBe("unsupported_media_type");
    expect(espiao.uploads).toHaveLength(0);
  });

  it("recusa arquivo acima do limite com 413 payload_too_large", async () => {
    const grande = new Uint8Array(TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL + 1024);
    grande.set(PNG_BYTES, 0);
    const form = new FormData();
    form.append("file", arquivo(grande, "grande.png", "image/png"));

    const resposta = await POST(await postar(form));

    expect(resposta.status).toBe(413);
    expect((await corpo(resposta)).error?.code).toBe("payload_too_large");
    expect(espiao.uploads).toHaveLength(0);
  });

  it("recusa sem sessão (401 unauthenticated) e não toca no Storage", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(null);
    const form = new FormData();
    form.append("file", arquivo(PNG_BYTES, "foto.png", "image/png"));

    const resposta = await POST(await postar(form));

    expect(resposta.status).toBe(401);
    expect((await corpo(resposta)).error?.code).toBe("unauthenticated");
    expect(espiao.uploads).toHaveLength(0);
  });

  it("usuário de outra organização NÃO sobrescreve o avatar alheio — nem apaga o arquivo dele", async () => {
    // A sessão é de USER_ID e o campo aponta para o arquivo de OUTRA pessoa
    // (dado adulterado: versão antiga, escrita direta no banco).
    const arquivoAlheio = `/api/v1/profile/avatar/${OUTRA_PESSOA}.33333333-3333-4333-8333-333333333333`;
    vi.mocked(loadAuthUser).mockResolvedValue(usuario(arquivoAlheio));

    const form = new FormData();
    form.append("file", arquivo(PNG_BYTES, "foto.png", "image/png"));

    // O corpo pede explicitamente para gravar em OUTRA pessoa.
    const resposta = await POST(await postar(form, { user_id: OUTRA_PESSOA }));

    expect(resposta.status).toBe(200);
    // Gravou a própria linha, com URL da PRÓPRIA pasta…
    expect(espiao.updates).toHaveLength(1);
    expect(String(espiao.updates[0]!.avatar_url)).toContain(`${USER_ID}.`);
    expect(String(espiao.updates[0]!.avatar_url)).not.toContain(OUTRA_PESSOA);
    // …e NÃO apagou o objeto de OUTRA pessoa.
    expect(espiao.removidos).toEqual([]);
    expect(espiao.uploads[0]!.caminho.startsWith(`perfil/${USER_ID}/`)).toBe(true);
  });

  it("ao trocar a própria foto, apaga o objeto anterior DENTRO da própria pasta", async () => {
    const anteriorId = "44444444-4444-4444-8444-444444444444";
    vi.mocked(loadAuthUser).mockResolvedValue(
      usuario(`/api/v1/profile/avatar/${USER_ID}.${anteriorId}`),
    );

    const form = new FormData();
    form.append("file", arquivo(PNG_BYTES, "foto.png", "image/png"));

    const resposta = await POST(await postar(form));

    expect(resposta.status).toBe(200);
    expect(espiao.removidos).toEqual([`perfil/${USER_ID}/${anteriorId}`]);
  });

  it("recusa por rate limit é nomeada (429) e não lê o arquivo", async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: false } as never);
    const form = new FormData();
    form.append("file", arquivo(PNG_BYTES, "foto.png", "image/png"));

    const resposta = await POST(await postar(form));

    expect(resposta.status).toBe(429);
    expect((await corpo(resposta)).error?.code).toBe("rate_limited");
    expect(espiao.uploads).toHaveLength(0);
  });
});

describe("DELETE /api/v1/profile/avatar", () => {
  it("zera o campo e apaga o objeto da própria pasta", async () => {
    const id = "55555555-5555-4555-8555-555555555555";
    vi.mocked(loadAuthUser).mockResolvedValue(usuario(`/api/v1/profile/avatar/${USER_ID}.${id}`));

    const resposta = await DELETE(
      new NextRequest(URL_DA_ROTA, { method: "DELETE" }),
    );

    expect(resposta.status).toBe(200);
    expect(await corpo(resposta)).toMatchObject({ data: { avatar_url: null } });
    expect(espiao.updates).toEqual([{ avatar_url: null }]);
    expect(espiao.removidos).toEqual([`perfil/${USER_ID}/${id}`]);
  });

  it("com link externo colado à mão, zera o campo e NÃO toca no Storage", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(usuario("https://exemplo.com/foto.png"));

    const resposta = await DELETE(
      new NextRequest(URL_DA_ROTA, { method: "DELETE" }),
    );

    expect(resposta.status).toBe(200);
    expect(espiao.updates).toEqual([{ avatar_url: null }]);
    expect(espiao.removidos).toEqual([]);
  });

  it("sem sessão, 401", async () => {
    vi.mocked(loadAuthUser).mockResolvedValue(null);

    const resposta = await DELETE(new NextRequest(URL_DA_ROTA, { method: "DELETE" }));

    expect(resposta.status).toBe(401);
    expect(espiao.updates).toHaveLength(0);
  });
});

describe("segundo fator pendente", () => {
  it("POST: 403 mfa_required, sem gastar o limite nem tocar no Storage", async () => {
    vi.mocked(mfaEmDivida).mockResolvedValue(true);
    vi.mocked(checkRateLimit).mockClear();
    const form = new FormData();
    form.append("file", arquivo(PNG_BYTES, "foto.png", "image/png"));
    const resposta = await POST(await postar(form));
    expect(resposta.status).toBe(403);
    expect((await corpo(resposta)).error?.code).toBe("mfa_required");
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(espiao.uploads).toEqual([]);
    expect(espiao.updates).toEqual([]);
  });

  it("DELETE: 403 mfa_required, e a foto fica", async () => {
    vi.mocked(mfaEmDivida).mockResolvedValue(true);
    const resposta = await DELETE(new NextRequest(URL_DA_ROTA, { method: "DELETE" }));
    expect(resposta.status).toBe(403);
    expect((await corpo(resposta)).error?.code).toBe("mfa_required");
    expect(espiao.updates).toEqual([]);
    expect(espiao.removidos).toEqual([]);
  });
});

describe("arquivos que sobram na pasta", () => {
  const ORFA = "66666666-6666-4666-8666-666666666666";
  const DO_OUTRO = "77777777-7777-4777-8777-777777777777";
  const ha = (minutos: number) => new Date(Date.now() - minutos * 60_000).toISOString();
  const enviar = async () => {
    const form = new FormData();
    form.append("file", arquivo(PNG_BYTES, "foto.png", "image/png"));
    return POST(await postar(form));
  };
  const minha = () => espiao.uploads[0]!.caminho.split("/").at(-1)!;
  const nomes = () => espiao.pasta.map((f) => f.name);

  it("a órfã antiga sai, a foto nova fica, e só a pasta da própria pessoa é lida", async () => {
    espiao.pasta.push({ name: ORFA, created_at: ha(60) });
    expect((await enviar()).status).toBe(200);
    expect(nomes()).toEqual([minha()]);
    expect(new Set(espiao.listados)).toEqual(new Set([`perfil/${USER_ID}`]));
  });

  it("mais de uma página de órfãs: todas saem", async () => {
    for (let i = 0; i < 230; i++) espiao.pasta.push({ name: `velha-${i}`, created_at: ha(60) });
    await enviar();
    expect(nomes()).toEqual([minha()]);
  });

  it("o outro envio já tinha gravado (a sessão ainda mostra a foto velha): a dele sai na hora", async () => {
    espiao.pasta.push({ name: DO_OUTRO, created_at: ha(0) });
    espiao.estado.gravada = `/api/v1/profile/avatar/${USER_ID}.${DO_OUTRO}`;
    await enviar();
    expect(nomes()).toEqual([minha()]);
  });

  it("o outro envio subiu o arquivo e ainda não gravou: o arquivo dele fica", async () => {
    espiao.pasta.push({ name: DO_OUTRO, created_at: ha(0) });
    await enviar();
    expect(nomes()).toEqual([DO_OUTRO, minha()]);
  });

  it("o outro envio gravou logo depois deste: a foto atual é a dele, e quem sai é a deste", async () => {
    espiao.pasta.push({ name: DO_OUTRO, created_at: ha(0) });
    espiao.estado.aoGravar = () => {
      espiao.estado.gravada = `/api/v1/profile/avatar/${USER_ID}.${DO_OUTRO}`;
    };
    await enviar();
    expect(nomes()).toEqual([DO_OUTRO]);
  });

  it("sem conseguir reler a foto atual, a pasta não é varrida e o envio vale", async () => {
    espiao.pasta.push({ name: ORFA, created_at: ha(60) });
    espiao.estado.leituraFora = true;
    expect((await enviar()).status).toBe(200);
    expect(nomes()).toEqual([ORFA, minha()]);
  });
});

describe("a régua do bucket e a da rota", () => {
  it("o bucket é o privado de avatares — não o da mídia de conversa", () => {
    // `whatsapp-media` encolhe pela retenção da organização: guardar a foto de
    // perfil lá faria o expurgo apagar o rosto de quem está na tela.
    expect(BUCKET_DO_AVATAR_DO_PERFIL).toBe("profile-avatars");
  });
});
