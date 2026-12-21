/**
 * Paths that bypass auth check in middleware.
 * Match precedence: array order. First match wins.
 */
export const PUBLIC_PATHS: RegExp[] = [
  // Link público persistido: org e destino são resolvidos exclusivamente no servidor.
  /^\/api\/v1\/rastreio\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/$/,
  // Página de vendas do HiperCRM (hipercrm-site, servida por rewrite em
  // next.config.ts). Sem sessão precisa carregar igual à raiz. Ancorado, com
  // barra final opcional e sem sub-path: /precos não tem rota filha.
  /^\/precos\/?$/,
  // Páginas de funcionalidade do site de vendas (D-228) e os prints delas: só um nível, slug em minúsculas.
  /^\/funcionalidades\/[a-z0-9-]+(\.png)?\/?$/,
  // A versão em inglês do site de vendas (public/site/en/), mesmas regras do português: ancorado, barra
  // final opcional, um nível só nas funcionalidades e só os dois documentos legais. Sem print: no inglês
  // as imagens vêm de /_hipercrm/. Endereço sem arquivo cai no 404 do app, nunca no login.
  /^\/en\/?$/,
  /^\/en\/pricing\/?$/,
  /^\/en\/features\/[a-z0-9-]+\/?$/,
  /^\/en\/legal\/(terms|privacy)\/?$/,
  // Sitemap do site de vendas, exportado para public/site (ver
  // hiperbold/site-de-vendas.md). O matcher do proxy (proxy.ts) só dispensa
  // caminho com extensão .svg/.png/.jpg/.jpeg/.gif/.webp/.ico/.css/.js; .xml
  // não está na lista, por isso precisa de entrada própria aqui (mesmo motivo
  // do /icon logo abaixo).
  /^\/sitemap-index\.xml$/,
  /^\/sitemap-0\.xml$/,
  // Arquivos do build do site de vendas (fontes, CSS, JS, imagens). As fontes .woff2 também não estão na
  // exceção de extensão do matcher: sem esta linha viravam 307 para /login e o site caía na fonte reserva.
  // Só um nível: o rewrite entrega apenas o que está em public/site/_hipercrm, que é público por natureza.
  /^\/_hipercrm\/[A-Za-z0-9@._-]+$/,
  /^\/login(\/.*)?$/,
  /^\/signup$/,
  /^\/auth\/confirm$/,
  // A VOLTA DA ENTRADA COM GOOGLE (issue #1388). Quem chega aqui é o NAVEGADOR
  // que o Google devolveu, via 302 do GoTrue — navegação vinda de outro site,
  // onde o cookie de sessão (`sameSite: "strict"`) não viaja por definição.
  // Sem esta linha o `proxy` responde 307 para `/login` antes de a rota
  // existir, e o fluxo NUNCA completa: mesma classe medida na v1.8.0, em
  // produção, com o callback da agenda (`GET /api/v1/agenda/google/callback`
  // → 401 `unauthenticated`).
  //
  // A identidade NÃO vem da sessão: vem do `code` que o GoTrue assinou, trocado
  // por sessão DENTRO da rota (`exchangeCodeForSession`), que só fecha se o
  // verificador de PKCE gravado na ida voltar — em cookie `Lax`, ver
  // `createClientDeEntradaComGoogle`. Âncora `$` de propósito: nenhum sub-path
  // futuro nasce público de carona.
  /^\/auth\/callback$/,
  // Link de "Confirme seu e-mail" (verificação do CRM, `lib/auth/verificacao-email.ts`). Quem clica
  // pode estar noutro navegador ou deslogado (o e-mail abre onde o cliente de e-mail abrir), e o cookie de
  // sessão `Strict` não viaja de um clique vindo de fora. A identidade NÃO vem da sessão: vem do segredo
  // de uso único do `?token=`, conferido por hash na própria rota (com teto por IP). Só estes dois
  // caminhos, ancorados: a rota que consome o token e a página que mostra o desfecho.
  /^\/auth\/verificar-email(\/resultado)?$/,
  // Retorno de OAuth social: documento público sem efeitos que reconecta a
  // navegação interna para manter os cookies de sessão sob SameSite=Strict.
  /^\/auth\/social-return$/,
  // Volta do pagamento no cartão (Asaas `callback.successUrl`): navegação vinda de outro site, onde o
  // cookie `Strict` não viaja. Documento inerte, sem efeitos e sem ler sessão; o destino sai de uma lista
  // fixa e a navegação seguinte parte dele, já com o cookie. Âncora `$`: nenhum sub-path nasce público.
  /^\/voltar-do-pagamento$/,
  // Link fixo de pagamento da empresa (migration 1266): quem abre não tem login (a secretária, o atendente).
  // A autoridade é o código (256 bits, só o hash no banco), resolvido na página; a organização nunca vem do
  // navegador. Ancorado no MESMO formato de `lib/billing/link-de-pagamento/codigo.ts` (43 caracteres
  // base64url), com o POST do "Pagar" em `/checkout` e a volta fixa da Stripe em `/pagar/concluido`.
  /^\/pagar\/[A-Za-z0-9_-]{43}(\/checkout)?$/,
  /^\/pagar\/concluido$/,
  // Volta da página de cadastro do provedor parceiro (conexão do número por um
  // clique): mesma natureza da linha acima — documento sem efeito que só repassa
  // à tela autenticada. O segmento é o estado assinado, no formato exato de
  // `FORMATO_DO_ESTADO` (lib/channels/estado-da-volta.ts): nenhum outro sub-path
  // nasce público de carona.
  /^\/auth\/partner-return\/[A-Za-z0-9_-]{20,600}\.[0-9a-f]{64}$/,
  // Volta do provedor de pagamento (checkout, portal): mesma natureza da linha
  // acima — vem de outro site, o cookie Strict não viaja, e a rota é só a ponte
  // para um destino FIXO (`app/cobranca/volta/route.ts`), sem efeito.
  /^\/cobranca\/volta$/,
  /^\/403$/,
  /^\/admin\/forbidden$/,
  /^\/404$/,
  /^\/500$/,
  /^\/503$/,
  /^\/api\/v1\/health$/,
  // Relato de erro do navegador (11/11/2026). Público porque o erro a relatar
  // pode ser a própria sessão que não validou (o 429 do GoTrue derrubou telas
  // de quem estava logado, e com `SENTRY_DSN=off` nada ficou registrado). A
  // rota só escreve no log do processo; a sessão, quando há, só anota usuário e
  // organização. Quem segura abuso mora DENTRO dela: Origin do próprio host,
  // corpo de 4 KB, limite por IP e teto global. Ancorado com `$`.
  /^\/api\/v1\/client-errors$/,
  // Saúde do worker e do scheduler para o monitor externo (Uptime Kuma). Só estado e idade do último
  // batimento, sem segredo nem dado de organização. Ancorado nos DOIS nomes: nenhum sub-path futuro
  // sob /health/ nasce público de carona.
  /^\/api\/v1\/health\/(worker|scheduler)$/,
  /^\/api\/v1\/webhooks\//,
  /^\/api\/v1\/cron\//,
  // Landing page de captura de clique do Google Ads (migration 0306). Quem
  // chega aqui é o NAVEGADOR de quem clicou no anúncio — nunca tem, e não
  // pode ter, cookie de sessão nossa. Sem esta linha o proxy devolve 401
  // antes de a rota existir, e todo clique pago vira um erro em vez de um
  // redirect pro WhatsApp. Âncorado num segmento só (`[^/]+$`): um sub-path
  // futuro sob `/google/` não nasce público de carona.
  /^\/api\/v1\/anuncios\/google\/[^/]+$/,
  // A irmã da Meta (UTMs da landing → `[ref:]`), mesma natureza e mesma âncora.
  // Faltava esta linha: a rota existia, o script do site apontava os botões
  // para ela, e todo visitante recebia 401 do proxy em vez do WhatsApp —
  // medido em produção em 02/10/2026.
  /^\/api\/v1\/anuncios\/meta\/[^/]+$/,
  // Heartbeat do agente do host (bearer INTERNAL_SECRET/INTERNAL_CRON_SECRET,
  // checado dentro da própria rota) — sem cookie de sessão, igual /cron/.
  /^\/api\/v1\/system\/agent$/,
  // Provisionamento de organização por sistema externo: Bearer do segredo da
  // instalação (`TENANT_PROVISIONING_SECRET`), checado dentro da rota, que
  // responde 404 enquanto o segredo não existe. Sem cookie, igual /cron/.
  /^\/api\/v1\/tenants\/provision$/,
  // Relógio Hobby (GitHub Actions / cron-job.org). Auth é Bearer na própria
  // rota — sem isto o proxy devolve 401 e o follow-up waiting_reply nunca anda.
  /^\/api\/v1\/system\/relogio\/tick$/,
  // VOLTAS DE CONSENTIMENTO OAuth. O provedor devolve o NAVEGADOR para cá, e
  // essa navegação vem de outro site — o cookie de sessão é `sameSite: "strict"`
  // e, por definição, não viaja nela. Sem estas duas linhas o `proxy` responde
  // 401 antes de a rota existir, e o fluxo NUNCA completa: medido na v1.8.0, em
  // produção, `GET /api/v1/agenda/google/callback` → 401 `unauthenticated`.
  //
  // A identidade não vem da sessão e sim do `state` assinado (HMAC de
  // `INTERNAL_SECRET`), com nonce de uso único; no caso do Google, somado a um
  // cookie de vínculo `SameSite=Lax` (`lib/agenda/google/vinculo.ts`) que prova
  // que o navegador que volta é o que saiu. Mesma natureza de
  // `/api/v1/system/relogio/tick`, logo acima: a auth mora DENTRO da rota.
  //
  // Ancorados com `$` de propósito — `/^\/api\/v1\/agenda\/google\// deixaria
  // qualquer sub-path futuro nascer público de carona.
  /^\/api\/v1\/agenda\/google\/callback$/,
  // OAuth POR CONTATO de servidor MCP externo (migration 9095). Quem chega é o
  // navegador do CLIENTE FINAL — nunca teve sessão nossa. A autoridade é o
  // `state` de `mcp_oauth_pedidos` (256 bits, uso único, 10 min, amarrado a
  // organização/servidor/contato/conversa), conferido DENTRO das rotas; nada
  // da URL escolhe tenant. `iniciar` aceita um segmento só, em forma de state;
  // `callback` um só, em forma de UUID (o servidor, conferido contra o state).
  /^\/api\/v1\/mcp-oauth\/callback\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  /^\/api\/v1\/mcp-oauth\/iniciar\/[A-Za-z0-9_-]{43}$/,
  // Volta do consentimento do Google Ads. Mesma natureza das duas linhas
  // acima: a identidade vem do `state` assinado
  // (`lib/plataformas-de-anuncio/google/estado.ts`), não da sessão — quem
  // volta do Google não tem, e não pode ter, o cookie.
  /^\/api\/v1\/plataformas-de-anuncio\/google\/callback$/,
  /^\/api\/v1\/integrations\/nuvemshop\/callback$/,
  // Volta do consentimento do Instagram e do Facebook (canal social oficial,
  // migration 0984). Mesma natureza das voltas acima: navegação de outro site,
  // sem o cookie `Strict`; a identidade vem do `state` assinado com domínio
  // próprio, do cookie de vínculo `Lax`, do nonce de uso único e da
  // reconferência do papel no banco (`lib/channels/meta-social/estado.ts`).
  // Só as duas plataformas, ancorado.
  /^\/api\/v1\/channels\/meta-social\/callback\/(instagram|messenger)$/,
  // Callback de exclusão de dados da Meta: quem chama é a Meta, sem sessão. A
  // autenticação é o `signed_request` (HMAC com o segredo do app), conferido
  // dentro da rota. Ancorado.
  /^\/api\/v1\/meta\/exclusao-de-dados$/,
  // Status da exclusão de dados pedida pela Meta (Instagram e Messenger); quem
  // chega não tem sessão; ancorado.
  /^\/exclusao-de-dados$/,
  /^\/api\/internal\//,
  /^\/api\/mcp(\/.*)?$/,
  // GET /api/v1/contacts aceita SESSÃO ou Bearer `dsk_...` (api_tokens) — a
  // MESMA dualidade de `/api/mcp` acima. Sem esta entrada, o proxy responde
  // 401 antes de o Bearer chegar à rota, porque `getUser()` aqui só enxerga
  // cookie. A auth de verdade (sessão OU token, org nunca vinda do cliente)
  // mora DENTRO da rota (`app/api/v1/contacts/route.ts`), igual aos casos de
  // `/api/v1/system/agent` e `/api/v1/cron/` acima — "público" aqui quer dizer
  // "o proxy não decide", não "sem autenticação". Ancorado com `$`: só o
  // `GET` da listagem, não `/api/v1/contacts/[id]` nem `/import`, que ainda
  // não têm suporte a Bearer.
  /^\/api\/v1\/contacts$/,
  // FOTO DO CONTATO SERVER-TO-SERVER (issue #3420). Mesma dualidade da
  // listagem logo acima: sessão de navegador OU Bearer `dsk_…` com escopo
  // `contacts:read`, resolvido por `lib/api/auth-dual.ts` DENTRO da rota
  // (`app/api/v1/contacts/[id]/avatar/route.ts`), com a organização saindo da
  // LINHA DO TOKEN e nunca do path. Existe porque quem pede a foto por aqui é
  // um servidor (um painel próprio seguindo o 307 para o bucket), não uma tela.
  // Sem esta linha o proxy devolve 401 ao Bearer antes do handler — a tela não
  // muda (ela entra por cookie pelo `/api/v1/contacts` de cima), só a porta do
  // token deixa de ser inalcançável.
  //
  // O segmento do id é FORMA DE UUID, nunca `[^/]+`: `/api/v1/contacts/` tem
  // irmãos LITERAIS no mesmo nível (`bulk`, `duplicates`, `export`, `import`,
  // `merge`), nenhum deles com suporte a Bearer, que um padrão largo tornaria
  // público por engano. Âncora `$`: nenhum sub-path futuro de `/avatar` nasce
  // público de carona.
  /^\/api\/v1\/contacts\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/avatar$/i,
  // ENVIO SERVER-TO-SERVER. Mesma dualidade de `/api/v1/contacts` acima, com
  // `mcp:write` em vez de `mcp:read`: sessão de navegador OU Bearer `dsk_…`,
  // resolvidos por `lib/api/auth-dual.ts` DENTRO de cada rota, com a org saindo
  // da linha do token e nunca do corpo. Existem porque quem envia por aqui não
  // tem navegador: o gateway do CRM em absorção e integrações de servidor.
  //
  // Ancoradas com `$` de propósito. `/^\/api\/v1\/messages/` sem âncora daria
  // carona a `/api/v1/messages/[id]`, que NÃO tem suporte a Bearer.
  /^\/api\/v1\/messages$/,
  // ATUALIZAR LEAD SERVER-TO-SERVER. Mesma dualidade de `/api/v1/messages`
  // acima: sessão de navegador OU Bearer `dsk_…`, resolvidos por
  // `lib/api/auth-dual.ts` DENTRO da rota (`app/api/v1/leads/[id]/route.ts`).
  // Existe para a integração de monitoramento processual (n8n consultando
  // Escavador/Jusbrasil/Codilo/Judit), que não tem navegador.
  //
  // O segmento é uma FORMA DE UUID, nunca `[^/]+` — `/api/v1/leads/` tem
  // irmãos literais no mesmo nível (`bulk`, `at-risk`, `import`, `proposals`,
  // `reactivations`) que `[^/]+$` alcançaria por engano, tornando-os "públicos"
  // (proxy não decide) quando nenhum deles tem suporte a Bearer.
  /^\/api\/v1\/leads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  // MARCAR/REMARCAR/CANCELAR COMPROMISSO SERVER-TO-SERVER. Mesma dualidade dos
  // dois de cima: sessão OU Bearer `dsk_…`, resolvidos por `lib/api/auth-dual.ts`
  // DENTRO da rota (`app/api/v1/agenda/agendamentos/route.ts`, função
  // `despachar`). `GET` (listar) segue só-sessão — este path cobre os quatro
  // verbos porque o proxy filtra por PATH, não por método; quem decide o
  // método é a própria rota, como sempre foi.
  /^\/api\/v1\/agenda\/agendamentos$/,
  /^\/api\/v1\/conversations\/open-with-contact$/,
  // CRIAÇÃO DE RASCUNHO SUGERIDO SERVER-TO-SERVER (issue #1611). Mesma
  // dualidade da linha acima: sessão OU Bearer `dsk_…` com escopo `mcp:write`,
  // resolvida por `lib/api/auth-dual.ts` DENTRO da rota
  // (`app/api/v1/conversations/[id]/drafts/route.ts`). O `GET`/leitura do
  // rascunho é da sessão do atendente (caixa de entrada) e NÃO entra aqui.
  /^\/api\/v1\/conversations\/[^/]+\/drafts$/,
  // Upload outbound: primeiro passo do envio de MÍDIA por token. Sem ele, o
  // cartão de fidelidade (a única das automações que não é texto) não teria
  // como sair depois do corte de gateway.
  /^\/api\/v1\/conversations\/[^/]+\/media$/,
  // CONFIGURAÇÃO DE IA, FOLLOW-UP E AGENDA SERVER-TO-SERVER (issue #1875).
  // Mesma dualidade das linhas acima: sessão OU Bearer `dsk_…`, resolvidos por
  // `lib/api/auth-dual.ts` DENTRO de cada rota (a org sai da linha do token e
  // nunca do body). Quem automatiza a instalação (configuração como código) não
  // tem navegador — e sem estas entradas o proxy devolve 401 antes do handler,
  // tornando a dualidade inalcançável por token.
  //
  // Ancorados com `$` de propósito: `/^\/api\/v1\/ai\/followup-flows/` daria
  // carona a `/[id]`, `/publish`, `/duplicate`, `/rollback`, etc., que seguem
  // só-sessão (publicar e reverter continuam exigindo a tela). O segmento da
  // versão é uma FORMA DE UUID, nunca `[^/]+` — `/api/v1/ai/agents/` tem irmãos
  // literais (assignable, [id], etc.) que um padrão largo tornaria públicos.
  /^\/api\/v1\/ai\/followup-flows$/,
  /^\/api\/v1\/ai\/followup-flows\/from-model$/,
  /^\/api\/v1\/ai\/agents$/,
  /^\/api\/v1\/ai\/agents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/versions$/i,
  /^\/api\/v1\/prospecting$/,
  /^\/api\/v1\/agenda\/tipos$/,
  // A configuração de serviços valida sessão/Bearer e papel na própria rota.
  // Só este endpoint: nenhum sub-path futuro herda a passagem pela borda.
  /^\/api\/v1\/agenda\/servicos$/,
  // VERSÃO, PUBLICAÇÃO E TESTE DO AGENTE SERVER-TO-SERVER (issue #2052).
  // Mesma dualidade das linhas acima: sessão OU Bearer `dsk_…`, resolvidos por
  // `lib/api/auth-dual.ts` DENTRO de cada rota (a org sai da linha do token e
  // nunca do path). O token precisa de `config:read`/`config:write` E de papel
  // admin (`tokenRole`), porque trocar o prompt em vigor, publicar versão e
  // pausar o agente é poder de administração — a sessão continua com o rank de
  // sempre. Escopo PRÓPRIO, não `mcp:*`: token já emitido não ganha este poder
  // na atualização sem ser criado de novo (decisão do mantenedor no PR #2194).
  //
  // Os dois segmentos são FORMA DE UUID, nunca `[^/]+`: `/api/v1/ai/agents/`
  // tem irmão literal (`assignable`) e um segmento solto daria carona a ele e a
  // qualquer outro sub-path que ainda é só-sessão. Âncora `$` em todos: nenhum
  // caminho futuro nasce público de carona.
  /^\/api\/v1\/ai\/agents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/ai\/agents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/publish$/i,
  /^\/api\/v1\/ai\/agents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/versions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/ai\/agents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/versions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/test$/i,
  // ROTEADORES DE IA SERVER-TO-SERVER. Sessão OU Bearer `dsk_…`, resolvidos
  // dentro dos handlers. Os segmentos dinâmicos aceitam somente forma de UUID
  // e todos os padrões são ancorados para nenhum irmão futuro entrar de carona.
  /^\/api\/v1\/ai\/routers$/,
  /^\/api\/v1\/ai\/routers\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/ai\/routers\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/members$/i,
  /^\/api\/v1\/ai\/routers\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/test$/i,
  // API FASE 1 (17/10/2026) — ADMINISTRAÇÃO DA ORGANIZAÇÃO POR TOKEN. Sessão OU
  // Bearer `dsk_…`, resolvidos por `lib/api/auth-dual-admin.ts` DENTRO de cada
  // rota (papel do token = piso da sessão; `mcp:read` para ler, `mcp:write` para
  // escrever; org sempre da linha do token). "Público" aqui quer dizer "o proxy
  // não decide", nunca "sem autenticação". Todas ANCORADAS com `$`, e todo
  // segmento de id é FORMA DE UUID, nunca `[^/]+`: as pastas têm irmãos
  // literais (`/team/assignable`, `/team/<id>/interface`, `/pipelines/default`,
  // `/leads/bulk`…) que não aceitam Bearer e não podem nascer públicos de carona.
  /^\/api\/v1\/team$/,
  /^\/api\/v1\/team\/invite$/,
  /^\/api\/v1\/team\/invites$/,
  /^\/api\/v1\/team\/invites\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(resend|revoke)$/i,
  /^\/api\/v1\/team\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/team\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(role|revoke|reactivate)$/i,
  /^\/api\/v1\/pipelines$/,
  /^\/api\/v1\/pipelines\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/pipelines\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(stages|config)$/i,
  /^\/api\/v1\/pipelines\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/stages\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/webhook-sources$/,
  /^\/api\/v1\/webhook-sources\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/webhook-sources\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(events|rotate-secret)$/i,
  /^\/api\/v1\/settings\/organizacao$/,
  // API FASE 2 (17/10/2026) — campos personalizados do funil e agentes de IA por token. Mesma moldura da
  // fase 1 (`autorizarAdministracao` dentro da rota; "público" = o proxy não decide). Ancoradas com `$`, id
  // em forma de UUID e chave de campo na forma do schema (`[a-z][a-z0-9_]*`, até 40).
  /^\/api\/v1\/pipelines\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/fields$/i,
  /^\/api\/v1\/pipelines\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/fields\/[a-z][a-z0-9_]{0,39}$/i,
  /^\/api\/v1\/ai\/agents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(versions|publish|pause)$/i,
  /^\/api\/v1\/leads$/,
  /^\/api\/v1\/leads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(move|win|lose)$/i,
  /^\/api\/v1\/contacts\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/contacts\/merge$/,
  // API FASE 3 (17/10/2026) — respostas prontas, follow-ups, roteadores, regras automáticas, roteamento
  // de atendimento, material de conhecimento e leitura de conexões/provedores por token. Mesma moldura
  // das fases 1 e 2: `autorizarAdministracao` dentro da rota; "público" = o proxy não decide.
  /^\/api\/v1\/message-templates$/,
  /^\/api\/v1\/message-templates\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/ai\/followup-flows\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/ai\/followup-flows\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(publish|disable|duplicate|rollback)$/i,
  /^\/api\/v1\/automation-rules$/,
  // Exportar e importar automação por token (13/11/2026): quem monta a automação fora do CRM a importa
  // sem navegador. `entradaDeFluxo` autentica e cobra `manager` dentro da rota; a org sai do token.
  /^\/api\/v1\/automacoes\/importar$/,
  /^\/api\/v1\/automacoes\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/exportar$/i,
  /^\/api\/v1\/settings\/routing$/,
  // Só LEITURA por token: conexões de canal e credenciais de IA (sem segredo nenhum). Escrita fica na sessão.
  /^\/api\/v1\/channel-sessions$/,
  // Lista em cartões da tela de Conexões (17/11/2026): leitura por token com `role:manager`, sem segredo.
  /^\/api\/v1\/channels\/conexoes$/,
  /^\/api\/v1\/ai\/credentials$/,
  /^\/api\/v1\/ai\/knowledge\/sources$/,
  /^\/api\/v1\/ai\/knowledge\/sources\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/automation-rules\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  // LEITURAS por token (02/12/2026): só o GET de cada rota aceita a chave (`autorizarAdministracao`
  // com `escrita: false`, org da linha do token); o POST de setores segue só de sessão
  // (`requireRole` dentro da rota, 401 para quem chega sem cookie). O POST de produtos virou
  // escrita por chave (ver o bloco "ESCRITA por chave" logo abaixo). Ancoradas: nenhum sub-path
  // (`/attendants/sectors/<id>`, `/products/import`, `/products/<id>/fotos`) entra de carona.
  /^\/api\/v1\/attendants\/sectors$/,
  /^\/api\/v1\/team\/assignable$/,
  /^\/api\/v1\/products$/,
  /^\/api\/v1\/contact-tags$/,
  /^\/api\/v1\/conversation-tags$/,
  // ESCRITA por chave (decisão do dono do produto em 02/12/2026): etiquetas de conversa e produtos.
  // `autorizarAdministracao` com `escrita: true` DENTRO de cada handler; o proxy não distingue método,
  // então cada método do mesmo arquivo autentica sozinho:
  //  - `/conversations/<id>`: só o PATCH aceita chave (`role:agent`+, `comDono`), e por chave só
  //    `tags` — `status` leva 403. O GET segue só-sessão (`requireRole`, 401 sem cookie).
  //  - `/products/<id>`: só o PATCH aceita chave (`role:manager`+). DELETE segue só-sessão.
  //  - `POST /products` usa a entrada `/products$` de cima.
  // Segmento em FORMA DE UUID e `$`: `/conversations/counts`, `/conversations/bulk`,
  // `/conversations/<id>/close` e `/products/<id>/fotos` NÃO entram de carona.
  /^\/api\/v1\/conversations\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/api\/v1\/products\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^\/_next\//,
  /^\/favicon\.ico$/,
  // O ícone da aba (`app/icon.tsx`), que o `<head>` de TODA página pede —
  // inclusive o do `/login`, antes de existir sessão. Precisa de entrada
  // própria porque o matcher do `proxy.ts:128` só dispensa caminho COM
  // extensão: `/favicon.ico` passa por ele, `/icon` não. Medido em produção
  // antes desta linha: `GET /icon` → 307 para `/login?next=%2Ficon`, enquanto
  // `/icon.png` (inexistente) devolvia 404 — a diferença é só a extensão.
  /^\/icon$/,
  // PNGs públicos do app instalado, só os tamanhos que o manifest e o iPhone
  // pedem, e somente com a marca da instalação.
  /^\/app-icon\/(180|192|512|maskable)$/,
  /^\/manifest\.webmanifest$/,
  /^\/team\/accept-invite\/.+$/,
  // OS MOLDES DE E-MAIL DO GoTrue. Quem busca é o GoTrue, um processo de
  // terceiro que não tem — nem pode ter — sessão nossa. O conteúdo é HTML com
  // placeholders Go (`{{ .TokenHash }}`) mais nome, cor e logo da instalação,
  // que já aparecem na tela de login sem sessão. Sem esta linha o `proxy`
  // devolve 307 para `/login` e o GoTrue manda a TELA DE LOGIN dentro do
  // e-mail — o modo de falha exato que esta rota existe para acabar.
  //
  // Âncorado nos dois nomes: `/^\/email-templates\//` deixaria qualquer
  // sub-path futuro nascer público de carona.
  /^\/email-templates\/(confirmation|recovery)$/,
  // Documentos legais. O checkbox obrigatório de `/onboarding/welcome` linka
  // termos e privacidade, e o aceite acontece antes de a pessoa ter qualquer
  // coisa no sistema: exigir sessão para LER o que se está aceitando inverte a
  // ordem. `data-deletion` é a "URL de instruções de exclusão de dados" que a
  // Meta exige do app do WhatsApp oficial e só aceita se abrir sem login.
  // Âncorado nos três nomes de propósito: `/^\/legal/` deixaria qualquer
  // sub-path futuro nascer público de carona.
  /^\/legal\/(terms|privacy|data-deletion)$/,
];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((re) => re.test(pathname));
}
