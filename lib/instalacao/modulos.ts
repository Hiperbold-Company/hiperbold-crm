/**
 * Os MÓDULOS OPCIONAIS da instalação: desligados por padrão, ligados pelo dono
 * do servidor em `/admin/sistema`.
 *
 * ─── De onde vem ────────────────────────────────────────────────────────────
 *
 * Doc 37 (18/09): o banco de dados externo é "módulo opcional da instalação,
 * desligado por padrão — o mesmo caminho da telefonia". Ele abre uma porta de
 * saída de rede e de credencial que a maioria dos clientes não usa; desligado,
 * quem não liga não carrega o risco. E o doc 24: todo liga/desliga de
 * configuração geral tem lugar na tela de admin, sem `.env`. O #1372 entrou sem
 * a chave — a tela de cadastrar banco aparecia para toda empresa.
 *
 * ─── Por que `platform_config` (0341), e não uma coluna em `platform_settings` ─
 *
 * `platform_settings` é singleton, e CRIAR a linha dele tem efeito colateral:
 * `signup_mode` nasce `'aberto'` pelo default da coluna, e linha presente vence o
 * `SIGNUP_MODE` do `.env` (ver `lib/auth/politica-de-cadastro.ts`). Ligar um
 * módulo numa instalação que nunca abriu a tela de cadastro reabriria o cadastro
 * dela. Em `platform_config` cada chave é uma linha própria: ligar isto não toca
 * em mais nada, e a migração de dados (0384) pode escrevê-la sem risco.
 *
 * ─── A regra de leitura ─────────────────────────────────────────────────────
 *
 * Só o valor `ligado` liga. Linha ausente, outro valor, ou banco que não
 * respondeu = DESLIGADO — falha fechada, porque o que o módulo guarda atrás da
 * porta é credencial de outro sistema. Não há piso no `.env`: a decisão do dono
 * é que a chave mora na tela.
 *
 * O cliente entra por PARÂMETRO: o motor do agente é outro processo e chega aqui
 * com o próprio cliente de serviço; o Next passa `createAdminClient()`. A tabela
 * não tem policy (0341): só o service role a lê.
 *
 * ponytail: sem memo — é uma leitura por chave primária, no mesmo `Promise.all`
 * das consultas que o layout já faz. Memo de processo (como `comportamento.ts`)
 * só se isto aparecer medido num perfil.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { comCacheCurto, invalidarChave } from "@/lib/auth/cache-curto";
import { logger } from "@/lib/logger";

import { ttlDoMemoDaInstalacaoMs } from "./memo";

/**
 * `banco_externo`, `fluxos_atendimento`, `propostas`, `crm_b2b`, `cobranca`, `login_codex`, `setores`, `avisos`, `conferir_whatsapp`, `mcp_por_agente` e `cold_call` ligam/desligam por uma linha em `platform_config`
 * (ver o resto deste arquivo). `honorarios`, `financeiro`, `cadencias`, `catalogo_por_feed` e `catalogo_do_whatsapp` são MÓDULOS DE TABELA (ADR-0002): a fonte da
 * verdade é `modulos_instalados`, escrita só por `fn_modulo_instalar` (`lib/modulos/service.ts`),
 * nunca por esta tela. Os dois mecanismos convivem na mesma lista porque é isso que
 * `deModuloDesligado` (catálogo de tools MCP) precisa: "este módulo, seja qual for o mecanismo
 * por trás, está ligado nesta instalação?".
 */
export const MODULOS_OPCIONAIS = [
  "banco_externo",
  "fluxos_atendimento",
  // Hiperbold (D-178): marca por organização.
  "marca_por_organizacao",
  "propostas",
  "crm_b2b",
  "honorarios",
  // #1907 item 4 — a comanda nasce em `modulos_instalados` como os honorários:
  // sem a linha `financeiro` as telas de comanda e as rotas de
  // `app/api/v1/financeiro/comandas/*` não existem para ninguém, e a
  // provisionadora (`fn_financeiro_provisionar`) só roda onde o módulo está
  // instalado. `MODULOS_DE_TABELA` abaixo é o que faz `moduloLigado` enxergá-lo.
  "financeiro",
  // Fase 9 (E1): cadências de e-mail, módulo de TABELA como os dois acima. Nasce
  // desinstalado; instalado, cada empresa liga a sua (`settings.cadencias.enabled`).
  "cadencias",
  // Fase 17: catálogo por feed, módulo de TABELA (`fn_catalogo_por_feed_provisionar`, migration 1140).
  // Instalado, toda empresa operante usa a fonte em Produtos; desinstalado, a tabela nem existe.
  "catalogo_por_feed",
  // Catálogo do WhatsApp, módulo de TABELA (`fn_catalogo_do_whatsapp_provisionar`, migration 1320).
  "catalogo_do_whatsapp",
  "cobranca",
  "login_codex",
  "setores",
  "avisos",
  "conferir_whatsapp",
  "mcp_por_agente",
  "cold_call",
] as const;
export type ModuloOpcional = (typeof MODULOS_OPCIONAIS)[number];

