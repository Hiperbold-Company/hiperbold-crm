/**
 * Chamada de voz pelo WhatsApp é função oculta (`voz-whatsapp`). Ela aparece só para a
 * organização em acesso antecipado, e quem decide é o SERVIDOR (`funcaoVisivel`, chamado em
 * `app/app/connections/page.tsx` e `app/app/settings/security/page.tsx`): a tela recebe o
 * booleano pronto. As rotas de voz seguem com papel e opt-in da empresa.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { funcaoOculta } from "@/lib/hiperbold/funcoes-ocultas";
import { funcaoVisivel } from "@/lib/hiperbold/acesso-antecipado";

const h = vi.hoisted(() => ({ busca: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(h.busca),
  usePathname: () => "/app/connections",
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { is_platform_admin: false, support: null } }),
  usePermission: () => true,
}));
vi.mock("@/hooks/channels/useConexoes", () => ({
  useConexoes: () => ({ data: [], isPending: false, isError: false, refetch: vi.fn() }),
}));
vi.mock("@/components/connections/CanalInstanciaClient", () => ({ CanalInstanciaClient: () => <div>instancia</div> }));
vi.mock("@/components/connections/RedesSociaisClient", async (original) => ({
  ...((await original()) as object),
  RedesSociaisClient: ({ plataformas }: { plataformas?: string[] }) => <div>conteudo-sociais:{plataformas?.join(",")}</div>,
}));
vi.mock("@/components/connections/CanalGraphParceiroClient", () => ({ CanalGraphParceiroClient: () => null }));
vi.mock("@/components/connections/ConectarComAMeta", () => ({ ConectarComAMeta: () => null }));
vi.mock("@/components/connections/CanalParceiroClient", () => ({ CanalParceiroClient: () => null }));
vi.mock("@/components/connections/CanalVozClient", () => ({ CanalVozClient: () => null }));
vi.mock("@/components/connections/TemplatesParceiroClient", () => ({ TemplatesParceiroClient: () => null }));
vi.mock("@/components/connections/TelefoniaClient", () => ({ TelefoniaClient: () => null }));

import { ConexoesShell } from "@/components/connections/ConexoesShell";

function montar(props: { vozLiberada?: boolean } = {}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ConexoesShell wahaConfigured={false} wacallsConfigured={false} {...props} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  h.busca = "";
});

describe("chamada de voz no Criar de Conexões", () => {
  it.skipIf(!funcaoOculta("voz-whatsapp"))("sem acesso antecipado o tipo de voz não aparece, nem abrindo ?aba=voz", () => {
    h.busca = "aba=voz";
    montar();
    expect(screen.queryByTestId("criar-tipo-voz")).toBeNull();
  });

  it("com acesso antecipado o tipo de voz (pareamento por QR) aparece", () => {
    h.busca = "aba=voz";
    montar({ vozLiberada: true });
    expect(screen.getByTestId("criar-tipo-voz")).toBeInTheDocument();
  });
});

describe("funcaoVisivel decide pela lista de acesso antecipado", () => {
  it("voz-whatsapp segue oculta para qualquer organização enquanto a lista estiver vazia", () => {
    expect(funcaoVisivel("voz-whatsapp", "d500642e-ccde-46e6-90bd-94868f35c11a")).toBe(!funcaoOculta("voz-whatsapp"));
    expect(funcaoVisivel("voz-whatsapp", null)).toBe(!funcaoOculta("voz-whatsapp"));
  });

  it("organização da lista vê; as demais não (mesmo mecanismo das redes sociais)", () => {
    expect(funcaoVisivel("conexao-redes-sociais", "d500642e-ccde-46e6-90bd-94868f35c11a")).toBe(true);
    expect(funcaoVisivel("conexao-redes-sociais", "00000000-0000-0000-0000-000000000000")).toBe(
      !funcaoOculta("conexao-redes-sociais"),
    );
    expect(funcaoVisivel("conexao-redes-sociais", undefined)).toBe(!funcaoOculta("conexao-redes-sociais"));
  });
});
