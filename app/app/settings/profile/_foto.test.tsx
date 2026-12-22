import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render } from "@/tests/helpers/render-com-confirmacao";
import { ProfileForm } from "./_form";

/** A foto do perfil (401) pela tela: enviar, recusar antes do envio, remover e o link recolhido. */

const h = vi.hoisted(() => ({ salvar: vi.fn(async (_: unknown) => ({ ok: true })), refresh: vi.fn() }));
vi.mock("@/app/actions/settings/updateProfile", () => ({ updateProfile: h.salvar }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));

const NOVA = "/api/v1/profile/avatar/11111111-1111-4111-8111-111111111111.22222222-2222-4222-8222-222222222222";
const buscar = vi.fn();

function abrir(avatar: string | null) {
  render(
    <ProfileForm
      email="dona@empresa.com"
      initialFullName="Dona da Empresa"
      initialAvatarUrl={avatar}
      initialLocale="pt-BR"
      initialTimezone="America/Sao_Paulo"
    />,
  );
}
const escolher = (arquivo: File) =>
  fireEvent.change(screen.getByLabelText("Foto do perfil"), { target: { files: [arquivo] } });
const png = () => new File(["x"], "foto.png", { type: "image/png" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", buscar);
  buscar.mockImplementation(async (_u: string, init: RequestInit) => ({
    ok: true,
    status: 200,
    json: async () => ({ data: { avatar_url: init.method === "DELETE" ? null : NOVA } }),
  }));
});

describe("foto do perfil", () => {
  it("envia na hora, atualiza o menu, e o Salvar seguinte NÃO manda a foto de volta", async () => {
    abrir("https://exemplo.com/antiga.png");
    escolher(png());
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    expect(buscar).toHaveBeenCalledWith("/api/v1/profile/avatar", expect.objectContaining({ method: "POST" }));

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(h.salvar).toHaveBeenCalled());
    expect(h.salvar.mock.calls[0]![0]).not.toHaveProperty("avatar_url");
  });

  it("recusa formato e tamanho antes de enviar", () => {
    abrir(null);
    escolher(new File(["x"], "a.gif", { type: "image/gif" }));
    expect(screen.getByRole("alert").textContent).toBe("Use PNG, JPG ou WebP.");
    escolher(new File([new Uint8Array(2 * 1024 * 1024 + 1)], "a.png", { type: "image/png" }));
    expect(screen.getByRole("alert").textContent).toBe("A foto precisa ter até 2 MB.");
    expect(buscar).not.toHaveBeenCalled();
  });

  it("a falha da rota vira frase, e a sessão vencida tem a sua", async () => {
    abrir(null);
    buscar.mockResolvedValueOnce({ ok: false, status: 401 });
    escolher(png());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Sua sessão expirou. Entre de novo para enviar a foto."),
    );
  });

  it("remover pede confirmação; sem foto não há o que remover", async () => {
    abrir(NOVA);
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    expect(buscar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sim" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remover" })).toBeNull());
    expect(buscar).toHaveBeenCalledWith("/api/v1/profile/avatar", { method: "DELETE" });
  });

  it("o link fica recolhido, nunca mostra o endereço da foto enviada, e só vai no Salvar se mudar", async () => {
    abrir(NOVA);
    const campo = screen.getByLabelText("Avatar URL") as HTMLInputElement;
    expect(campo.closest("details")!.open).toBe(false);
    expect(campo.value).toBe("");
    fireEvent.change(campo, { target: { value: "https://exemplo.com/nova.png" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(h.salvar).toHaveBeenCalled());
    expect(h.salvar.mock.calls[0]![0]).toMatchObject({ avatar_url: "https://exemplo.com/nova.png" });
  });
});
