/**
 * Rótulo amigável do aparelho a partir do User-Agent gravado na inscrição de
 * push ("Chrome no Android"). Função pura, sem dado de fora: UA ausente ou
 * irreconhecível vira `null` e a tela diz "Aparelho sem nome".
 */
export const USER_AGENT_MAX = 300;

export function truncarUserAgent(ua: string | null | undefined): string | null {
  const limpo = (ua ?? "").trim().slice(0, USER_AGENT_MAX);
  return limpo === "" ? null : limpo;
}

export function rotuloDoAparelho(ua: string | null | undefined): { navegador: string | null; sistema: string | null } {
  const u = ua ?? "";
  if (!u) return { navegador: null, sistema: null };
  // A ordem importa: Edge, Opera e Samsung se dizem Chrome; Chrome diz Safari.
  const navegador = /Edg(e|A|iOS)?\//.test(u)
    ? "Edge"
    : /OPR\/|Opera/.test(u)
      ? "Opera"
      : /SamsungBrowser\//.test(u)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(u)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(u)
            ? "Chrome"
            : /Safari\//.test(u)
              ? "Safari"
              : null;
  const sistema = /Android/.test(u)
    ? "Android"
    : /iPhone/.test(u)
      ? "iPhone"
      : /iPad/.test(u)
        ? "iPad"
        : /Windows/.test(u)
          ? "Windows"
          : /Mac OS X|Macintosh/.test(u)
            ? "Mac"
            : /CrOS/.test(u)
              ? "Chromebook"
              : /Linux/.test(u)
                ? "Linux"
                : null;
  return { navegador, sistema };
}
