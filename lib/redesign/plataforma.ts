import { useRedesign } from "@/lib/redesign/contexto";

/**
 * AS PEÇAS DO PAINEL DA PLATAFORMA (`/admin/*`) QUE O REDESIGN PINTA.
 *
 * Mesmo desenho de `lib/redesign/conexoes.ts`: os componentes são os de sempre;
 * com a chave ligada cada peça ganha `data-rd-plataforma="<peça>"`, e o bloco
 * `/* redesign: plataforma *\/` de `app/globals.css` (todo ele sob
 * `[data-redesign="ligado"]`) a desenha como o protótipo v49. Desligada, o
 * valor é `undefined` e o React não escreve atributo nenhum: DOM idêntico.
 *
 * O painel fica FORA de `/app`, então o provedor do redesign não o envolve por
 * conta própria: `app/admin/(protected)/layout.tsx` (servidor) lê
 * `await redesignNaRequisicao()` e monta o `ProvedorDoRedesign`.
 *
 * Este arquivo NUNCA importa `lib/redesign/chave.ts` (server-only).
 */
export type PecaDaPlataforma =
  | "casca"
  | "menu"
  | "menu-topo"
  | "menu-marca"
  | "menu-lista"
  | "menu-item"
  | "menu-rodape"
  | "topo"
  | "conteudo"
  | "cabecalho"
  | "titulo"
  | "subtitulo"
  | "criar"
  // onda 5: o molde do v49 em toda tela de /admin
  | "filtros"
  | "tabela"
  | "nome"
  | "avatar"
  | "voltar"
  | "cabecalho-da-empresa"
  | "selo"
  | "grade-de-cartoes"
  | "formulario"
  // onda 7 E: o casco do v49 (menu por seções, selo, cartão do usuário, faixa info)
  | "menu-selo"
  | "menu-grupo"
  | "menu-busca"
  | "menu-usuario"
  | "faixa-info"
  // registro abaixo de um formulário da plataforma (ex.: e-mails enviados em /admin/email)
  | "registro"
  | "cobranca"
  | "cobranca-aviso"
  | "cobranca-resumo"
  | "cobranca-pago-ate"
  | "cobranca-secao"
  | "cobranca-pagamento"
  | "cobranca-campos";

export type MarcaDaPlataforma = (peca: PecaDaPlataforma) => PecaDaPlataforma | undefined;

/** A regra pura, usável em página de servidor: ligada devolve a peça, desligada `undefined`. */
export function marcaDaPlataforma(ligado: boolean): MarcaDaPlataforma {
  return (peca) => (ligado ? peca : undefined);
}

export function useMarcaDaPlataforma(): MarcaDaPlataforma {
  return marcaDaPlataforma(useRedesign());
}

/**
 * AS SEÇÕES DO MENU DA PLATAFORMA NO v49 (só com a chave ligada).
 *
 * A lista de telas continua a de `lib/admin/navegacao.ts` (fonte única, também
 * da busca ⌘K); aqui só se decide em que seção cada uma cai e com que rótulo.
 * Tela que não estiver aqui cai em "Sistema" com o rótulo que já tem, então
 * item novo nunca some do menu. Os textos são chaves do dicionário (`t()`).
 */
export interface SecaoDoMenuDaPlataforma {
  titulo: string;
  itens: readonly { href: string; rotulo: string }[];
}

export const SECOES_DO_MENU_DA_PLATAFORMA: readonly SecaoDoMenuDaPlataforma[] = [
  {
    titulo: "Visão geral",
    itens: [
      { href: "/admin/dashboard", rotulo: "Painel" },
      { href: "/admin/incidents", rotulo: "Incidentes" },
      { href: "/admin/relatos", rotulo: "Relatos" },
    ],
  },
  {
    titulo: "Clientes",
    itens: [
      { href: "/admin/tenants", rotulo: "Empresas" },
      { href: "/admin/users", rotulo: "Usuários" },
      { href: "/admin/cobranca", rotulo: "Cobrança" },
      { href: "/admin/usage", rotulo: "Uso" },
      { href: "/admin/cadastro", rotulo: "Cadastro" },
    ],
  },
  {
    titulo: "Produto",
    itens: [
      { href: "/admin/modulos", rotulo: "Módulos" },
      { href: "/admin/extensoes", rotulo: "Extensões" },
      { href: "/admin/marca", rotulo: "Marca da instalação" },
    ],
  },
  {
    titulo: "Canais",
    itens: [
      { href: "/admin/meta", rotulo: "Meta" },
      { href: "/admin/google", rotulo: "Google" },
      { href: "/admin/email", rotulo: "E-mail" },
      { href: "/admin/inbox", rotulo: "Caixa de entrada" },
      { href: "/admin/destinos-internos", rotulo: "Destinos internos" },
    ],
  },
  {
    titulo: "Segurança",
    itens: [
      { href: "/admin/platform-admins", rotulo: "Admins da plataforma" },
      { href: "/admin/audit", rotulo: "Auditoria" },
      { href: "/admin/lgpd", rotulo: "LGPD" },
      { href: "/admin/configuracao", rotulo: "Credenciais" },
    ],
  },
  {
    titulo: "Sistema",
    itens: [{ href: "/admin/sistema", rotulo: "Recursos opcionais" }],
  },
];

/** Distribui os destinos do admin nas seções; o que não tem lugar vai para a última. */
export function secoesDoMenuDaPlataforma<D extends { href: string; label: string }>(
  destinos: readonly D[],
): { titulo: string; itens: { destino: D; rotulo: string }[] }[] {
  const usados = new Set<string>();
  const secoes = SECOES_DO_MENU_DA_PLATAFORMA.map((secao) => ({
    titulo: secao.titulo,
    itens: secao.itens.flatMap((i) => {
      const destino = destinos.find((d) => d.href === i.href);
      if (!destino) return [];
      usados.add(destino.href);
      return [{ destino, rotulo: i.rotulo }];
    }),
  }));
  const sobras = destinos.filter((d) => !usados.has(d.href));
  secoes.at(-1)?.itens.push(...sobras.map((d) => ({ destino: d, rotulo: d.label })));
  return secoes.filter((s) => s.itens.length > 0);
}
