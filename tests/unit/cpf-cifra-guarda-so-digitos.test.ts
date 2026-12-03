/**
 * A CIFRA DO CPF GUARDA SÓ OS DÍGITOS — e a máscara é coisa da tela.
 *
 * Porte do upstream (#4865). No fork a cifra já recebia o número normalizado
 * (`normalizarDocumento` / `normalizeCpf`); estes casos travam isso nos dois
 * caminhos de cifra que gravam em `contacts.cpf_encrypted` pela API e pela
 * importação, e provam que o documento dos EUA com letra não perde a letra.
 *
 * CPF fictício (gerado pelo dígito verificador), nunca de pessoa real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const enviados: unknown[] = [];
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "fn_encrypt_oauth") enviados.push(args.plaintext);
      return { data: "\\x0102", error: null };
    },
  }),
}));

process.env.CPF_ENCRYPTION_KEY = "chave-de-teste-do-cpf";
import { camposCpfParaGravar, hashCpf } from "@/lib/contacts/cpf";
import { cifrarCpfDoContato } from "@/lib/contacts/cpf-do-contato";
import { formatarCpf } from "@/lib/contacts/formatar-cpf";

beforeEach(() => {
  enviados.length = 0;
});

describe("cifrarCpfDoContato (API e importação) cifra só os dígitos", () => {
  it("CPF com máscara chega à cifra sem pontos nem traço", async () => {
    await cifrarCpfDoContato("529.982.247-25");
    expect(enviados).toEqual(["52998224725"]);
  });

  it("com o tipo br_cpf, o mesmo", async () => {
    await cifrarCpfDoContato("529.982.247-25", "br_cpf");
    expect(enviados).toEqual(["52998224725"]);
  });

  it("passaporte dos EUA guarda a letra (não passa por só-dígitos)", async () => {
    await cifrarCpfDoContato("a1234 5678", "us_passport");
    expect(enviados).toHaveLength(1);
    expect(String(enviados[0])).toMatch(/^A/);
  });
});

describe("camposCpfParaGravar cifra só os dígitos", () => {
  it("CPF com máscara chega à cifra sem pontos nem traço, e o hash não muda", async () => {
    const comMascara = await camposCpfParaGravar({} as never, "529.982.247-25");
    const semMascara = await camposCpfParaGravar({} as never, " 52998224725 ");
    expect(enviados).toEqual(["52998224725", "52998224725"]);
    expect(comMascara.cpf_hash).toBe(semMascara.cpf_hash);
    expect(comMascara.cpf_hash).toBe(hashCpf("52998224725"));
  });
});

describe("formatarCpf", () => {
  it("põe a máscara em 11 dígitos", () => {
    expect(formatarCpf("52998224725")).toBe("529.982.247-25");
  });

  it("aceita o valor que já veio com máscara (fichas gravadas antes)", () => {
    expect(formatarCpf("529.982.247-25")).toBe("529.982.247-25");
  });

  it("não inventa CPF: o que não tem 11 dígitos volta como veio", () => {
    expect(formatarCpf("123456789")).toBe("123456789");
    expect(formatarCpf(" 1234 ")).toBe("1234");
  });
});
