import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { duplicarAcao, type CampanhaCarregada } from "./acoes";
import { isCampaignMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";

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
function falso(opcoes: { falhaNaCopia?: boolean; falhaNoInsert?: boolean } = {}) {
  const arquivos = new Set([CAMINHO]);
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
          if (opcoes.falhaNaCopia || !arquivos.has(de)) return { error: { message: "Object not found" } };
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
    expect(r).toMatchObject({ ok: false, status: 500 });
    expect(b.inseridas).toHaveLength(0);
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
