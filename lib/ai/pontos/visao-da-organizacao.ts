/**
 * "ESTE MODELO ENXERGA IMAGEM" É UM FATO DA ORGANIZAÇÃO, NÃO DA INSTALAÇÃO.
 *
 * ═══ Por que não mora em `ai_models` ═════════════════════════════════════════
 *
 * `ai_models` é o catálogo da INSTALAÇÃO: uma linha ali vale para todas as
 * empresas do clone. Com o provedor personalizado, cada empresa aponta o
 * PRÓPRIO endpoint (`ai_provider_credentials.base_url`), então "o modelo X
 * aceita imagem" é uma afirmação sobre o gateway DESTA empresa — e não sobre
 * um modelo que a instalação conhece. Gravar isso no catálogo global faria a
 * marca de uma empresa ligar a leitura de foto de todas as outras, no endpoint
 * de cada uma, que ninguém verificou.
 *
 * A decisão do mantenedor na #5523 é esta: a marca é POR ORGANIZAÇÃO. O lugar
 * é o jsonb que já guarda a IA da empresa — `organizations.settings.llm` —,
 * junto de `provider` e `default_model`, sem migration e sem linha nova em
 * `ai_models`.
 *
 * ═══ A forma, e por que ela é tolerante ═════════════════════════════════════
 *
 * `settings` é jsonb livre e compartilhado (`branding`, `security`,
 * `onboarding_state` moram no mesmo objeto). Um campo com forma errada não
 * pode derrubar turno nem tela: o parser cai em "sem marca" — que é o
 * comportamento de antes desta função existir, nunca um desfecho novo.
 *
 * `vision_models` é um mapa `id → boolean`: ausência = "a empresa não declarou"
 * (vale o catálogo `ai_models`), true/false = declaração explícita da empresa.
 * A forma antiga (lista de ids) ainda é lida, cada id como true.
 *
 * ⚠️ A escrita troca só a folha, no banco (`fn_atualizar_setting_da_organizacao`):
 * `update({ settings: { llm } })` apaga `branding`/`security` em silêncio, e
 * `llm` carrega `params`/`enabled_models` que o turno lê. Nem o MERGE em memória
 * serve — ele perde a escrita concorrente de outra chave. O erro aparece dias
 * depois, longe daqui.
 */
import { z } from "zod";

import { atualizarSettingDaOrganizacao } from "@/lib/organizations/atualizar-setting";
import type { createAdminClient } from "@/lib/supabase/admin";

/** O id do provedor cujo endpoint é escolhido pela organização. */
export const PROVEDOR_COM_ENDPOINT_PROPRIO = "custom";

/** A chave dentro de `organizations.settings.llm`. */
export const CHAVE_DAS_MARCAS_DE_VISAO = "vision_models";

/**
 * A forma gravada é `{ [modelId]: boolean }`: a marca da empresa pode ser
 * "enxerga" (true) ou "não enxerga" (false), e AUSÊNCIA é um terceiro estado —
 * "a empresa não declarou", em que vale o catálogo `ai_models`. Uma lista de ids
 * não distinguiria "desligado de propósito" de "nunca declarado".
 *
 * Lê também a forma antiga (lista de ids): cada id vale `true`.
 */
export type MarcasDeVisao = Record<string, boolean>;

const marcasSchema = z
  .union([
    z.array(z.string().min(1)).transform((ids) => Object.fromEntries(ids.map((id) => [id, true]))),
    z.record(z.string().min(1), z.boolean()),
  ])
  .catch({});

/**
 * Lê `settings.llm.vision_models` sem confiar na forma do jsonb.
 *
 * Devolve `{}` para qualquer coisa que não seja um mapa id → boolean (ou a lista antiga de ids) — inclusive
 * `settings` ausente, `llm` nulo ou o campo com o tipo errado.
 */
export function marcasDeVisaoDe(llm: unknown): MarcasDeVisao {
  if (typeof llm !== "object" || llm === null || Array.isArray(llm)) return {};
  const bruto = (llm as Record<string, unknown>)[CHAVE_DAS_MARCAS_DE_VISAO];
  return marcasSchema.parse(bruto ?? {});
}

