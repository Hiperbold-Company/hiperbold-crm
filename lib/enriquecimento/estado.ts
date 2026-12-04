/**
 * O ESTADO DO ENRIQUECIMENTO DE UM CONTATO, lido do banco — a MESMA leitura para
 * a rota de busca e para o resumo do painel (`crm-summary`), para o botão e a
 * rota nunca discordarem.
 *
 * Admin client: TODA consulta filtra a organização recebida, que o chamador
 * resolveu da sessão (nunca do corpo) e cujo contato ele já autorizou pela RLS.
 * O NEGÓCIO do contato é a exceção: é lido com o client da SESSÃO, para a RLS
 * decidir se quem pede o enxerga, e os campos não públicos (`publico: false`)
 * ficam fora quando quem pede não é administrador.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { peekRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { roleAtLeast } from "@/lib/auth/types";
import { chavesRestritasDaOrganizacao } from "@/lib/campos/chaves-restritas";
import { leitorVeCamposRestritos, recortarValores, type LeitorDosCampos } from "@/lib/campos/recorte-por-papel";

import { temChaveDoProvedor } from "./busca";
import {
  dadosDoEnriquecimentoSchema,
  dominioCorporativo,
  empresaDoContato,
  escolherCaminhos,
  FONTE_SEM_RESULTADO,
  JANELA_DIARIA_SEGUNDOS,
  LIMITE_DIARIO_POR_ORGANIZACAO,
  statusDoEnriquecimento,
  type CaminhosDaBusca,
  type DadosDoEnriquecimento,
  type FonteDoEnriquecimento,
  type StatusDoEnriquecimento,
} from "./regras";

export function bucketDaOrganizacao(org: string): string {
  return `enriquecimento-org:${org}`;
}

export interface ContatoParaEnriquecer {
  id: string;
  email: string | null;
  custom_fields: unknown;
  city?: string | null;
  state?: string | null;
}

export interface RegistroDoEnriquecimento {
  dados: DadosDoEnriquecimento;
  fonte: FonteDoEnriquecimento;
  coletado_em: string;
}

export interface EstadoDoContato {
  registro: RegistroDoEnriquecimento | null;
  /** A linha existe mas não passou no schema (dado corrompido): o painel acusa erro. */
  registroInvalido: boolean;
  caminhos: CaminhosDaBusca;
  dominio: string | null;
  empresa: string | null;
  temChave: boolean;
  settings: unknown;
  /** País da organização (ISO alpha-2; null = Brasil). Situa a pesquisa por nome. */
  pais: string | null;
  status: StatusDoEnriquecimento;
}

