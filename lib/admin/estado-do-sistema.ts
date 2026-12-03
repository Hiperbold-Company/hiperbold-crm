/**
 * O estado de cada componente da instalação para `/admin/sistema`, a partir do
 * corpo do `/api/v1/health`. Puro e sem `next/*`: o cliente importa só os tipos.
 *
 * Só sai o ESTADO e a latência. O corpo do health traz `reason` e `error` (e,
 * em modo verboso, o endereço); nenhum deles passa por aqui, de propósito.
 */
export type EstadoDoComponente = "ok" | "degradado" | "fora";

export type IdDoComponente = "app" | "banco" | "redis" | "canal_qr" | "worker";

export interface ComponenteDoSistema {
  id: IdDoComponente;
  estado: EstadoDoComponente;
  /** `null` quando não há medida (o app responder já é a prova de que está de pé). */
  latencia_ms: number | null;
}

export interface EstadoDoSistema {
  componentes: ComponenteDoSistema[];
}

type CheckDaSaude = { status?: unknown; latency_ms?: unknown };

/** Corpo `checks` do /health: `supabase`, `redis`, `worker`, `scheduler` e o do canal por QR code. */
export type ChecksDaSaude = Record<string, CheckDaSaude | undefined>;

/**
 * O check do canal por QR code é o que sobra depois dos conhecidos. O nome do
 * provider não pode aparecer fora de `lib/channels/` (`lint:channels`), então a
 * busca é por exclusão, e não pelo nome da chave.
 */
const CHAVES_CONHECIDAS = ["supabase", "redis", "worker", "scheduler"];
function checkDoCanalQr(checks: ChecksDaSaude): CheckDaSaude | undefined {
  return Object.entries(checks).find(([chave]) => !CHAVES_CONHECIDAS.includes(chave))?.[1];
}

function estadoDe(status: unknown): EstadoDoComponente {
  if (status === "ok") return "ok";
  if (status === "degraded") return "degradado";
  // Qualquer coisa que não seja ok/degradado (inclusive ausente) conta como fora:
  // um estado que não se sabe ler não pode aparecer como saudável.
  return "fora";
}

function latenciaDe(valor: unknown): number | null {
  return typeof valor === "number" && Number.isFinite(valor) && valor >= 0 ? Math.round(valor) : null;
}

function componente(id: IdDoComponente, check: CheckDaSaude | undefined): ComponenteDoSistema {
  return { id, estado: estadoDe(check?.status), latencia_ms: latenciaDe(check?.latency_ms) };
}

export function estadoDoComponente(checks: ChecksDaSaude): EstadoDoSistema {
  return {
    componentes: [
      // Quem está respondendo esta pergunta é o app.
      { id: "app", estado: "ok", latencia_ms: null },
      componente("banco", checks.supabase),
      componente("redis", checks.redis),
      componente("canal_qr", checkDoCanalQr(checks)),
      componente("worker", checks.worker),
    ],
  };
}