/**
 * A resposta da ORGANIZAÇÃO para "este modelo enxerga imagem?".
 *
 * `null` = a empresa não declarou nada PARA ESTE MODELO (chave ausente): o
 * chamador cai no catálogo `ai_models`, como antes da marca existir. Só uma
 * marca explícita (true ou false) decide — inclusive para desligar.
 */
export function marcaDeVisaoDe(marcas: MarcasDeVisao, modelId: string): boolean | null {
  return Object.prototype.hasOwnProperty.call(marcas, modelId) ? (marcas[modelId] ?? null) : null;
}

export type ResultadoDaMarca =
  | { ok: true; marcas: MarcasDeVisao }
  | { ok: false; motivo: "leitura_falhou" | "escrita_recusada" };

/**
 * Grava (ou tira) a marca de UM modelo na organização.
 *
 * Usa o client ADMIN, como os outros escritores de `organizations` deste repo:
 * a única policy de escrita da tabela é `orgs_write_platform_admin`, e um
 * UPDATE pelo client de sessão casa ZERO linhas para o admin do próprio tenant
 * com o PostgREST devolvendo SUCESSO — a tela diria "salvo" sem nada gravado.
 * O service role passa por cima da RLS, então o `orgId` é a ÚNICA cerca entre
 * "mudei a IA da minha empresa" e "mudei a de toda instalação"; ele vem da
 * sessão (`requireRole`), NUNCA do corpo da requisição.
 *
 * A escrita NÃO regrava `settings` inteiro: vai por
 * `fn_atualizar_setting_da_organizacao` (D-132), que trava a linha e troca só
 * a folha `llm.vision_models.<modelo>`. Ler o objeto, espalhar em memória e
 * regravá-lo apagaria, em silêncio, a chave que outro escritor (política de
 * MFA, marca, onboarding) gravou entre a leitura e a escrita.
 *
 * A forma antiga (lista de ids) não é objeto, e a função recusa atravessar
 * valor que não é objeto: nesse caso — e só nele — o mapa convertido é gravado
 * de uma vez em `llm.vision_models`.
 */
export async function gravarMarcaDeVisao(p: {
  admin: ReturnType<typeof createAdminClient>;
  orgId: string;
  modelId: string;
  enxerga: boolean;
}): Promise<ResultadoDaMarca> {
  const { data: orgAtual, error: leituraErr } = await p.admin
    .from("organizations")
    .select("settings")
    .eq("id", p.orgId)
    .maybeSingle();
  if (leituraErr || !orgAtual) return { ok: false, motivo: "leitura_falhou" };

  const settingsAtuais = (orgAtual.settings ?? {}) as Record<string, unknown>;
  const llmAtual = settingsAtuais.llm;
  const brutoAtual =
    typeof llmAtual === "object" && llmAtual !== null && !Array.isArray(llmAtual)
      ? (llmAtual as Record<string, unknown>)[CHAVE_DAS_MARCAS_DE_VISAO]
      : undefined;
  const atuais = marcasDeVisaoDe(llmAtual);
  // `false` é gravado, não removido: remover devolveria o modelo ao catálogo.
  const marcas: MarcasDeVisao = { ...atuais, [p.modelId]: p.enxerga };

  // O mapa já é objeto (ou não existe): troca só a folha do modelo. Qualquer
  // outra forma (a lista antiga, lixo) é substituída pelo mapa convertido.
  const folhaSegura =
    brutoAtual === undefined ||
    brutoAtual === null ||
    (typeof brutoAtual === "object" && !Array.isArray(brutoAtual));
  const resultado = folhaSegura
    ? await atualizarSettingDaOrganizacao(
        p.admin,
        p.orgId,
        ["llm", CHAVE_DAS_MARCAS_DE_VISAO, p.modelId],
        p.enxerga,
      )
    : await atualizarSettingDaOrganizacao(p.admin, p.orgId, ["llm", CHAVE_DAS_MARCAS_DE_VISAO], marcas);
  // 0 linhas ou erro do banco: a tela não pode dizer "salvo".
  if (!resultado.ok) return { ok: false, motivo: "escrita_recusada" };

  return { ok: true, marcas };
}