/** Os módulos de tabela do ADR-0002 dentro de `MODULOS_OPCIONAIS` — resolvidos por
 * `modulos_instalados.estado = 'ativo'`, nunca por `platform_config`. */
const MODULOS_DE_TABELA = ["honorarios", "financeiro", "cadencias", "catalogo_por_feed", "catalogo_do_whatsapp"] as const satisfies readonly ModuloOpcional[];

/**
 * Só os módulos por FLAG — os que a tela `/admin/sistema` liga e desliga via
 * `updateModuloDaInstalacao`. Um módulo de tabela NUNCA entra aqui: ele se instala por
 * `fn_modulo_instalar` (`/admin/modulos`), e deixá-lo passar pelo Zod desse action tentaria
 * gravar em `platform_config` com uma chave que não existe — silenciosamente, porque
 * `CHAVE_DO_MODULO[modulo]` seria `undefined`.
 */
export const MODULOS_OPCIONAIS_POR_FLAG = [
  "banco_externo",
  "fluxos_atendimento",
  // Hiperbold (D-178): marca por organização.
  "marca_por_organizacao",
  "propostas",
  "crm_b2b",
  "cobranca",
  "login_codex",
  "setores",
  "avisos",
  "conferir_whatsapp",
  "mcp_por_agente",
  "cold_call",
] as const satisfies readonly ModuloOpcional[];

/** A linha de cada módulo por FLAG em `platform_config`. O formato é o da CHECK da 0341.
 * Não inclui os módulos de tabela — esses vêm de `modulos_instalados`. */
export const CHAVE_DO_MODULO: Record<(typeof MODULOS_OPCIONAIS_POR_FLAG)[number], string> = {
  banco_externo: "MODULO_BANCO_EXTERNO",
  // Doc 64 (a): os fluxos de atendimento do #1130 entram desligados. A IA passa
  // a conduzir um roteiro de perguntas no turno — quem não liga não carrega o
  // caminho novo (`lib/agent-engine/agent/roteiro-no-turno.ts`).
  fluxos_atendimento: "MODULO_FLUXOS_DE_ATENDIMENTO",
  // D-178: o CRM mostra sempre a marca da instalação (HiperCRM, na Hiperbold). Com
  // esta chave ligada, o admin de cada empresa volta a trocar nome, cor e logo
  // dela em Configurações → Marca. Desligada, a tela, a gravação e o efeito do que
  // já estava gravado somem juntos: o dado fica no banco, só não é aplicado.
  // Exceção: a logo clara da empresa segue enviável em Configurações › Organização,
  // como avatar do seletor de empresas; desligada, ela não entra na marca do produto.
  marca_por_organizacao: "MODULO_MARCA_POR_ORGANIZACAO",
  // Doc 79 (b): a proposta comercial do #1832 tem DUAS chaves — esta, de quem
  // administra o servidor (quem revende decide se oferece), e a de cada
  // empresa em Configurações › Propostas. Desligada aqui, nenhuma empresa vê
  // nem liga (`lib/organizacao/capacidades.ts` exige as duas).
  propostas: "MODULO_PROPOSTAS",
  // Doc 68 (b): empresas, pessoas que decidem e importação de planilha — a
  // metade B2B do #1621. A maior parte de quem usa vende para pessoas; quem
  // vende para empresas liga. Desligado, as telas e as rotas somem (404).
  crm_b2b: "MODULO_CRM_B2B",
  // Spec da cobrança do revendedor (§1.2, D-1): capacidade do NÚCLEO com chave
  // da instalação. As tabelas `cobranca_*` existem em todo banco, vazias; a
  // chave decide se valem. Desligada: rotas 404, limites "sem limite", cron pula.
  cobranca: "MODULO_COBRANCA",
  // #1639: o login do Codex por assinatura. Desligado por padrão é a condição
  // que o mantenedor pôs (02/10): só quem administra a instalação liga, e
  // ligar libera o painel de conexão em /admin/sistema.
  login_codex: "MODULO_LOGIN_CODEX",
  // Doc 213 (A): os setores de atendimento do #3485 entram desligados. Eles
  // organizam e filtram a Equipe e não mudam quem recebe a conversa; quem não
  // usa não vê a aba. Desligado, a aba, a coluna e as rotas somem (404).
  setores: "MODULO_SETORES",
  // #1418 (fatia 1): o aviso que o admin da empresa escreve e que chega como
  // push para a equipe. Muita instalação tem uma ou duas pessoas, e o recado
  // para a equipe não serve a elas. Desligado, a rota responde 404.
  avisos: "MODULO_AVISOS",
  // #3887: a prospecção pergunta ao WhatsApp, pela conexão por QR do cliente, se
  // cada telefone achado tem conta. É consulta em massa a partir do número do
  // cliente, a qualquer hora e sem o aquecimento de número novo, num ritmo que
  // ninguém mediu contra banimento. Quem aceita o risco liga; desligado, nada é
  // consultado e a prospecção segue como antes (`lib/prospecting/whatsapp.ts`).
  conferir_whatsapp: "MODULO_CONFERIR_WHATSAPP",
  // Doc 252 (A): os servidores MCP POR AGENTE do #3857, com OAuth em que cada
  // cliente autoriza a própria conta. Serve a quem vende produto conectado, não
  // à maioria. Desligado, a seção do agente e a lista da ficha somem, as duas
  // rotas públicas respondem 404 e o turno não monta servidor do agente.
  mcp_por_agente: "MODULO_MCP_POR_AGENTE",
  // #3933: a fila de ligações ativas (cold call). Discagem ativa é coisa de nicho
  // (régua do núcleo enxuto): quem não prospecta por telefone não carrega a tela
  // nem as rotas. Desligado, a porta some, a tela e as rotas respondem 404.
  cold_call: "MODULO_COLD_CALL",
};