function objeto(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * Os `custom_fields` do negócio mais recente do contato que QUEM PEDE enxerga: lido pela sessão
 * (RLS), recortado pelos campos não públicos quando o papel não é administrador. Falha de leitura
 * (do negócio ou das chaves restritas) = sem campos do negócio: fecha, nunca vaza.
 */
async function camposDoNegocioVisivel(
  sessao: SupabaseClient,
  admin: SupabaseClient,
  org: string,
  contactId: string,
  papel: string,
): Promise<Record<string, unknown> | null> {
  try {
    const negocio = await sessao
      .from("crm_leads")
      .select("custom_fields")
      .eq("organization_id", org)
      .eq("contact_id", contactId)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (negocio.error) return null;
    const campos = objeto((negocio.data as { custom_fields?: unknown } | null)?.custom_fields);
    if (!campos) return null;
    const leitor = papel as LeitorDosCampos;
    if (leitorVeCamposRestritos(leitor)) return campos;
    const restritas = await chavesRestritasDaOrganizacao(admin, org);
    if (!restritas.ok) return null;
    return recortarValores(campos, restritas.chaves, leitor);
  } catch {
    return null;
  }
}

/**
 * Os `custom_fields` do PRÓPRIO contato com o mesmo recorte por papel do `GET /contacts/:id`:
 * campo marcado como restrito não alimenta a busca de quem não o enxerga. Falha ao ler as
 * chaves restritas fecha (nenhum campo), nunca vaza.
 */
async function camposDoContatoVisivel(
  admin: SupabaseClient,
  org: string,
  campos: Record<string, unknown> | null,
  papel: string,
): Promise<Record<string, unknown> | null> {
  if (!campos) return null;
  const leitor = papel as LeitorDosCampos;
  if (leitorVeCamposRestritos(leitor)) return campos;
  try {
    const restritas = await chavesRestritasDaOrganizacao(admin, org);
    if (!restritas.ok) return null;
    return recortarValores(campos, restritas.chaves, leitor);
  } catch {
    return null;
  }
}

export async function estadoDoContato(
  admin: SupabaseClient,
  sessao: SupabaseClient,
  org: string,
  contato: ContatoParaEnriquecer,
  papel: string,
  agora: Date = new Date(),
): Promise<EstadoDoContato> {
  const [registro, organizacao, camposDoNegocio, usadas, camposDoContato] = await Promise.all([
    admin
      .from("contact_enrichments")
      .select("dados, fonte, coletado_em, tentativa_em")
      .eq("organization_id", org)
      .eq("contact_id", contato.id)
      .maybeSingle(),
    admin.from("organizations").select("settings, country").eq("id", org).maybeSingle(),
    camposDoNegocioVisivel(sessao, admin, org, contato.id, papel),
    peekRateLimit(bucketDaOrganizacao(org), JANELA_DIARIA_SEGUNDOS),
    camposDoContatoVisivel(admin, org, objeto(contato.custom_fields), papel),
  ]);
  if (registro.error) throw new Error(`ler contact_enrichments: ${registro.error.message}`);
  const settings = (organizacao.data as { settings?: unknown } | null)?.settings ?? null;
  const temChave = await temChaveDoProvedor(admin, org, settings);
  const dominio = dominioCorporativo(contato.email);
  const empresa = empresaDoContato(camposDoContato, camposDoNegocio);
  const paisLido = (organizacao.data as { country?: unknown } | null)?.country;
  const pais = typeof paisLido === "string" && /^[A-Z]{2}$/.test(paisLido) ? paisLido : null;
  const caminhos = escolherCaminhos({ dominio, empresa, temChaveDoProvedor: temChave });

  let lido: RegistroDoEnriquecimento | null = null;
  let registroInvalido = false;
  const linha = registro.data as {
    dados: unknown;
    fonte: string;
    coletado_em: string;
    tentativa_em?: string | null;
  } | null;
  // Linha só de tentativa (paga, sem resultado): não há dado a mostrar e não é dado corrompido.
  const soTentativa = linha?.fonte === FONTE_SEM_RESULTADO;
  if (linha && !soTentativa) {
    const parsed = dadosDoEnriquecimentoSchema.safeParse(linha.dados);
    if (parsed.success && (linha.fonte === "site" || linha.fonte === "busca")) {
      lido = { dados: parsed.data, fonte: linha.fonte, coletado_em: linha.coletado_em };
    } else {
      registroInvalido = true;
    }
  }

  const status = statusDoEnriquecimento({
    caminhos,
    temChaveDoProvedor: temChave,
    coletadoEm: linha && !soTentativa ? linha.coletado_em : null,
    tentativaEm: soTentativa ? (linha?.tentativa_em ?? linha?.coletado_em ?? null) : (linha?.tentativa_em ?? null),
    parcial: lido?.dados.parcial ?? false,
    limiteOrgAtingido: usadas >= LIMITE_DIARIO_POR_ORGANIZACAO,
    gerenteOuAcima: roleAtLeast(papel, "manager"),
    agora,
  });
  return { registro: lido, registroInvalido, caminhos, dominio, empresa, temChave, settings, pais, status };
}

const NOME_DO_PAIS: Record<string, string> = { BR: "Brasil", US: "United States", PT: "Portugal" };

/**
 * Onde situar a pesquisa por nome: o país DA ORGANIZAÇÃO, nunca a cidade ou a UF da pessoa,
 * que são dado pessoal e não saem para o provedor externo (promessa do cabeçalho de regras.ts).
 */
export function localDaBusca(pais: string | null): string {
  return (pais && NOME_DO_PAIS[pais]) || (pais ?? "Brasil");
}
