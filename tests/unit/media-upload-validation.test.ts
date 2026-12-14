import { describe, expect, it } from "vitest";

import { mimeParaUpload, validateOutboundMedia } from "@/lib/messaging/media/upload-validation";

const bytes = (...v: number[]) => new Uint8Array([...v, ...new Array(16).fill(0)]);
const ASSINATURA = {
  jpeg: bytes(0xff, 0xd8, 0xff, 0xe0),
  png: bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a),
  gif: bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61),
  webp: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0, 0, 0]),
};

describe("validateOutboundMedia", () => {
  it("recupera o MIME de imagens conhecidas quando o navegador omite o tipo", () => {
    expect(mimeParaUpload("", "foto.JPG", ASSINATURA.jpeg)).toBe("image/jpeg");
    expect(mimeParaUpload("application/octet-stream", "print.png", ASSINATURA.png)).toBe("image/png");
    expect(mimeParaUpload("", "banner.webp", ASSINATURA.webp)).toBe("image/webp");
    expect(mimeParaUpload("", "animacao.gif", ASSINATURA.gif)).toBe("image/gif");
  });

  it("recusa a recuperação quando os primeiros bytes não batem com a extensão", () => {
    // SVG renomeado para .png, texto qualquer e cruzamento de formatos.
    const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>");
    expect(mimeParaUpload("", "x.png", svg)).toBe("application/octet-stream");
    expect(mimeParaUpload("", "x.jpg", ASSINATURA.png)).toBe("application/octet-stream");
    expect(mimeParaUpload("", "x.webp", ASSINATURA.gif)).toBe("application/octet-stream");
    // sem bytes, nada é recuperado
    expect(mimeParaUpload("", "x.png")).toBe("application/octet-stream");
    // SVG nunca, nem com extensão .svg
    expect(mimeParaUpload("", "x.svg", svg)).toBe("application/octet-stream");
  });

  it("não adivinha MIME de extensão desconhecida nem troca um MIME específico", () => {
    expect(mimeParaUpload("", "foto.heic")).toBe("application/octet-stream");
    expect(mimeParaUpload("image/jpeg", "foto.png")).toBe("image/jpeg");
    expect(mimeParaUpload("audio/ogg;codecs=opus", "nota.ogg")).toBe("audio/ogg;codecs=opus");
  });

  it("classifica mimes suportados no kind certo", () => {
    expect(validateOutboundMedia("image/jpeg", 1000)).toEqual({ ok: true, kind: "image" });
    expect(validateOutboundMedia("image/webp", 1000)).toEqual({ ok: true, kind: "image" });
    expect(validateOutboundMedia("video/mp4", 1000)).toEqual({ ok: true, kind: "video" });
    expect(validateOutboundMedia("audio/ogg; codecs=opus", 1000)).toEqual({ ok: true, kind: "audio" });
    expect(validateOutboundMedia("audio/webm", 1000)).toEqual({ ok: true, kind: "audio" });
    expect(validateOutboundMedia("application/pdf", 1000)).toEqual({ ok: true, kind: "document" });
    expect(validateOutboundMedia("text/csv", 1000)).toEqual({ ok: true, kind: "document" });
  });
  it("rejeita mime não suportado", () => {
    const r = validateOutboundMedia("application/x-msdownload", 1000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("unsupported_media_type");
  });
  it("rejeita acima de 50MB", () => {
    const r = validateOutboundMedia("image/jpeg", 51 * 1024 * 1024);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("payload_too_large");
  });
  it("rejeita arquivo vazio", () => {
    const r = validateOutboundMedia("image/jpeg", 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("validation_failed");
  });
});