const LIGADO = "ligado";
const DESLIGADO = "desligado";

/** Os módulos ligados nesta instalação, dos dois mecanismos. Nunca lança: erro de banco =
 * nenhum módulo daquele mecanismo — falha fechada, os dois lados. */
export async function modulosLigados(
  db: SupabaseClient,
  opcoes: OpcoesDeLeitura = {},
): Promise<ModuloOpcional[]> {
  const [porFlag, porTabela] = await Promise.all([
    modulosLigadosPorFlag(db, opcoes),
    modulosDeTabelaAtivos(db),
  ]);
  return [...porFlag, ...porTabela];
}

/**
 * Opções de leitura. O PADRÃO é ler o banco (fresco): ligar um módulo na tela tem de
 * valer na hora em todas as telas, rotas e no worker — o CI reprovou o memo como
 * padrão (rota de roteamento, menu e roteiro enxergando o estado antigo por até 30 s).
 * `fresco: false` usa o memo de 30 s, só para quem aceita esse atraso.
 */
export interface OpcoesDeLeitura {
  fresco?: boolean;
}

type ModuloPorFlag = (typeof MODULOS_OPCIONAIS_POR_FLAG)[number];

/**
 * ── O memo dos módulos por flag: 30 s, em processo, invalidado pela escrita ──
 *
 * `moduloLigado` é chamado em quase toda rota e tela de módulo opcional (milhares
 * de vezes por dia), e a resposta quase nunca muda. A lista de módulos por flag
 * passa por `comCacheCurto` (`lib/auth/cache-curto.ts`): uma entrada só, porque a
 * leitura já é uma consulta única a todas as chaves.
 *
 *  - `gravarModulo` invalida a entrada logo depois de gravar com sucesso: no mesmo
 *    processo a próxima leitura já vê o novo estado.
 *  - ⚠️ O `worker` e qualquer outra réplica são OUTROS processos e não veem essa
 *    invalidação: ligar/desligar um módulo vale para eles em até 30 s. Escrita
 *    direta por SQL tem o mesmo teto.
 *  - Erro de leitura NÃO entra no memo (erro é incidente, não estado): devolve
 *    `[]` — falha fechada, como sempre — e a próxima chamada tenta de novo.
 *  - O `db` precisa ser o cliente de SERVIÇO: `platform_config` não tem policy, e
 *    um cliente de usuário leria `[]` sem erro. A entrada é única e vale para
 *    todos os chamadores, então um cliente restrito aqui envenenaria o memo por
 *    30 s. Todos os chamadores do repositório passam o admin.
 *  - Só os módulos por FLAG são memoizados. Os de TABELA (`modulos_instalados`)
 *    continuam lidos a cada vez: a escrita deles (`fn_modulo_instalar`) não passa
 *    por aqui para invalidar.
 */
