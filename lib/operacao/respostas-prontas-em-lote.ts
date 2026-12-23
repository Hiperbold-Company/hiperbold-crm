/**
 * Cria de uma vez o conjunto de respostas prontas que a pessoa escolheu, sempre compartilhado com a
 * empresa. Quem cria é `criarRespostaPronta`; aqui ficam o atalho repetido, a ordem e o desfazer.
 * Chamado pelo primeiro acesso e pela tela Respostas rápidas vazia, cada um com o próprio portão.
 */
import { z } from "zod";

import { resolverAtalhos } from "@/lib/onboarding/respostas-prontas";
import { apagarRespostaPronta, criarRespostaPronta, type DepsDasRespostas } from "@/lib/operacao/respostas-prontas";
import { createTemplateSchema } from "@/lib/schemas/templates";

export const respostasEscolhidasSchema = z
  .array(
    z.object({
      titulo: z.string().trim().min(1).max(80),
      texto: z.string().trim().min(1).max(4096),
      atalho: z.string().trim().max(41),
    }),
  )
  .min(1)
  .max(20);
export type RespostasEscolhidas = z.infer<typeof respostasEscolhidasSchema>;

export type AplicarRespostasResult =
  | { ok: true; criadas: number; semAtalho: number }
  | { ok: false; error: "invalid_input" | "write_failed" };

export async function criarRespostasEmLote(
  deps: DepsDasRespostas,
  escolhidas: RespostasEscolhidas,
  responsavel: string,
  /** Roda depois de todas criadas; se lançar, elas são desfeitas. */
  concluir?: (criadas: number) => Promise<void>,
): Promise<{ criadas: number; semAtalho: number }> {
  const { data: atuais, error } = await deps.supabase
    .from("message_templates")
    .select("shortcut")
    .eq("organization_id", deps.organizationId)
    .not("shortcut", "is", null);
  if (error) throw new Error(error.message);
  const { itens, semAtalho } = resolverAtalhos(
    escolhidas,
    ((atuais ?? []) as Array<{ shortcut: string | null }>).map((l) => l.shortcut),
  );

  // Cada resposta nova nasce no topo da lista: de trás para a frente, a ordem da tela se mantém.
  const criadas: string[] = [];
  try {
    for (const item of [...itens].reverse()) {
      const linha = await criarRespostaPronta(
        deps,
        createTemplateSchema.parse({
          title: item.titulo,
          body: item.texto,
          ...(item.atalho ? { shortcut: item.atalho } : {}),
          shared: true,
        }),
        responsavel,
      );
      criadas.push(linha.id);
    }
    await concluir?.(criadas.length);
  } catch (erro) {
    // Falhou no meio: desfaz as que nasceram, senão "Tente de novo" criaria tudo em dobro.
    await Promise.allSettled(criadas.map((id) => apagarRespostaPronta(deps, id)));
    throw erro;
  }
  return { criadas: criadas.length, semAtalho };
}
