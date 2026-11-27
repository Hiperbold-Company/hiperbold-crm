/**
 * O CASCO DO REDESIGN (protótipo v49) — regras puras, sem React.
 *
 * No protótipo o menu lateral nasce como TRILHO de ícones (76px, rótulo pequeno
 * embaixo de cada ícone) e o "»" do pé o abre para a lateral larga. A moldura
 * de sempre nasce aberta. As duas leem o MESMO cookie (`sidebar_collapsed`,
 * gravado por `toggleSidebar`: "1" recolhido, "0" aberto), e só o que vale
 * quando ele ainda não existe muda:
 *   - chave desligada: sem cookie = aberto (exatamente como sempre foi);
 *   - chave ligada: sem cookie = recolhido (o trilho do protótipo).
 * Quem já escolheu continua com a escolha nas duas molduras.
 */
export function menuRecolhido(redesign: boolean, cookie: string | undefined): boolean {
  if (!redesign) return cookie === "1";
  return cookie !== "0";
}
