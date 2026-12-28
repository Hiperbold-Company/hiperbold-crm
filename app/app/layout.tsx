import { InterfaceRefresh } from "@/hooks/auth/InterfaceRefresh";
import { redirect } from "next/navigation";
import { cookies, headers } from "next/headers";
import {
  exigirProvaDeMfa,
  isMfaEnrolled,
  loadAuthUser,
  requiresMfa,
  resolveActiveOrg,
} from "@/lib/auth/server";
import { DEFAULT_VISIBILITY_MODE, roleAtLeast, type VisibilityMode } from "@/lib/auth/types";
import { clientePelaAgendaLigado, clientePelaVendaLigado, registrarVendaLigado } from "@/lib/schemas/settings";
import { AuthProvider } from "@/hooks/auth/AuthProvider";
import { ProvedorDeCoresDasEtiquetas } from "@/components/tags/CoresDasEtiquetas";
import { AppShell } from "./_components/AppShell";
import { RelatarProblema } from "@/components/relatos/RelatarProblema";
import { EstiloDaMarcaDaOrganizacao } from "./_components/EstiloDaMarcaDaOrganizacao";
import { EstiloDoTemaDaExtensao } from "./_components/EstiloDoTemaDaExtensao";
import { MfaEnrollGate } from "@/components/auth/MfaEnrollGate";
import { cssDaMarca, ESCOPO_DA_ORGANIZACAO } from "@/lib/branding/css";
import { cssDaExtensaoDeTema, linhaBrutaDeTema, temaAplicavel } from "@/lib/extensions/tema";
import { marcaDaInstalacao } from "@/lib/branding/instalacao";
import { resolverMarcaDaOrganizacao } from "@/lib/branding/organizacao";
import { env } from "@/lib/env";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { menuRecolhido } from "@/lib/redesign/casco";
import { baseDaCentralDeAjuda } from "@/lib/ajuda/artigos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { capacidadesLigadas } from "@/lib/organizacao/capacidades";
import { telefoniaEmUso } from "@/lib/telefonia/em-uso";
import { ehOperante } from "@/lib/organizacao/operante";
import {
  ImpersonateBanner,
} from "@/components/app/ImpersonateBanner";
import { AvisoPrivacidadeBanner } from "@/components/app/AvisoPrivacidadeBanner";
import { ConexaoCaidaBanner } from "@/components/app/ConexaoCaidaBanner";
import { EmailNaoConfirmadoBanner } from "@/components/app/EmailNaoConfirmadoBanner";
import { ExclusaoProgramadaBanner } from "@/components/app/ExclusaoProgramadaBanner";
import { AvisoDeVersaoNova } from "@/components/app/AvisoDeVersaoNova";
import { identificadorDaVersao } from "@/lib/versao/identificador";
import { lerExclusaoProgramada } from "@/lib/retencao/exclusao-de-organizacao/exclusao-programada";
import { FaixaDaCobranca } from "@/components/cobranca/FaixaDaCobranca";
import { FaixasDeCima } from "@/components/shell/FaixasDeCima";
import { faixaDaCobranca, type FaixaDaCobranca as Faixa } from "@/lib/cobranca/faixa";
import { destinoDaEntrada } from "@/lib/inicio/destino-da-entrada";
import { logger } from "@/lib/logger";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { ProvedorDeConfirmacao } from "@/components/ui/confirmar";
import { listarConexoesCaidas, type ConexaoCaida } from "@/lib/channels/health";
import { temConexaoPropria } from "@/lib/channels/dona-da-conexao";
import { VoiceCallProvider } from "@/components/voice/VoiceCallContext";
import { ProvedorDaOcupacaoDoRodape } from "@/lib/ui/rodape-ocupado";
import { acessoFoiRevogado } from "@/lib/auth/vinculo-revogado";
import { destinoDaGuardaSemPlano } from "@/lib/billing/assinatura/sem-plano";
import { lerAssinaturaInativa, type MotivoDaAssinaturaInativa } from "@/lib/billing/assinatura/assinatura-inativa";
import { AssinaturaInativaModal } from "@/components/app/AssinaturaInativaModal";
import { PagamentoAtrasadoBanner } from "@/components/app/PagamentoAtrasadoBanner";

