import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Piso de 12 px no Inbox: nenhum texto que se lê fica abaixo de `text-xs`.
 *
 * `text-2xs` (11 px) só sobrevive em selo numérico curto, contado aqui por
 * arquivo. A allowlist SÓ PODE ENCOLHER.
 */
const RAIZ = path.join(process.cwd(), "components/inbox");

const SELOS_NUMERICOS: Record<string, number> = {
  // posição na fila ("1º"), contador de não lidas e "+N" das etiquetas
  "ConversationListItem.tsx": 3,
  // contador da aba dentro de bolinha, só no celular (`max-md:`)
  "InboxFilters.tsx": 1,
  // número de reações iguais, dentro da pílula sob o balão
  "MessageBubble.tsx": 1,
  // quantidade de respostas do grupo, dentro de bolinha
  "composer/BarraDeRecursos.tsx": 1,
};

const arquivos = fs
  .readdirSync(RAIZ, { recursive: true, encoding: "utf8" })
  .map((f) => f.split(path.sep).join("/"))
  .filter((f) => f.endsWith(".tsx") && !/\.(test|spec)\.tsx$/.test(f));

const ler = (f: string) => fs.readFileSync(path.join(RAIZ, f), "utf8");

describe("Inbox: piso de 12 px", () => {
  it("nenhum arquivo usa `text-[10px]`, `text-[11px]` nem `rd-fs-11`", () => {
    expect(arquivos.length).toBeGreaterThan(0);
    const sujos = arquivos.filter((f) => /text-\[1[01]px\]|rd-fs-11/.test(ler(f)));
    expect(sujos, "use text-xs").toEqual([]);
  });

  it("`text-2xs` só nos selos numéricos da allowlist, na quantidade exata", () => {
    const usos = Object.fromEntries(
      arquivos
        .map((f) => [f, ler(f).match(/text-2xs/g)?.length ?? 0] as const)
        .filter(([, n]) => n > 0),
    );
    expect(usos, "texto que se lê é text-xs; selo que saiu, encolha a allowlist").toEqual(
      SELOS_NUMERICOS,
    );
  });
});
