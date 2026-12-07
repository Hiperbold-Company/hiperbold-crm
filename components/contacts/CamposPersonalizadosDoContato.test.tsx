import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { CamposPersonalizadosDoContato } from "./CamposPersonalizadosDoContato";
import type { CustomFieldDef } from "@/lib/schemas/settings";

// O papel de quem lê é a única coisa simulada: o resto (régua de visibilidade,
// formatação por tipo) é o código de verdade.
let papel: "viewer" | "agent" | "manager" | "admin" = "agent";
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ role: papel, currency: "BRL", country: "BR" }),
}));

afterEach(cleanup);

const def = (d: Partial<CustomFieldDef> & Pick<CustomFieldDef, "key" | "label" | "type">) =>
  ({ required: false, ...d }) as CustomFieldDef;

const campos: CustomFieldDef[] = [
  def({ key: "texto", label: "Apelido", type: "text" }),
  def({ key: "nasc", label: "Aniversário de casa", type: "date" }),
  def({ key: "qtd", label: "Quantidade", type: "number" }),
  def({ key: "ativo", label: "Aceita contato", type: "boolean" }),
  def({
    key: "plano",
    label: "Plano",
    type: "select",
    options: [{ value: "pro", label: "Profissional" }],
  }),
  def({
    key: "interesses",
    label: "Interesses",
    type: "multiselect",
    options: [
      { value: "a", label: "Alfa" },
      { value: "b", label: "Beta" },
    ],
  }),
  def({ key: "site", label: "Site", type: "url" }),
  def({ key: "vazio", label: "Sem valor", type: "text" }),
  def({ key: "segredo", label: "Renda estimada", type: "text", publico: false }),
];

const valores = {
  texto: "Zé",
  nasc: "2026-03-05",
  qtd: 7,
  ativo: true,
  plano: "pro",
  interesses: ["a", "b"],
  site: "https://exemplo.com.br/x",
  segredo: "R$ 99 mil",
};

function dd(chave: string) {
  return within(screen.getByTestId(`campo-personalizado-${chave}`)).getByText((_, el) => el?.tagName === "DD");
}

describe("CamposPersonalizadosDoContato", () => {
  it("formata cada tipo e usa travessão no vazio", () => {
    papel = "admin";
    render(<CamposPersonalizadosDoContato campos={campos} valores={valores} />);
    expect(screen.getByText("Campos personalizados do contato")).toBeTruthy();
    expect(dd("texto").textContent).toBe("Zé");
    expect(dd("nasc").textContent).toBe("05/03/2026");
    expect(dd("qtd").textContent).toBe("7");
    expect(dd("ativo").textContent).toBe("Sim");
    expect(dd("plano").textContent).toBe("Profissional");
    expect(dd("interesses").textContent).toBe("Alfa, Beta");
    expect(dd("vazio").textContent).toBe("—");
  });

  it("URL vira link que abre em outra aba com rel=noopener", () => {
    papel = "admin";
    render(<CamposPersonalizadosDoContato campos={campos} valores={valores} />);
    const a = within(screen.getByTestId("campo-personalizado-site")).getByRole("link");
    expect(a.getAttribute("href")).toBe("https://exemplo.com.br/x");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toContain("noopener");
  });

  it("URL que não é http(s) fica como texto, sem link", () => {
    papel = "admin";
    render(
      <CamposPersonalizadosDoContato
        campos={[def({ key: "site", label: "Site", type: "url" })]}
        valores={{ site: "javascript:alert(1)" }}
      />,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(dd("site").textContent).toBe("javascript:alert(1)");
  });

  it("campo restrito não aparece para o atendente (nem rótulo, nem valor)", () => {
    papel = "agent";
    render(<CamposPersonalizadosDoContato campos={campos} valores={valores} />);
    expect(screen.queryByText("Renda estimada")).toBeNull();
    expect(screen.queryByText("R$ 99 mil")).toBeNull();
    expect(screen.getByText("Apelido")).toBeTruthy();
  });

  it("campo restrito aparece para o administrador", () => {
    papel = "admin";
    render(<CamposPersonalizadosDoContato campos={campos} valores={valores} />);
    expect(screen.getByText("Renda estimada")).toBeTruthy();
    expect(dd("segredo").textContent).toBe("R$ 99 mil");
  });

  it("sem definições a seção inteira some", () => {
    papel = "admin";
    const { container } = render(<CamposPersonalizadosDoContato campos={[]} valores={valores} />);
    expect(container.innerHTML).toBe("");
  });

  it("só com campos restritos, o atendente não vê nem o título", () => {
    papel = "agent";
    const { container } = render(
      <CamposPersonalizadosDoContato campos={campos.filter((c) => c.key === "segredo")} valores={valores} />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("o botão Editar chama o mesmo gatilho da ficha", async () => {
    papel = "admin";
    const onEditar = vi.fn();
    render(<CamposPersonalizadosDoContato campos={campos} valores={valores} onEditar={onEditar} />);
    await userEvent.click(screen.getByRole("button", { name: /Editar/ }));
    expect(onEditar).toHaveBeenCalledTimes(1);
  });
});
