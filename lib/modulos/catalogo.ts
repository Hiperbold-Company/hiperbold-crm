/**
 * O catálogo de módulos instaláveis (ADR-0002, D3).
 *
 * Não há uma segunda lista para divergir da real: `fn_modulo_instalar` só aceita um slug cuja
 * `fn_<slug>_provisionar()` EXISTE no banco (`to_regprocedure`), e é essa checagem que decide
 * de verdade. Este array é só a vitrine — nome e descrição para a tela do administrador da
 * instalação escolher o que instalar. Um módulo aqui sem provisionadora no banco falharia com
 * `extension_module_unknown` ao tentar instalar, nunca silenciosamente.
 */
export interface ModuloCatalogo {
  slug: string;
  nome: string;
  descricao: string;
}

export const CATALOGO_DE_MODULOS: readonly ModuloCatalogo[] = [
  {
    slug: "honorarios",
    nome: "Honorários (advocacia)",
    descricao:
      "Contrato de honorários (fixo, êxito ou misto) e o calendário de parcelas, ligado ao caixa " +
      "do núcleo. Para escritórios de advocacia que cobram por caso.",
  },
  {
    // #1907 item 4 — sem esta linha `service.ts:84` recusava o slug fora do
    // catálogo (`extension_module_unknown`) e não havia como instalar a
    // comanda em lugar nenhum: as telas e as rotas ficariam mortas para
    // sempre, mesmo com a provisionadora pronta.
    slug: "financeiro",
    // As cinco tabelas da comanda nascem SÓ onde o módulo é instalado (ADR-0002
    // D2/D3). O texto abaixo é o que quem administra lê em `/admin/modulos`.
    nome: "Comandas",
    descricao:
      "A comanda do atendimento: itens, forma de pagamento, comissões e fidelidade. O caixa " +
      "continua no sistema mesmo sem este módulo. Toda instalação anterior a esta versão " +
      "continua com Comandas ligada.",
  },
  {
    // Fase 9 (E1): as cinco tabelas das cadências nascem só onde o módulo é instalado
    // (`fn_cadencias_provisionar`, migration 1063). Instalado, cada empresa liga o seu.
    slug: "cadencias",
    nome: "Cadências de e-mail",
    descricao: "Sequência de e-mails e tarefas para um negócio, com descadastro.",
  },
  {
    // Fase 17: a fonte do catálogo por feed nasce só onde o módulo é instalado
    // (`fn_catalogo_por_feed_provisionar`, migration 1140). Instalado, a seção aparece em Produtos.
    slug: "catalogo_por_feed",
    nome: "Catálogo sincronizado por feed",
    descricao:
      "O catálogo de Produtos acompanha o feed (JSON ou CSV) que o sistema de estoque da revenda " +
      "publica: a cada 2 horas cria, atualiza e desativa produtos, sem apagar nenhum.",
  },
  {
    // `fn_catalogo_do_whatsapp_provisionar`, migration 1320. Instalado, a seção aparece em Produtos
    // das empresas que têm um número conectado por este canal.
    slug: "catalogo_do_whatsapp",
    nome: "Catálogo do WhatsApp",
    descricao:
      "A loja continua cadastrando os produtos no WhatsApp Business, e o catálogo de Produtos " +
      "acompanha: a cada hora cria, atualiza e desativa produtos, sem apagar nenhum.",
  },
];

export function moduloDoCatalogo(slug: string): ModuloCatalogo | undefined {
  return CATALOGO_DE_MODULOS.find((m) => m.slug === slug);
}
