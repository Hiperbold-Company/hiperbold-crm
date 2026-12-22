/**
 * Quem ESCOLHE uma senha (cadastro com e sem aceite, convite, redefinição) precisa de 12 caracteres
 * e não pode usar senha previsível. O login fica com 8: quem já tem conta continua entrando.
 */
import { describe, expect, it } from "vitest";

import {
  loginSchema,
  MENSAGEM_DA_SENHA_COMUM,
  MENSAGEM_DA_SENHA_CURTA,
  resetPasswordSchema,
  signupComConviteSchema,
  signupSchemaDe,
} from "./schemas";
import { senhaContemContextoPessoal } from "./senha-contextual";

const DOZE = "V7k#pQ2$mZ9x";
const ONZE = DOZE.slice(0, 11);

const senhas = (senha: string) => ({ password: senha, password_confirm: senha });
const cadastro = (senha: string) => ({ org_name: "Empresa", email: "medida@example.com", ...senhas(senha) });

const CAMINHOS = [
  ["cadastro", (s: string) => signupSchemaDe(false).safeParse(cadastro(s))],
  ["cadastro com aceite (paga primeiro)", (s: string) => signupSchemaDe(true).safeParse({ ...cadastro(s), aceite_termos: true })],
  ["convite", (s: string) => signupComConviteSchema.safeParse({ full_name: "Ana", email: "medida@example.com", ...senhas(s) })],
  ["redefinição", (s: string) => resetPasswordSchema.safeParse(senhas(s))],
] as const;

describe.each(CAMINHOS)("senha nova: %s", (_nome, validar) => {
  const mensagens = (senha: string) =>
    (validar(senha).error?.issues ?? []).filter((i) => i.path[0] === "password").map((i) => i.message);

  it("11 caracteres recusa, 12 aceita", () => {
    expect(mensagens(ONZE)).toEqual([MENSAGEM_DA_SENHA_CURTA]);
    expect(validar(DOZE).success).toBe(true);
  });

  it.each(["123456789012", "senha1234567", "zzzzzzzzzzzz", "Abcdefghijkl1!", "Qwertyuiop#12"])(
    "%s é previsível",
    (senha) => {
      expect(mensagens(senha)).toContain(MENSAGEM_DA_SENHA_COMUM);
    },
  );
});

it("login: quem já tem conta com senha de 8 caracteres, comum ou com a marca, passa do formulário", () => {
  for (const password of ["12345678", "senha123", "Marca123"]) {
    expect(loginSchema.safeParse({ email: "marca@example.com", password }).success).toBe(true);
  }
  expect(loginSchema.safeParse({ email: "a@example.com", password: "1234567" }).success).toBe(false);
});

describe("senhaContemContextoPessoal", () => {
  it("marca, em qualquer caixa e com ou sem espaço", () => {
    for (const senha of ["ClinicaVida#2026", "clinica vida 2026!", "x9!CLINICAVIDA#"]) {
      expect(senhaContemContextoPessoal(senha, { marca: "Clinica Vida" })).toBe(true);
    }
  });

  it("parte do e-mail antes do @, só a partir de 4 caracteres", () => {
    expect(senhaContemContextoPessoal("Joao#2026Seguro", { email: "joao@empresa.test" })).toBe(true);
    expect(senhaContemContextoPessoal("Ana!Seguro#9876", { email: "ana@empresa.test" })).toBe(false);
  });

  it("sem marca nem e-mail, ou senha que não os contém, passa", () => {
    expect(senhaContemContextoPessoal(DOZE, { marca: "Clinica Vida", email: "rafael@empresa.test" })).toBe(false);
    expect(senhaContemContextoPessoal(DOZE, { marca: null, email: null })).toBe(false);
  });
});