/**
 * O caminho desta requisição, do cabeçalho que o `proxy.ts` grava em toda rota. Vazio quando não há
 * requisição (renderização estática) ou o cabeçalho não veio: a guarda de plano não decide nada
 * sem ele.
 */
async function caminhoDaRequisicao(): Promise<string> {
  try {
    return (await headers()).get("x-pathname") ?? "";
  } catch {
    return "";
  }
}

/**
 * O navegador está abrindo o ENDEREÇO (documento), e não o roteador do Next buscando a tela por
 * dentro (login, Link, action)? Sem o cabeçalho (http sem TLS, cliente antigo), a resposta é não.
 */
async function abrindoPeloEndereco(): Promise<boolean> {
  try {
    return (await headers()).get("sec-fetch-dest") === "document";
  } catch {
    return false;
  }
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await loadAuthUser();
  if (!user) redirect("/login");

  let activeOrg = await resolveActiveOrg(user);

  // Sem organização ativa existem DOIS estados, e eles pedem telas opostas:
  //
  //  - nunca teve  → provisionamento que falhou no signup. `/get-started`
  //                  existe exatamente para isso e continua sendo o caminho.
  //  - teve e foi revogada → precisa SABER disso. Até 2026-09-10 essa pessoa
  //                  caía aqui mesmo, via a casca vazia e a oferta "Configure
  //                  sua organização" — uma revogação virando criação de
  //                  tenant. Medido numa instalação real.
  //
  // A consulta só roda neste ramo, que é o raro: quem tem organização não paga
  // nada por ela.
  if (!activeOrg && !user.support && (await acessoFoiRevogado(user.id))) {
    redirect("/acesso-revogado");
  }

  /**
   * A cor desta organização, serializada, ou `null` quando ela não tem uma.
   *
   * Resolvida no MESMO `settings` que o gate de onboarding logo abaixo já lê —
   * zero consulta nova. A ordem das camadas (organização acima, instalação no
   * meio, arquivo de instalação embaixo) mora em `lib/branding/organizacao.ts`,
   * e não aqui: a precedência é regra do produto, não detalhe deste layout.
   */
  let cssDaOrganizacao: string | null = null;
  // O tema de extensão, se a organização escolheu um. `null` = quem não
  // escolheu — e aí o `EstiloDoTemaDaExtensao` não renderiza nada.
  let cssDoTemaDaExtensao: string | null = null;

  // EPIC-02: gate /app/* on completed onboarding.
  // EPIC-11: gate /app/* on org not being suspended (S-11.08).
  let conexoesCaidas: ConexaoCaida[] = [];
  // Exclusão dos dados programada (migration 0959): a data que o aviso do topo mostra, ou nulo.
  let exclusaoEm: string | null = null;
  let nomeDoCrm = "";
  let faixa: Faixa = null;
  let orgFuso: string | null = null;
  let enrolled = false;
  let needsMfaGate = false;
  // Assinatura suspensa (modal de bloqueio) ou atrasada (faixa, sem bloquear) com a cobrança valendo.
  let assinaturaInativa: MotivoDaAssinaturaInativa | null = null;

  if (activeOrg) {
    const admin = createAdminClient();
    // O tema de extensão NUNCA derruba a casca. A leitura ARRANCA aqui, junto
    // com o lote abaixo, mas só é ESPERADA depois do portão de organização
    // (suspensa / onboarding / ilegível): o portão continua decidindo o destino
    // antes de qualquer resultado dela ser usado. Em fila, depois do lote, ela
    // somava mais uma ida ao banco a TODA tela de `/app`. `lerCssDoTemaDaExtensao`
    // nunca rejeita — uma falha (tabela ausente numa instalação antiga, RLS,
    // formato inesperado) desce para `null`, e quem a escolheu só perde a pintura
    // naquele render. No caminho raro do `redirect`, a leitura corre à toa.
    const temaDaExtensao = lerCssDoTemaDaExtensao(admin, activeOrg.orgId);
    // A assinatura inativa ARRANCA junto, pelo mesmo motivo do tema: esperada só depois dos portões,
    // sem somar uma ida ao banco em fila a toda tela. Nunca rejeita (fail-open, `assinatura-inativa.ts`).
    // A conta de suporte observa e não fica presa, como na guarda do sem-plano.
    const leituraDaAssinaturaInativa = user.support
      ? Promise.resolve(null)
      : lerAssinaturaInativa(admin, activeOrg.orgId);

    /**
     * A faixa lê com a identidade da sessão, como GET /api/v1/channel-sessions,
     * para respeitar a RLS em vez de atravessá-la com o cliente de serviço.
     *
     * A SELECT nativa de channel_sessions é por organização, com o acesso de
     * plataforma previsto na policy. Ela não divide canais por atendente.
     * O relato #3088 veio de uma instalação adaptada: esta passagem de cliente
     * respeita uma restrição adicional se ela estiver na RLS. Um filtro local
     * apenas na rota não é herdado por esta consulta direta do layout.
     *
     * Sem linhas visíveis, a lista fica vazia. Não acrescentamos uma regra de
     * papel ou vínculo; a consulta abaixo mantém o filtro da organização ativa.
     * createClient monta o cliente com os cookies, sem uma consulta extra aqui.
     */
    const daSessao = await createClient();

    /**
     * As cinco consultas que TODA página de `/app` paga, disparadas juntas.
     *
     * Elas eram sequenciais e independentes: cada uma esperava a anterior sem
     * precisar do resultado dela, e a soma aparecia como a tela que não reage ao
     * clique. Em paralelo, o custo passa a ser o da mais lenta.
     *
     * Duas consequências que valem estar escritas, porque não são acidente:
     *
     *  - `listarConexoesCaidas` e `requiresMfa` agora rodam ANTES dos `redirect`
     *    de onboarding e de suspensão. Quem vai ser redirecionado paga duas
     *    consultas a mais — um caminho raro, que termina numa navegação de
     *    qualquer forma. O caminho normal, que é todo render de todo usuário,
     *    deixa de pagar três esperas em fila.
     *  - A consulta das conexões continua morando no seam
     *    (`lib/channels/health`), não aqui: tela que monta o select de
     *    `channel_sessions` à mão foi o que deixou três seletores oferecendo
     *    canal arquivado (invariante `canais-selecionaveis`), e de quebra o
     *    filtro de estados fica LITERALMENTE o mesmo que decide o aviso da
     *    Central. Vigiado por
     *    `tests/unit/faixa-de-conexao-caida-vem-do-seam.test.tsx`, que EXECUTA
     *    este layout — a cerca anterior lia o texto-fonte e reprovava esta
     *    refatoração sem que nada tivesse quebrado.
     *  - QUEM enxerga o quê é decidido pelo cliente que o seam recebe
     *    (`daSessao`, acima): a mesma RLS que a rota do seletor de canais
     *    aplica. Vigiado por
     *    `tests/unit/faixa-respeita-os-canais-do-atendente.test.tsx`.
     */
    const [orgRes, conexoes, isEnrolled, mfaRequired, modulos, telefonia, exclusao, donaDeConexao] = await Promise.all([
      admin
        .from("organizations")
        .select("onboarded_at, status, settings, timezone")
        .eq("id", activeOrg.orgId)
        .maybeSingle(),
      listarConexoesCaidas(daSessao, activeOrg.orgId),
      isMfaEnrolled(),
      requiresMfa(
        activeOrg.role,
        user.is_platform_admin,
        user.id,
        activeOrg.orgId,
      ),
      // Da INSTALAÇÃO: decide se a porta de um módulo opcional entra no menu.
      modulosLigados(admin),
      // Da ORGANIZAÇÃO (#1290): a telefonia não tem chave de instalação que o app
      // leia — o que se mede é o tronco SIP que esta empresa salvou. Entra no
      // mesmo `Promise.all`, então custa a consulta mais lenta, não uma espera.
      telefoniaEmUso(admin, activeOrg.orgId),
      // Uma consulta por chave primária; nunca lança (degrada para "sem aviso").
      lerExclusaoProgramada(admin, activeOrg.orgId),
      // A porta "Minha conexão" (da PESSOA): só para quem não vê Conexões (abaixo de gerente) e é
      // dona de algum número (leitor não reconecta). Nunca lança; quem vê Conexões não paga a consulta.
      roleAtLeast(activeOrg.role, "manager") || !roleAtLeast(activeOrg.role, "agent")
        ? Promise.resolve(false)
        : temConexaoPropria(daSessao, { organizationId: activeOrg.orgId, userId: user.id }),
    ]);
    exclusaoEm = exclusao?.excluirEm ?? null;

    const orgRow = orgRes.data;
    // Erro de leitura LANÇA: `orgRow` nulo passava por "sem onboarding pendente
    // e não suspensa" e renderizava a casca de uma org que ninguém conseguiu ler.
    if (orgRes.error) {
      throw new Error(`organizacao_ilegivel: ${orgRes.error.message}`);
    }
    conexoesCaidas = conexoes;
    enrolled = isEnrolled;
    needsMfaGate = mfaRequired;

    // Suspensão ANTES de onboarding: a org suspensa que nunca terminou o
    // onboarding ia para `/onboarding` e escapava da tela da suspensão.
    if (!ehOperante(orgRow?.status)) redirect("/account-suspended");
    if (orgRow && !orgRow.onboarded_at && !user.support) redirect("/onboarding");
    // D-094: a organização do cadastro próprio que ainda não assinou só alcança a tela de
    // assinatura e as configurações básicas. Depois do onboarding (que ela precisa concluir para
    // chegar a /app) e sem a conta de suporte, que observa. O destino é um caminho livre da
    // própria guarda, então não há laço; só roda no modo `bloquear` e fora dos caminhos livres.
    if (!user.support) {
      const destino = await destinoDaGuardaSemPlano(admin, activeOrg.orgId, await caminhoDaRequisicao());
      if (destino) redirect(destino);
    }
    assinaturaInativa = await leituraDaAssinaturaInativa;
    // G4-02: expõe visibility_mode ao client (inbox decide visões visíveis).
    // Fonte confiável (admin client, org do cookie validado) — nunca do body.
    const mode = (orgRow?.settings as { visibility_mode?: VisibilityMode } | null)
      ?.visibility_mode;
    activeOrg = {
      ...activeOrg,
      visibility_mode: mode ?? DEFAULT_VISIBILITY_MODE,
      // Mesma linha de `settings` já lida acima — nenhuma consulta a mais.
      cliente_pela_agenda: clientePelaAgendaLigado(orgRow?.settings),
      // #3644 — a regra da venda também decide se o funil de clientes está em
      // uso: o menu e o selo do quadro não podem sumir de uma organização que
      // roteia por ela. Mesma linha de `settings`, nenhuma consulta a mais.
      cliente_pela_venda: clientePelaVendaLigado(orgRow?.settings),
      registrar_venda: registrarVendaLigado(orgRow?.settings),
      modulos_ligados: modulos,
      // Mesma linha de `settings` já lida acima — nenhuma consulta a mais.
      capacidades_ligadas: capacidadesLigadas(orgRow?.settings, modulos, telefonia),
      dona_de_conexao: donaDeConexao,
    };

    // A faixa do teste grátis (spec da cobrança §9): uma consulta a mais SÓ com
    // a cobrança ligada (quem não administra só vê o atraso). Falha aberta na INFORMAÇÃO: sem a
    // leitura, nenhuma faixa — o que ela diz não trava nada.
    if (modulos.includes("cobranca")) {
      const { data, error } = await admin
        .from("cobranca_assinaturas")
        .select("estado, trial_ate, vencida_desde, cancela_no_fim, proximo_vencimento, link_de_pagamento, provedor")
        .eq("organization_id", activeOrg.orgId)
        .maybeSingle();
      if (error) {
        logger.warn("app: assinatura ilegível — sem faixa da cobrança", {
          organization_id: activeOrg.orgId,
          codigo: error.code,
        });
      } else {
        orgFuso = orgRow?.timezone ?? null;
        faixa = faixaDaCobranca(data, new Date(), roleAtLeast(activeOrg.role, "admin"));
      }
    }

    // `marcaDaInstalacao()` é memoizada por TTL no PROCESSO (`lib/branding/
    // instalacao.ts`), e a derivação da cor é cacheada por régua+semente em
    // `resolve.ts` — a marca custa uma consulta a cada 30s e um lookup de Map
    // por render, não uma derivação de rampa por requisição.
    const marca = resolverMarcaDaOrganizacao(
      orgRow?.settings ?? null,
      await marcaDaInstalacao(),
      env,
      // D-178: desligado, a marca gravada pela organização não é aplicada. A lista
      // de módulos já foi lida acima, então isto não custa consulta.
      modulos.includes("marca_por_organizacao"),
    );
    nomeDoCrm = marca.name;

    // SÓ quando a cor veio mesmo da organização. Se ela não configurou nada, a
    // resolução devolve a cor da instalação — e reemiti-la aqui, escopada no
    // `<body>`, seria repetir no documento um bloco que já vale pela raiz. Além
    // de bytes, custaria a única pergunta que a presença do bloco responde.
    if (marca.origens.cor === "organizacao") {
      // Os `motivos` de uma cor recusada NÃO são registrados aqui de propósito:
      // este caminho roda para todo tenant a cada render, e um aviso por
      // organização no log da instalação é como um alarme deixa de ser lido. O
      // laço de retorno desta feature é a tela `/app/settings/marca`, que mostra
      // os motivos para quem pode consertá-los — o admin daquela organização.
      cssDaOrganizacao = cssDaMarca(marca.cor, ESCOPO_DA_ORGANIZACAO).css;
    }

    cssDoTemaDaExtensao = await temaDaExtensao;

    // Desce para o menu CAMPO A CAMPO, e só o campo que a organização definiu.
    // Sem a condição por campo, `marca.name` seria o nome da instalação (ou o
    // padrão do produto) e o menu passaria a ler um caminho novo para exibir
    // exatamente o que já exibia — trocando a fonte sem trocar o valor, que é
    // como se cria uma regressão invisível. E, com o logo no mesmo objeto, uma
    // condição só (a do nome) faria a organização que definiu apenas a cor
    // arrastar junto um `logoUrl` que ela não escolheu.
    //
    // `origens` é a resposta de `primeiroDefinido` (`lib/branding/resolve.ts`),
    // que ignora valor vazio e desce: quando ele diz "organizacao", o valor é
    // não-vazio e já veio trimado — por isso a barra lateral nunca recebe `""`
    // desta origem.
    //
    // `origens.logoUrl === "organizacao"` passou a ser ALCANÇÁVEL na onda do
    // upload: `camadaDaOrganizacao` declara o logo a partir de
    // `settings.branding.logo_path`. A condição foi escrita aqui uma onda ANTES
    // do produtor existir, de propósito — foi o que fez o upload por organização
    // ser só a camada, sem mais uma passada pela casca inteira.
    const marcaDoTenant = {
      logoDarkUrl: marca.logoDarkUrl ?? null,
      ...(marca.origens.nome === "organizacao" ? { nome: marca.name } : {}),
      ...(marca.origens.logoUrl === "organizacao" && marca.logoUrl !== null
        ? { logoUrl: marca.logoUrl }
        : {}),
    };
    if (Object.keys(marcaDoTenant).length > 0) {
      activeOrg = { ...activeOrg, marca: marcaDoTenant };
    }
  } else {
    const [isEnrolled, mfaRequired] = await Promise.all([
      isMfaEnrolled(),
      requiresMfa(undefined, user.is_platform_admin, user.id, undefined),
    ]);
    enrolled = isEnrolled;
    needsMfaGate = mfaRequired;
  }

  // Cadastrar e provar são perguntas diferentes: o `MfaEnrollGate` abaixo cuida
  // de quem a política obriga a cadastrar; isto, de quem JÁ tem fator e ainda
  // não o provou nesta sessão — com ou sem política.
  await exigirProvaDeMfa();

  // `/app` redireciona AQUI, depois de todas as guardas: a página fica dentro do Suspense de
  // `loading.tsx`, e o redirect dela só sai depois de o navegador receber a casca, o que carregava a
  // tela duas vezes. SÓ na abertura pelo endereço: na navegação interna (quem acaba de entrar), um
  // redirect do layout deixa a tela em branco, e quem redireciona é a página.
  if ((await caminhoDaRequisicao()) === "/app" && (await abrindoPeloEndereco())) redirect(await destinoDaEntrada(user, activeOrg));

  // Read sidebar collapsed state SSR to avoid flash. Com o redesign ligado,
  // sem cookie o menu nasce como o trilho do protótipo (`menuRecolhido`).
  const store = await cookies();
  const redesign = await redesignNaRequisicao();
  const collapsed = menuRecolhido(redesign, store.get("sidebar_collapsed")?.value);

  // Quem pode regularizar a assinatura: o papel `admin`, o único que a tela de assinar aceita.
  const podePagar = Boolean(activeOrg && roleAtLeast(activeOrg.role, "admin"));

  const impersonating = user.support ? {
    tenantId: user.support.organization_id, tenantName: user.support.name,
    expiresAt: user.support.expires_at, accessMode: user.support.access_mode,
  } : null;

  // O CONTRATO DE OCUPAÇÃO DO RODAPÉ (issue #1305) envolve a casca E as peças de
  // voz. O `VoiceCallProvider` desenha o painel de chamada DEPOIS dos children,
  // ou seja: o painel é IRMÃO do `AppShell`, não filho dele. Um provedor por
  // dentro do `VoiceCallProvider` deixaria o painel de fora — ele declararia o
  // que ocupa e ninguém descontaria, que é exatamente o defeito da #1305.
  const shell = (
    <ProvedorDaOcupacaoDoRodape>
      <VoiceCallProvider>
        <AppShell
          sidebarCollapsed={collapsed}
          podeAtender={Boolean(activeOrg && roleAtLeast(activeOrg.role, "agent"))}
          ajudaBase={baseDaCentralDeAjuda(env.HELP_CENTER_URL)}
          redesign={redesign}
        >
          {children}
        </AppShell>
        <RelatarProblema />
      </VoiceCallProvider>
    </ProvedorDaOcupacaoDoRodape>
  );

  return (
    // O idioma envolve a árvore inteira e recebe o código PRONTO — ele não
    // pergunta quem está logado. Ver `lib/i18n/IdiomaProvider`: foi o
    // acoplamento com a autenticação que derrubou 32 casos.
    <IdiomaProvider locale={user.idioma} gravado={user.idiomaGravado ?? user.idioma}>
    {/* Dentro do idioma: a confirmação traduz os próprios botões. */}
    <ProvedorDeConfirmacao>
    <AuthProvider user={user} activeOrg={activeOrg}>
      {/*
        A COR DA ETIQUETA, uma leitura por tela.

        O chip aparece em LISTA — uma fila de duzentas conversas desenha quatro
        centenas deles — e todos consultam o mesmo mapa, montado uma vez aqui.
        Um `useQuery` por chip seria o mesmo cache (o react-query deduplica a
        rede), mas cada atualização acordaria todas as assinaturas.

        Dentro do `AuthProvider` porque a leitura é da organização ativa, e FORA
        do `AppShell` porque o gate de MFA substitui a casca: o mapa precisa
        sobreviver ao portão, e não ser relido quando ele sai.
      */}
      <ProvedorDeCoresDasEtiquetas>
      <InterfaceRefresh userId={user.id} org={activeOrg} support={!!user.support} />
      {/*
        O MARCADOR da marca da organização — o elemento cuja existência define o
        escopo `body:has([data-marca-org])` (lib/branding/css.ts).

        `contents` não gera caixa: no box tree os filhos continuam sendo filhos
        diretos do `<body>`, então nada de layout, `position` ou `flex` muda. O
        que este elemento existe para fazer é EXISTIR — e sumir junto com esta
        subárvore quando o logout navega para `/login`.

        Envolve TUDO, e não a div do `AppShell`, porque aquela div é irmã dos dois
        banners e é SUBSTITUÍDA quando o `MfaEnrollGate` bloqueia (ele renderiza
        um `fixed inset-0` no lugar dos children). O admin de tenant recém-criado
        veria a tela de cadastro de MFA — a PRIMEIRA tela dele — com a cor da
        instalação, e depois o resto do produto com a dele.
      */}
      <div data-marca-org="" className="contents">
        <EstiloDaMarcaDaOrganizacao css={cssDaOrganizacao} />
        <EstiloDoTemaDaExtensao css={cssDoTemaDaExtensao} />
        {/* As faixas medidas: a casca e o Inbox descontam a altura delas. */}
        <FaixasDeCima>
          <ImpersonateBanner impersonating={impersonating} />
          <ConexaoCaidaBanner caidas={conexoesCaidas} />
          {faixa !== null && <FaixaDaCobranca faixa={faixa} fuso={orgFuso} orgId={activeOrg?.orgId} />}
          <EmailNaoConfirmadoBanner />
          <ExclusaoProgramadaBanner excluirEm={exclusaoEm} nomeDoCrm={nomeDoCrm} />
          <PagamentoAtrasadoBanner atrasada={assinaturaInativa === "atrasada"} podePagar={podePagar} />
          <AvisoPrivacidadeBanner />
          <AvisoDeVersaoNova versaoCarregada={identificadorDaVersao()} />
        </FaixasDeCima>
        {/* Assinatura suspensa: bloqueia toda rota de /app fora das que resolvem (a atrasada só tem a faixa). O
            cadastro obrigatório do segundo fator vem antes: sem ele nem a tela de plano abre. */}
        <AssinaturaInativaModal
          motivo={needsMfaGate && !enrolled ? null : assinaturaInativa}
          podePagar={podePagar}
        />
        {needsMfaGate ? (
          // Gate always mounted for MFA-required roles; it latches the blocking
          // decision client-side so the enroll Server Action's revalidation
          // can't tear down the recovery-codes screen mid-flow.
          <MfaEnrollGate enrolled={enrolled}>{shell}</MfaEnrollGate>
        ) : (
          shell
        )}
      </div>
      </ProvedorDeCoresDasEtiquetas>
    </AuthProvider>
    </ProvedorDeConfirmacao>
    </IdiomaProvider>
  );
}

/** O CSS do tema de extensão escolhido pela organização, ou `null`. Nunca rejeita. */
async function lerCssDoTemaDaExtensao(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
): Promise<string | null> {
  try {
    const temaTrace = await admin
      .from("organization_extensions")
      .select(
        "configuration," +
          "extension_installations!organization_extensions_installation_id_fkey(" +
          "extension_artifacts!extension_installations_artifact_id_fkey(manifest))",
      )
      .eq("organization_id", orgId)
      .eq("enabled", true)
      .limit(50);
    if (temaTrace.error) return null;
    const linhas = (temaTrace.data ?? [])
      .map(linhaBrutaDeTema)
      .filter((linha): linha is NonNullable<typeof linha> => linha !== null);
    const temaEscolhido = temaAplicavel(linhas);
    return temaEscolhido === null ? null : cssDaExtensaoDeTema(temaEscolhido).css;
  } catch {
    return null;
  }
}
