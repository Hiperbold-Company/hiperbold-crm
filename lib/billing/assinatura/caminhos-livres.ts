/**
 * Os caminhos de /app que continuam abertos quando a assinatura não está em dia: a tela do plano
 * (e a de assinar, e o pedido que ela abre), as configurações básicas (conta do usuário, segurança,
 * avisos, dados da empresa) e o índice delas.
 *
 * Função pura, sem servidor: serve à guarda da organização sem plano (`sem-plano.ts`, no layout) e
 * ao modal da assinatura inativa (`components/app/AssinaturaInativaModal.tsx`, no navegador, que
 * decide pela rota atual a cada navegação). Uma lista só: o que a organização sem plano alcança é o
 * mesmo que a suspensa alcança, porque nas duas a saída é pagar.
 *
 * Prefixo por segmento inteiro: `/app/settings/plano-x` não herda a permissão de `/app/settings/plano`.
 */
const PREFIXOS_LIVRES = [
  "/app/settings/plano",
  "/app/settings/profile",
  "/app/settings/security",
  "/app/settings/notifications",
];
const CAMINHOS_EXATOS_LIVRES = ["/app/settings", "/app/settings/tenant"];

/** O caminho (sem query) pode ser aberto por uma organização sem plano ou com a assinatura inativa? */
export function caminhoLivreSemPlano(pathname: string): boolean {
  const caminho = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (CAMINHOS_EXATOS_LIVRES.includes(caminho)) return true;
  return PREFIXOS_LIVRES.some((prefixo) => caminho === prefixo || caminho.startsWith(`${prefixo}/`));
}
