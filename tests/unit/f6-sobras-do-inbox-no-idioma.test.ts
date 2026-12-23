/** Fase 6, sobras: tamanho de arquivo e data do Chat no formato do idioma da pessoa. */
import { enUS, ptBR } from "date-fns/locale";
import { describe, expect, it } from "vitest";

import { formatBytes } from "@/components/inbox/media/media-utils";
import { rotuloDoDiaDaLista } from "@/lib/inbox/dias-da-lista";

describe("o Chat no idioma da pessoa", () => {
  it("o tamanho do arquivo usa o separador do idioma", () => {
    expect(formatBytes(1536, "en")).toBe("1.5 KB");
    expect(formatBytes(1536)).toBe("1,5 KB");
  });

  it("o separador de dia da lista segue a ordem do idioma", () => {
    const agora = new Date("2026-12-22T12:00:00");
    expect(rotuloDoDiaDaLista("2026-03-25T12:00:00", enUS, agora)).toContain("03/25");
    expect(rotuloDoDiaDaLista("2026-03-25T12:00:00", ptBR, agora)).toContain("25/03");
  });
});