const CHAVE_DO_MEMO_DAS_FLAGS = "modulos:por-flag";

/** Esquece o memo dos módulos neste processo. Chamar logo depois de gravar um módulo. */
export function invalidarModulosDaInstalacao(): void {
  invalidarChave(CHAVE_DO_MEMO_DAS_FLAGS);
  memoDoModulo.clear();
}

async function lerModulosPorFlagDoBanco(db: SupabaseClient): Promise<ModuloPorFlag[] | "erro"> {
  try {
    const { data, error } = await db
      .from("platform_config")
      .select("chave, valor")
      .in("chave", Object.values(CHAVE_DO_MODULO));
    if (error) {
      logger.warn("módulos da instalação: leitura recusada — tratando todos como desligados", {
        codigo: error.code,
        detalhe: error.message,
      });
      return "erro";
    }
    const linhas = (data ?? []) as Array<{ chave: string; valor: string | null }>;
    return MODULOS_OPCIONAIS_POR_FLAG.filter((m) =>
      linhas.some((l) => l.chave === CHAVE_DO_MODULO[m] && l.valor === LIGADO),
    );
  } catch (erro) {
    logger.warn("módulos da instalação: leitura falhou — tratando todos como desligados", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return "erro";
  }
}

async function modulosLigadosPorFlag(
  db: SupabaseClient,
  opcoes: OpcoesDeLeitura = {},
): Promise<ModuloPorFlag[]> {
  const lido = (opcoes.fresco ?? true)
    ? await lerModulosPorFlagDoBanco(db)
    : await comCacheCurto<ModuloPorFlag[] | "erro">({
        chave: CHAVE_DO_MEMO_DAS_FLAGS,
        ttlMs: ttlDoMemoDaInstalacaoMs(),
        guardar: (v) => v !== "erro",
        carregar: () => lerModulosPorFlagDoBanco(db),
      });
  return lido === "erro" ? [] : lido;
}

async function modulosDeTabelaAtivos(
  db: SupabaseClient,
): Promise<Array<(typeof MODULOS_DE_TABELA)[number]>> {
  try {
    const { data, error } = await db
      .from("modulos_instalados")
      .select("modulo, estado")
      .in("modulo", MODULOS_DE_TABELA)
      .eq("estado", "ativo");
    if (error) {
      // A tabela nasce na migration 0340, que já é antiga; um 42P01 aqui só aconteceria num
      // banco anterior a ela, e falhar fechado (nenhum módulo de tabela ativo) é o correto.
      logger.warn("módulos de tabela: leitura recusada — tratando todos como desligados", {
        codigo: error.code,
        detalhe: error.message,
      });
      return [];
    }
    const linhas = (data ?? []) as Array<{ modulo: string }>;
    return MODULOS_DE_TABELA.filter((m) => linhas.some((l) => l.modulo === m));
  } catch (erro) {
    logger.warn("módulos de tabela: leitura falhou — tratando todos como desligados", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return [];
  }
}

/**
 * Um módulo só: consulta APENAS o mecanismo dele (flag ou tabela), em vez de montar a
 * lista dos dois. Módulo por flag passa pelo memo de 30 s; `{ fresco: true }` lê o banco.
 */
export async function moduloLigado(
  db: SupabaseClient,
  modulo: ModuloOpcional,
  opcoes: OpcoesDeLeitura = {},
): Promise<boolean> {
  if ((MODULOS_OPCIONAIS_POR_FLAG as readonly string[]).includes(modulo)) {
    return (await modulosLigadosPorFlag(db, opcoes)).includes(modulo as ModuloPorFlag);
  }
  return (await modulosDeTabelaAtivos(db)).includes(modulo as (typeof MODULOS_DE_TABELA)[number]);
}

/**
 * Quanto tempo o turno do agente confia na última leitura da chave. O motor lia
 * `platform_config` a cada mensagem recebida (revisão do PR 1 dos fluxos:
 * +1 ida ao banco por turno, em toda instalação, para a minoria que liga o
 * módulo). O custo do memo: desligar a chave vale para o turno em até 30 s.
 */
export const MEMO_DO_MODULO_MS = 30_000;

const memoDoModulo = new Map<ModuloOpcional, { ligado: boolean; ate: number }>();

/**
 * `moduloLigado` com memo de processo — para o caminho QUENTE (o turno do
 * agente). Telas e rotas seguem lendo o banco a cada vez.
 */
export async function moduloLigadoComMemo(
  db: SupabaseClient,
  modulo: ModuloOpcional,
  agora: number = Date.now(),
): Promise<boolean> {
  const memo = memoDoModulo.get(modulo);
  if (memo !== undefined && memo.ate > agora) return memo.ligado;
  // Fresco: este memo já tem o seu prazo; empilhar o do memo da flag dobraria a janela.
  const ligado = await moduloLigado(db, modulo, { fresco: true });
  memoDoModulo.set(modulo, { ligado, ate: agora + MEMO_DO_MODULO_MS });
  return ligado;
}

/**
 * A chave da COBRANÇA com o mesmo memo, para quem só tem o pool `pg`: o gate do
 * LLM (lib/agent-engine/edge/llm/run-model-call.ts), que roda em TODA chamada
 * com a chave da instalação. Lê pela função que o próprio `fn_limite_do_plano`
 * consulta. Erro = desligada: o teto do plano não roda e a chamada segue — o
 * mesmo lado de `lerTetoDoPlano` indisponível.
 */
export async function cobrancaLigadaComMemo(
  db: Pick<pg.Pool, "query">,
  agora: number = Date.now(),
): Promise<boolean> {
  const memo = memoDoModulo.get("cobranca");
  if (memo !== undefined && memo.ate > agora) return memo.ligado;
  let ligado = false;
  try {
    const { rows } = await db.query<{ ligada: boolean }>("select public.fn_cobranca_ligada() as ligada");
    ligado = rows[0]?.ligada === true;
  } catch (erro) {
    logger.warn("módulos da instalação: leitura da cobrança falhou — tratando como desligada", {
      codigo: (erro as { code?: unknown } | null)?.code,
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
  }
  memoDoModulo.set("cobranca", { ligado, ate: agora + MEMO_DO_MODULO_MS });
  return ligado;
}

/** Só para teste: esquece o memo. */
export function esquecerMemoDosModulos(): void {
  memoDoModulo.clear();
}

/**
 * Módulos que existem no código mas ainda NÃO podem ser ligados por quem opera
 * (a capacidade chega em partes e o que a torna usável ainda não entrou).
 * Vazia desde a PR 3a da cobrança do revendedor, que trouxe o provedor de
 * pagamento. O mecanismo fica: a próxima capacidade entregue em partes o usa.
 *
 * Hiperbold: cobrança própria. O módulo `cobranca` do upstream fica aqui de
 * propósito: a cobrança da instalação é a da Hiperbold (`lib/billing/**`,
 * `billing_contracts`, Asaas). Efeito: /admin/sistema não oferece o interruptor
 * (só o mostra, para desligar, se o banco já o tiver ligado) e
 * `updateModuloDaInstalacao` recusa ligá-lo (`modulo_ainda_nao_disponivel`).
 * O código do módulo continua no repositório; nada da cobrança Hiperbold
 * depende dele estar ligado.
 */
export const MODULOS_AINDA_NAO_LIGAVEIS: readonly ModuloOpcional[] = ["cobranca"];

/**
 * Módulos que são decisão SÓ de quem administra o servidor e não aparecem para a
 * empresa em Configurações › Recursos opcionais. "Cobrança dos seus clientes —
 * Desligado por quem administra o servidor" diria à empresa que ela pode pedir
 * para ser cobrada (spec da cobrança §9).
 */
export const MODULOS_SO_DA_INSTALACAO: readonly ModuloOpcional[] = ["cobranca"];

/**
 * Grava a escolha de quem administra a instalação. `semeado_do_env = false`
 * pela regra da 0341: foi uma pessoa, e nada sobrescreve.
 */
export async function gravarModulo(
  db: SupabaseClient,
  modulo: (typeof MODULOS_OPCIONAIS_POR_FLAG)[number],
  ligado: boolean,
  ator: string,
): Promise<boolean> {
  const { error } = await db.from("platform_config").upsert(
    {
      chave: CHAVE_DO_MODULO[modulo],
      valor: ligado ? LIGADO : DESLIGADO,
      eh_segredo: false,
      semeado_do_env: false,
      updated_by: ator,
    },
    { onConflict: "chave" },
  );
  if (error) {
    logger.error("módulos da instalação: não deu para gravar", {
      modulo,
      codigo: error.code,
      detalhe: error.message,
    });
    return false;
  }
  invalidarModulosDaInstalacao();
  return true;
}
