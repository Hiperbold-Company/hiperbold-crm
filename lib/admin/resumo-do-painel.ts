/**
 * Números agregados do Painel da Plataforma (`/admin/dashboard`) e do contador
 * de incidentes do menu. Só contagens: nenhuma linha de cliente sai daqui.
 *
 * Quem chama TEM de ter passado por `requirePlatformAdmin()` antes de entregar o
 * cliente de serviço (que ignora RLS). A rota `dashboard/resumo` é o único
 * chamador.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const SEMANAS_DO_GRAFICO = 12;

/** O dia da instalação é o de São Paulo (mesmo fuso fixo das demais telas de /admin). */
const FUSO = "America/Sao_Paulo";
/** Brasil não tem horário de verão desde 2019: o deslocamento é fixo. */
const DESLOCAMENTO = "-03:00";
const DIA_EM_MS = 24 * 60 * 60 * 1000;

export interface SemanaDeEmpresas {
  /** Segunda-feira da semana (AAAA-MM-DD, calendário de São Paulo). */
  inicio: string;
  total: number;
}

export interface ResumoDoPainel {
  incidentes_abertos: number;
  conversas_hoje: number;
  empresas_por_semana: SemanaDeEmpresas[];
}

/** AAAA-MM-DD de `agora` no calendário de São Paulo. */
function dataEmSp(agora: Date): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: FUSO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(agora);
  const pega = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? "";
  return `${pega("year")}-${pega("month")}-${pega("day")}`;
}

/** Instante (ISO) da meia-noite de hoje em São Paulo. */
export function inicioDoDia(agora: Date): string {
  return new Date(`${dataEmSp(agora)}T00:00:00${DESLOCAMENTO}`).toISOString();
}

/**
 * As segundas-feiras das últimas `n` semanas (a atual é a última), em ordem
 * cronológica. Aritmética em UTC sobre a data de calendário de São Paulo, então
 * não depende do fuso do processo.
 */
export function segundasDasUltimasSemanas(agora: Date, n = SEMANAS_DO_GRAFICO): string[] {
  const [a, m, d] = dataEmSp(agora).split("-").map(Number) as [number, number, number];
  const hoje = Date.UTC(a, m - 1, d);
  const diaDaSemana = new Date(hoje).getUTCDay(); // 0 = domingo
  const segundaAtual = hoje - ((diaDaSemana + 6) % 7) * DIA_EM_MS;
  return Array.from({ length: n }, (_, i) =>
    new Date(segundaAtual - (n - 1 - i) * 7 * DIA_EM_MS).toISOString().slice(0, 10),
  );
}

/** Instante (ISO) em que a semana que começa na segunda `inicio` começa em São Paulo. */
function instanteDaSemana(inicio: string, somarSemanas = 0): string {
  const base = new Date(`${inicio}T00:00:00${DESLOCAMENTO}`).getTime();
  return new Date(base + somarSemanas * 7 * DIA_EM_MS).toISOString();
}

async function contar(consulta: PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
  const { count, error } = await consulta;
  return error ? 0 : (count ?? 0);
}

export async function carregarResumoDoPainel(
  admin: SupabaseClient,
  agora: Date = new Date(),
): Promise<ResumoDoPainel> {
  const segundas = segundasDasUltimasSemanas(agora);

  const [incidentes, conversas, empresasPorSemana] = await Promise.all([
    contar(admin.from("incidents").select("id", { count: "exact", head: true }).eq("status", "open")),
    // "Conversas hoje" = conversas com mensagem hoje, na instalação inteira.
    contar(
      admin
        .from("conversations")
        .select("id", { count: "exact", head: true })
        .gte("last_message_at", inicioDoDia(agora)),
    ),
    // Uma contagem por semana: exata, e sem o teto de linhas do PostgREST.
    Promise.all(
      segundas.map(async (inicio): Promise<SemanaDeEmpresas> => ({
        inicio,
        total: await contar(
          admin
            .from("organizations")
            .select("id", { count: "exact", head: true })
            .gte("created_at", instanteDaSemana(inicio))
            .lt("created_at", instanteDaSemana(inicio, 1)),
        ),
      })),
    ),
  ]);

  return {
    incidentes_abertos: incidentes,
    conversas_hoje: conversas,
    empresas_por_semana: empresasPorSemana,
  };
}
