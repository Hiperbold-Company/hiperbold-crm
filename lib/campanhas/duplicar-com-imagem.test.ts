import type { SupabaseClient } from "@supabase/supabase-js";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";

import { duplicarAcao, prepararAcao, type CampanhaCarregada } from "./acoes";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { ApiError } from "@/lib/api/types";
import { isCampaignMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

const ORG = "11111111-1111-4111-8111-111111111111";
const ORIGEM = "22222222-2222-4222-8222-222222222222";
const CAMINHO = `${ORG}/campanhas/${ORIGEM}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`;

const campanha = (imagem: boolean) =>
  ({
    id: ORIGEM,
    organization_id: ORG,
    name: "Natal",
    message_body: "Boas festas",
    ...(imagem
      ? { media_storage_path: CAMINHO, media_mime: "image/png", media_filename: "natal.png", media_size_bytes: 10 }
      : {}),
  }) as CampanhaCarregada;

/** Banco e Storage em memória. */
function falso(opcoes: { falhaNaCopia?: boolean; falhaNoInsert?: boolean; arquivoApagado?: boolean } = {}) {
  const arquivos = new Set(opcoes.arquivoApagado ? [] : [CAMINHO]);
  const inseridas: Array<Record<string, unknown>> = [];
  const admin = {
    from: () => ({
      insert: (linha: Record<string, unknown>) => ({
        select: () => ({
          single: async () => {
            if (opcoes.falhaNoInsert) return { data: null, error: { message: "recusado" } };
            inseridas.push(linha);
            return { data: { id: linha.id }, error: null };
          },
        }),
      }),
    }),
    storage: {
      from: () => ({
        copy: async (de: string, para: string) => {
          if (opcoes.falhaNaCopia) return { error: { message: "fetch failed" } };
          // A forma do `StorageApiError` para objeto ausente: 404 no corpo, às vezes sob HTTP 400.
          if (!arquivos.has(de)) return { error: { message: "Object not found", status: 400, statusCode: "404" } };
          arquivos.add(para);
          return { error: null };
        },
        remove: async (caminhos: string[]) => {
          for (const c of caminhos) arquivos.delete(c);
          return { error: null };
        },
      }),
    },
  } as unknown as SupabaseClient;
  return { admin, arquivos, inseridas };
}

describe("duplicar campanha com imagem", () => {
  it("a cópia ganha um arquivo próprio, na pasta dela", async () => {
    const b = falso();
    const r = await duplicarAcao(b.admin, campanha(true), "autor");
    expect(r.ok).toBe(true);
    const nova = b.inseridas[0]!;
    const caminho = nova.media_storage_path as string;
    expect(isCampaignMediaPathOwnedBy(caminho, ORG, nova.id as string)).toBe(true);
    expect(b.arquivos).toEqual(new Set([CAMINHO, caminho]));
    expect(nova).toMatchObject({
      organization_id: ORG,
      media_mime: "image/png",
      media_filename: "natal.png",
      media_size_bytes: 10,
    });
  });

  it("se a cópia do arquivo falha, avisa e não cria campanha sem a imagem", async () => {
    const b = falso({ falhaNaCopia: true });
    const r = await duplicarAcao(b.admin, campanha(true), "autor");
    expect(r).toMatchObject({ ok: false });
    expect(b.inseridas).toHaveLength(0);
  });

  it("o aviso de falha na cópia aparece na tela com o texto da rota", async () => {
    const r = await duplicarAcao(falso({ falhaNaCopia: true }).admin, campanha(true), "autor");
    if (r.ok) throw new Error("deveria recusar");
    showApiError(new ApiError(r.status, r.codigo, undefined, "req-1", r.mensagem));
    expect(toast.error).toHaveBeenCalledWith(
      "Não foi possível copiar a imagem da campanha, então a cópia não foi criada. Tente novamente.",
      expect.anything(),
    );
  });

  it("arquivo de origem apagado: cria a cópia sem imagem e diz que foi sem ela", async () => {
    const b = falso({ arquivoApagado: true });
    const r = await duplicarAcao(b.admin, campanha(true), "autor");
    expect(r).toMatchObject({ ok: true, sem_imagem: true });
    const nova = b.inseridas[0]!;
    // Os quatro campos de mídia ficam nulos juntos (CHECK campaigns_media_campos_juntos).
    for (const campo of ["media_storage_path", "media_mime", "media_filename", "media_size_bytes"]) {
      expect(nova[campo] ?? null).toBeNull();
    }
    expect(b.arquivos.size).toBe(0);
  });

  it("modelo com cabeçalho de imagem: a cópia sem imagem não é preparada", async () => {
    const origem = {
      ...campanha(true),
      channel_session_id: "33333333-3333-4333-8333-333333333333",
      message_mode: "template",
      provider_template_name: "natal",
      provider_template_language: "pt_BR",
      provider_template_variables: {},
      base_legal: "consent",
    } as CampanhaCarregada;
    const b = falso({ arquivoApagado: true });
    expect((await duplicarAcao(b.admin, origem, "autor")).ok).toBe(true);

    const consulta = {
      select: () => consulta,
      eq: () => consulta,
      maybeSingle: async () => ({
        data: {
          name: "natal",
          language: "pt_BR",
          status: "APPROVED",
          category: "MARKETING",
          parameter_format: null,
          saved_values: {},
          components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Boas festas" }],
        },
        error: null,
      }),
    };
    const espelho = { from: () => consulta } as unknown as SupabaseClient;
    const copia = { ...b.inseridas[0]!, status: "draft" } as unknown as CampanhaCarregada;
    expect(await prepararAcao(espelho, copia, new Date())).toMatchObject({
      ok: false,
      codigo: "campanha_modelo_variaveis",
    });
  });

  it("se a campanha não grava, o arquivo copiado não fica para trás", async () => {
    const b = falso({ falhaNoInsert: true });
    const r = await duplicarAcao(b.admin, campanha(true), "autor");
    expect(r.ok).toBe(false);
    expect(b.arquivos).toEqual(new Set([CAMINHO]));
  });

  it("sem imagem, duplica como antes", async () => {
    const b = falso();
    const r = await duplicarAcao(b.admin, campanha(false), "autor");
    expect(r.ok).toBe(true);
    expect(b.inseridas[0]).not.toHaveProperty("media_storage_path");
    expect(b.arquivos).toEqual(new Set([CAMINHO]));
  });
});
