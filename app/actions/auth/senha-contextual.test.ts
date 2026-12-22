/**
 * No servidor, `signUp` e `updatePassword` recusam a senha com a marca ou com o e-mail antes de
 * chamar o provedor de login; `signInWithPassword` continua aceitando a senha curta de quem já tem conta.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { signInviteToken } from "@/lib/auth/invite-token";
import { MENSAGEM_DA_SENHA_CONTEXTUAL } from "@/lib/auth/senha-contextual";

const h = vi.hoisted(() => ({
  marcaDaSaida: vi.fn(),
  signUp: vi.fn(),
  signIn: vi.fn(),
  updateUser: vi.fn(),
  loadAuthUser: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "198.51.100.42" }) }));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: h.marcaDaSaida }));
vi.mock("@/lib/auth/politica-de-cadastro", () => ({ modoDeCadastro: async () => "aberto" }));
vi.mock("@/lib/onboarding/precisa-pagar", () => ({ compraPeloClienteDisponivel: async () => false }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => false }));
vi.mock("@/lib/auth/convite-no-gotrue", () => ({
  lerConfigPublicaDoGoTrue: async () => ({ disable_signup: false }),
  criarContaDeConvite: vi.fn(),
}));
vi.mock("@/lib/auth/rate-limit", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  authRateLimited: async () => false,
  mfaBloqueadoPorFalhas: async () => false,
}));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: h.loadAuthUser }));
vi.mock("@/lib/auth/cache-curto", () => ({ invalidarUsuario: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined, hashEmail: () => "hash" }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      signUp: h.signUp,
      signInWithPassword: h.signIn,
      getUser: async () => ({ data: { user: { id: "u1", email: "teodoro@empresa.test" } }, error: null }),
      updateUser: h.updateUser,
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1", nextLevel: "aal1" } }) },
      signOut: async () => ({ error: null }),
    },
  }),
}));

import { signInWithPassword } from "./signInWithPassword";
import { signUp } from "./signUp";
import { updatePassword } from "./updatePassword";

const ORG = "22222222-2222-4222-8222-222222222222";
const RECUSA = {
  ok: false,
  error: "validation_error",
  details: { password: [MENSAGEM_DA_SENHA_CONTEXTUAL] },
};
const senhas = (senha: string) => ({ password: senha, password_confirm: senha });

beforeEach(() => {
  vi.clearAllMocks();
  h.marcaDaSaida.mockImplementation(async (org: string | null) => ({ nome: org ? "Clinica Luz" : "MarcaDaCasa" }));
  h.signUp.mockResolvedValue({ data: { user: { id: "u1" }, session: null }, error: null });
  h.updateUser.mockResolvedValue({ data: {}, error: null });
  h.loadAuthUser.mockResolvedValue({ id: "u1", idioma: "pt-BR", organizations: [{ organization_id: ORG }] });
});

describe("cadastro", () => {
  const novo = (senha: string, email = "pessoa@empresa.test") => ({ org_name: "Nova", email, ...senhas(senha) });

  it("recusa a marca da instalação e a parte do e-mail, sem criar a conta", async () => {
    expect(await signUp(novo("MarcaDaCasa#2026"))).toEqual(RECUSA);
    expect(await signUp(novo("X9!teodoro#771", "teodoro@empresa.test"))).toEqual(RECUSA);
    expect(h.signUp).not.toHaveBeenCalled();
  });

  it("no convite, a marca é a da empresa que convidou", async () => {
    const token = signInviteToken({
      invite_id: "33333333-3333-4333-8333-333333333333",
      email: "ana@clinica.test",
      organization_id: ORG,
      role: "agent",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const entrada = { full_name: "Ana", email: "ana@clinica.test", ...senhas("ClinicaLuz!2026") };
    expect(await signUp(entrada, token)).toEqual(RECUSA);
    expect(h.signUp).not.toHaveBeenCalled();
  });

  it("senha boa passa, inclusive com a marca ilegível", async () => {
    h.marcaDaSaida.mockRejectedValue(new Error("banco fora"));
    expect(await signUp(novo("V7k#pQ2$mZ9x"))).toMatchObject({ ok: true });
    expect(h.signUp).toHaveBeenCalledTimes(1);
  });
});

describe("troca de senha", () => {
  it("recusa a marca da empresa e o e-mail, sem trocar", async () => {
    expect(await updatePassword(senhas("ClinicaLuz#2026"))).toEqual(RECUSA);
    expect(await updatePassword(senhas("X9!teodoro#771"))).toEqual(RECUSA);
    expect(h.updateUser).not.toHaveBeenCalled();
  });

  it("senha boa troca, mesmo sem conseguir ler o perfil", async () => {
    h.loadAuthUser.mockRejectedValue(new Error("banco fora"));
    await updatePassword(senhas("V7k#pQ2$mZ9x"));
    expect(h.updateUser).toHaveBeenCalledWith({ password: "V7k#pQ2$mZ9x" });
    expect(h.redirect).toHaveBeenCalledWith("/login?reset=success");
  });
});

it("login: a senha de 8 caracteres de uma conta antiga chega ao provedor", async () => {
  h.signIn.mockResolvedValue({ data: { user: null, session: null }, error: { message: "Invalid login credentials", status: 400 } });
  await signInWithPassword({ email: "teodoro@empresa.test", password: "teodoro1" });
  expect(h.signIn).toHaveBeenCalledWith(expect.objectContaining({ password: "teodoro1" }));
});
