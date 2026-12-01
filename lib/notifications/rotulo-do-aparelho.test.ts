import { describe, expect, it } from "vitest";

import { rotuloDoAparelho, truncarUserAgent, USER_AGENT_MAX } from "./rotulo-do-aparelho";

describe("rotuloDoAparelho", () => {
  it.each([
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36", "Chrome", "Android"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1", "Safari", "iPhone"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0", "Edge", "Windows"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7; rv:121.0) Gecko/20100101 Firefox/121.0", "Firefox", "Mac"],
  ])("%s", (ua, navegador, sistema) => {
    expect(rotuloDoAparelho(ua)).toEqual({ navegador, sistema });
  });

  it("ausente ou irreconhecível não inventa nada", () => {
    expect(rotuloDoAparelho(null)).toEqual({ navegador: null, sistema: null });
    expect(rotuloDoAparelho("curl/8")).toEqual({ navegador: null, sistema: null });
  });
});

describe("truncarUserAgent", () => {
  it("corta em 300 caracteres e trata vazio como nulo", () => {
    expect(truncarUserAgent("x".repeat(500))).toHaveLength(USER_AGENT_MAX);
    expect(truncarUserAgent("   ")).toBeNull();
    expect(truncarUserAgent(null)).toBeNull();
  });
});
