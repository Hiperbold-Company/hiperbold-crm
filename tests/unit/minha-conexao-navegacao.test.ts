/**
 * A porta "Minha conexão" é da PESSOA: aparece só para quem é DONA de algum número
 * (o layout de `/app` calcula `dona_de_conexao`), e a lista de menu que a empresa escolheu
 * não a esconde de quem precisa dela para religar o próprio número.
 */
import { describe, expect, it } from "vitest";

import { destinosDaInterface, permitidos } from "@/lib/navigation/interface";
import { searchable, sidebarGroups } from "@/lib/navigation/registry";
import { GRUPOS_DAS_CONFIGURACOES } from "@/lib/redesign/areas";

const PORTA = "/app/minha-conexao";
const tem = (lista: ReadonlyArray<{ href: string }>) => lista.some((d) => d.href === PORTA);

describe("porta Minha conexão", () => {
  it("atendente dona vê; sem o sinal, não vê", () => {
    expect(tem(permitidos(false, "agent", [], [], { donaDeConexao: true }))).toBe(true);
    expect(tem(permitidos(false, "agent", [], [], { donaDeConexao: false }))).toBe(false);
    expect(tem(permitidos(false, "agent", [], []))).toBe(false);
  });

  it("leitor não vê, mesmo com o sinal (piso agent)", () => {
    expect(tem(permitidos(false, "viewer", [], [], { donaDeConexao: true }))).toBe(false);
  });

  it("sobe ao menu lateral e ao ⌘K da dona", () => {
    const pessoa = { donaDeConexao: true };
    const menu = sidebarGroups(false, "agent", undefined, [], [], pessoa).flatMap((g) => g.items);
    expect(tem(menu)).toBe(true);
    expect(tem(searchable(false, "agent", undefined, [], [], pessoa))).toBe(true);
  });

  it("a lista de menu escolhida pela empresa não esconde a porta da dona", () => {
    const escolhida = { preset: "completa", destinos: ["/app/inbox"] };
    expect(tem(destinosDaInterface(escolhida, false, "agent", [], [], { donaDeConexao: true }))).toBe(true);
    expect(tem(destinosDaInterface(escolhida, false, "agent", [], []))).toBe(false);
  });

  it("no v2, mora em Configurações › Sua conta", () => {
    const suaConta = GRUPOS_DAS_CONFIGURACOES.find((g) => g.rotulo === "Sua conta");
    expect(suaConta?.abas).toContain(PORTA);
  });
});
