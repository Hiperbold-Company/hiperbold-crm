/** Conta que entrou sem empresa ativa: cada hub dizia só o título. Agora mostra o aviso e a saída. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { NavHub } from "@/components/shell/NavHub";
import type { NavGroupId } from "@/lib/navigation/registry";

afterEach(cleanup);

const GRUPOS: NavGroupId[] = ["ia", "crm", "analise", "organizacao"];
const hub = (group: NavGroupId, role: "admin" | null) => (
  <NavHub group={group} role={role} isPlatformAdmin={false} title="Título" subtitle="" modulosLigados={[]} />
);

describe.each(GRUPOS)("hub %s", (grupo) => {
  it("sem empresa: aviso e link para configurar", () => {
    render(hub(grupo, null));
    expect(screen.getByText(/Você não tem nenhuma organização ativa/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Configurar minha organização" }).getAttribute("href")).toBe("/get-started");
  });

  it("CONTROLE: com empresa, sem aviso", () => {
    render(hub(grupo, "admin"));
    expect(screen.queryByText(/Você não tem nenhuma organização ativa/)).toBeNull();
  });
});
