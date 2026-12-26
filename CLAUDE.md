# CLAUDE.md — DeskcommCRM

> Instruções pra futuras sessões Claude trabalhando neste repo. Leitura obrigatória antes de qualquer task de código.

**Este arquivo é a doutrina — a autoridade final sobre convenção e anti-pattern.** Complementos, na ordem em que ajudam:

- [`AGENTS.md`](AGENTS.md) — mesmo contrato em forma portável (para Codex/Cursor/Copilot e afins). É derivado deste arquivo, não o substitui. **Ao mudar doutrina aqui, verifique se `AGENTS.md` desatualizou.**
- [`docs/index.md`](docs/index.md) — índice dos 149 docs, com regra de precedência quando dois docs discordam. Use antes de sair varrendo `docs/`.
- [`docs/current-state.md`](docs/current-state.md) — o que está pronto, incompleto e quebrado. **Leia antes de estimar ou prometer qualquer coisa.**
- [`docs/harness-audit.md`](docs/harness-audit.md) — onde a verificação tem buraco. Importante: `pnpm gov:verify` **não** cobre `test:db` nem `test:e2e` — verde ali não é prova para mudança de schema ou de UI.
- [`docs/threat-model.md`](docs/threat-model.md) — superfície de ataque real do self-host.

**As partes desta doutrina lidas sob demanda ficam em [`docs/instrucoes/`](docs/instrucoes/)** e têm a
mesma autoridade deste arquivo. Cada seção abaixo traz a regra que vale sempre e diz quando a parte
correspondente é leitura obrigatória. Mexeu no assunto, leia a parte **antes** de escrever.

---

## Visão (1 parágrafo)

DeskcommCRM é um sistema operacional de vendas open source com agentes de IA nativos — multi-nicho (e-commerce, clínicas, imobiliárias, infoprodutos, serviços), com WhatsApp como canal primário (via WAHA). Agentes com RAG por tenant atendem, qualificam e movem o funil junto com humanos; CRM inteiro exposto via MCP. Monetização = self-host em VPS (parceria HostGator), não assinatura. Arquitetura multi-tenant com RLS desde o dia 1; LGPD nativa. Posicionamento completo: `VISION.md`.

---

## Stack canônica

- **Frontend:** Next.js 16 App Router (Turbopack) + React 19 + TypeScript 6 estrito + Tailwind 4 (config em CSS — ver abaixo) + shadcn/ui (style: `new-york`, neutral)
- **Ícones:** só Phosphor, sempre pelo barrel `@/lib/ui/icons` (nunca `@phosphor-icons/react` direto nem `lucide-react`, que saiu do projeto). Componente trazido por `shadcn add` chega com o import de ícone da CLI: troque pelo barrel antes de commitar e ponha `aria-hidden` no ícone decorativo (o Phosphor não põe sozinho)
- **Backend:** Next.js Route Handlers (mesmo repo); workers via `event_log` table + cron
- **DB:** Supabase (Postgres). RLS em toda tabela tenant-aware. Extensions: `uuid-ossp`, `pgcrypto`, `vector`
- **Auth:** Supabase Auth via `@supabase/ssr`. Cookie SameSite=Strict, HttpOnly, Secure
- **Realtime:** Supabase Realtime (postgres_changes + broadcast)
- **Storage:** Supabase Storage (bucket `whatsapp-media` privado, URLs assinadas)
- **WhatsApp:** WAHA Plus, engine NOWEB
- **Filas/eventos:** `event_log` table + workers (não usar Inngest/Trigger no MVP)
- **Rate limit:** Upstash Redis sliding window
- **AI:** Vercel AI Gateway (Anthropic primário; embeddings pela OpenAI ou, por escolha da organização, pelo Google — `lib/ai/embeddings/chave.ts`); strings tipo `"anthropic/claude-sonnet-4-6"`
- **Validação:** Zod em todo input externo (request body, webhook payload, env)
- **Observability:** Sentry com `beforeSend` sanitizado

---

## Convenções críticas (NÃO NEGOCIÁVEIS)

### Multi-tenancy
- `organization_id uuid not null references organizations(id) on delete cascade` em **toda** tabela tenant-aware
- RLS policy `tenant_isolation_<tabela>_all` aplicada via helper `fn_user_org_ids()`
- Service role bypassa RLS — handlers que usam admin client **DEVEM** filtrar `organization_id` manualmente, resolvido de fonte confiável (cookie/JWT/webhook secret/path token), **NUNCA do body**
- Toda query que cruza tabelas tenant-aware filtra `organization_id` explicitamente
- Teste de isolamento (cria 2 tenants, verifica não-vazamento) é obrigatório no CI antes de merge

### Idempotência & event sourcing leve
- Mensagens WhatsApp e eventos externos: `unique (organization_id, external_id)` + captura `code === '23505'` no INSERT
- POSTs de criação na API aceitam header `Idempotency-Key: <uuid>` (TTL 24h). O recibo mora no **Postgres** (`public.idempotency_keys`, único por organização + chave + endpoint), não no Upstash — ver `lib/api/idempotency.ts`. Quais rotas leem o header: `grep -rln 'Idempotency-Key' app/api/v1 --include='route.ts'`
- **Trigger Postgres NUNCA faz HTTP.** Trigger emite linha em `event_log`; worker (cron / Realtime listener) consome e dispara side effect

### API REST `/api/v1/`
- Versionamento por path. JSON snake_case. UUID v4. ISO-8601 UTC. Dinheiro em `_cents` + `currency` ISO-4217
- Wrapper sucesso: `{ data, meta?: { cursor, has_more, total } }`
- Wrapper erro: `{ error: { code, message, details? } }` — usar helpers `ok()` / `fail()` de `lib/api/wrappers.ts`
- Paginação: cursor opaco base64+HMAC por default
- **Auth dual (cookie ou `Bearer dsk_...`) se cumpre rota por rota**, pelo helper `lib/api/auth-dual.ts`
  **mais** uma entrada em `lib/auth/public-paths.ts`. Antes de converter uma rota ou mexer em token,
  leia [`docs/instrucoes/api-e-autenticacao.md`](docs/instrucoes/api-e-autenticacao.md)
- **API key NUNCA em query string** (vaza em logs Vercel/CF). Sempre header
- Plaintext de bearer token mostrado **uma vez** na criação; depois apenas hash SHA256 no DB
- Rate limit headers: `X-RateLimit-*` + `Retry-After` em 429
- `X-Request-Id` em toda response (correlaciona com audit log)

### Auth & RBAC
- Sempre `getUser()` (valida JWT no backend). NUNCA `getSession()` (confia no cookie local)
- 4 roles dentro do tenant: `viewer` (1) < `agent` (2) < `manager` (3) < `admin` (4)
- Super-admin de plataforma é uma role transversal — `is_platform_admin` (decisão final na Spec 01)
- MFA TOTP é **opcional e ligado por quem administra**; quem TEM fator prova na sessão, sempre
  (`mfaEmDivida()`). Antes de mexer em MFA, papel ou sessão, leia
  [`docs/instrucoes/api-e-autenticacao.md`](docs/instrucoes/api-e-autenticacao.md)
- Permissão por pipeline (`user_pipeline_access`) **NÃO** entra no MVP
- Suporte temporário: todo handler mutante de `app/api/v1` declara `requireSupportWrite(`
  de `lib/impersonate/support.ts` **antes do efeito**. É guarda de efeito, não de papel — não substitui
  `requireRole`/RBAC/MFA — e é cobrada pelo gate `tests/unit/suporte-cobertura-de-efeitos.test.ts`

### Audit log
- Toda mutação POST/PATCH/DELETE bem-sucedida → 1 entrada em `api_audit_log` (fire-and-forget, p99 ≤500ms)
- Audit é append-only para os papéis do PostgREST; rodada de cron que não fez nada não audita, a que
  fez audita. Antes de mexer em auditoria, cron, retenção, expurgo ou grant de tabela, leia
  [`docs/instrucoes/auditoria-e-lgpd.md`](docs/instrucoes/auditoria-e-lgpd.md)

### LGPD
- Anonimização preferida sobre delete, irreversível, com cascata e action audit obrigatória. Antes de
  mexer em dado pessoal, exportação ou redact, leia
  [`docs/instrucoes/auditoria-e-lgpd.md`](docs/instrucoes/auditoria-e-lgpd.md)

### WAHA
- Throttle e janela anti-banimento, HMAC com `crypto.timingSafeEqual` e a regra única de STOP
  (`lib/opt-out/deteccao.ts`) não se contornam; mensagem presa nunca é reenviada. Antes de mexer em
  canal, envio, ingestão, webhook, campanha, grupo ou opt-out, leia
  [`docs/instrucoes/canais-e-waha.md`](docs/instrucoes/canais-e-waha.md)

### Marca própria (white-label)
- Nome da marca nunca é escrito em código que alcança o usuário: resolve do banco, o resolvedor nunca
  lança, e o PDF de LGPD nunca leva marca. Antes de mexer em marca, logo, e-mail, ícone ou tema, leia
  [`docs/instrucoes/marca-propria.md`](docs/instrucoes/marca-propria.md)

### Doutrina DIRC (antes de adicionar campo)
- **D**uplicar — vive aqui mesmo?
- **I**ntegrar — vem de outra tabela via FK?
- **R**eferenciar — só ponteiro?
- **C**alcular — pode ser computado on-demand?

### Modelagem
- `position_in_stage` é `numeric`, nunca `int`; vocabulário é `text` + `check`, não enum, com exceção
  escrita para coluna de vocabulário aberto. Antes de criar ou mudar tabela, coluna ou constraint, leia
  [`docs/instrucoes/banco.md`](docs/instrucoes/banco.md)

---

## Antes de criar uma função — procure a que já existe (NÃO NEGOCIÁVEL)

Todo pedido de função nova começa por uma busca no CRM inteiro, **antes** de planejar ou codar:
telas (`app/app/**`, inclusive Configurações), rotas (`app/api/v1/**`), tabelas e colunas
(`supabase/baseline.sql`, pela última definição), `lib/**` e os docs (`docs/`). Procure pelo
conceito, não só pela palavra do pedido: "vincular conexão a atendente" já existia como
**responsáveis do canal** (`channel_routing_responsibles`, em Configurações › Atendimento), e uma
sessão escreveu uma coluna, uma rota, uma tela e uma migration em duplicidade antes de alguém
apontar.

- **Achou algo parecido:** reuse ou estenda. Diga ao dono do produto o que já existe, onde fica
  na tela e o que falta, antes de escrever código.
- **Não achou:** diga o que procurou (termos e lugares) no plano ou no briefing, para a ausência
  ser medida e não suposta.
- **Briefing de sub-agente** que cria tabela, coluna, rota ou tela nova leva o resultado dessa
  busca. Quem recebe o briefing também confere, e para se achar duplicidade.

## Anti-patterns proibidos

1. String que deveria ser FK (ex: `owner_email text` em vez de `owner_user_id uuid`)
2. Duplicação sem source of truth declarado
3. Evento sem consumer (emite e ninguém escuta)
4. FK ausente que vira inferência por nome
5. Campo sincronizado por cron quando devia ser realtime/trigger
6. `jsonb` lock-in (UI lê path direto sem schema central)
7. Cascade fantasma (deletar contact cascade em messages perde histórico)
8. Polimórfico sem padronização (`target_kind` cada lugar grava diferente)
9. **Trigger Postgres faz HTTP** (letal — espera rede dentro da transação)
10. Service role usado em request handler sem filtrar `organization_id` manualmente
11. `getSession()` no backend
12. API key em query string
13. Bearer plaintext armazenado no DB (deve ser hash SHA256)
14. `console.log` deixado em código merged (use logger estruturado ou Sentry breadcrumb)

---

## Paths importantes

Tailwind 4 é CSS-first (`app/globals.css`; não existe `tailwind.config.ts`). O mapa de pastas e arquivos
está em [`docs/instrucoes/arquitetura.md`](docs/instrucoes/arquitetura.md): leia ao procurar onde algo
mora.

---

## Deploy em produção (NÃO NEGOCIÁVEL)

VPS com proxy próprio: todo `up -d` leva os DOIS arquivos de compose
(`-f docker-compose.prod.yml -f docker-compose.traefik.yml`), senão o domínio inteiro responde 404. Nada
se constrói na VPS: quem publica é o CI. Antes de qualquer deploy ou de mexer em produção, leia
[`docs/instrucoes/deploy-e-packaging.md`](docs/instrucoes/deploy-e-packaging.md).

## Packaging e distribuição — DOUTRINA (NÃO NEGOCIÁVEL)

Nenhum serviço de `docker-compose.prod.yml` constrói na máquina do cliente; instalação aponta para número
de versão; bump nunca exige edição manual na VPS. Antes de tocar `Dockerfile*`, `docker-compose*`,
imagem ou `hostgator-setup-kit/`, leia
[`docs/instrucoes/deploy-e-packaging.md`](docs/instrucoes/deploy-e-packaging.md).

## Extensões — DOUTRINA (NÃO NEGOCIÁVEL)

A pergunta que decide o destino de uma mudança é **"se nenhuma organização ativar isto, a operação comum
continua inteira?"**. O núcleo continua útil com zero extensões. Antes de criar função nova de produto,
módulo ou extensão, leia [`docs/instrucoes/extensoes.md`](docs/instrucoes/extensoes.md).

## Como rodar local

Node 22, **pnpm** (não npm), `pnpm dev`. Schema: `supabase/baseline.sql`, **não** as migrations. Antes de
montar ambiente ou subir a stack local, leia
[`docs/instrucoes/ambiente-e-ferramentas.md`](docs/instrucoes/ambiente-e-ferramentas.md).

---

## Testes

```bash
pnpm typecheck   # tsc --noEmit -p tsconfig.typecheck.json (inclui tests/)
pnpm lint        # eslint next/core-web-vitals
pnpm test:unit   # Vitest (NÃO inclui tests/invariants/** — ver abaixo)
pnpm test:db     # Postgres efêmero + baseline install/update + 364 invariantes
pnpm test:e2e    # Playwright (requer dev server)
pnpm gov:verify  # typecheck + lint + lint:channels + lint:role-rank + test:unit
pnpm vitest run lib/foo/bar.test.ts         # um arquivo unit
```

- `pnpm test:unit` roda **sem caminho**: `vitest run tests/unit` é um recorte menor. Gate escolhido não é suíte.
- O **exit code** é a autoridade; não corte a saída com `tail`, redirecione para um log.
- Mexeu em schema, RLS, RBAC, atribuição, escopo, roteamento, follow-up, webhooks ou automações: `pnpm test:db` antes do PR.

Antes de rodar a suíte inteira, interpretar falha, mexer em CI/workflow ou abrir PR, leia
[`docs/instrucoes/testes-e-ci.md`](docs/instrucoes/testes-e-ci.md).

## QA Visual com Recursos Reais — DOUTRINA (produto self-host)

Feature nova ou fix visível só está pronta **provada pela tela como um usuário leigo**, em ambiente fresco
estilo VPS, com evidência versionada em `evidence/<entrega>/`; `curl` não prova UX. Antes de mexer em UI ou
fluxo de usuário, leia [`docs/instrucoes/qa-visual.md`](docs/instrucoes/qa-visual.md).

---

## Higiene de branches — DOUTRINA (NÃO NEGOCIÁVEL)

**`main` é produção e é a fonte da verdade. Toda branch começa e se mantém atualizada com a `main`.** Trabalho iniciado numa branch atrasada gera conflito e retrabalho — é a causa número um de "cagada" em ambiente multi-sessão. Regra:

1. **ANTES de começar QUALQUER trabalho numa branch, atualize-a com a `main`:** `git fetch origin && git merge origin/main` (traz produção pra dentro). Se a branch ainda não tem commits próprios, é fast-forward puro (`git merge --ff-only origin/main`). Não codar antes disso.
2. **NUNCA `reset --hard`/force pra "atualizar"** — apaga trabalho. Só dois caminhos: **fast-forward** (branch sem commits próprios) ou **merge da `main` pra dentro** (preserva os dois lados). `main` nunca é reescrita.
3. **NUNCA toque numa branch/worktree com working tree sujo que não é seu.** Antes de atualizar qualquer branch, cheque `git status` e `git worktree list` — se está suja e é de outra sessão, **deixe quieto** e avise. Merge só entra em árvore limpa.
4. **Quando uma feature entra na `main`, todas as outras branches ficam atrasadas na hora.** Quem for retomar qualquer uma delas aplica a regra 1 primeiro. Ao fim de uma feature, considere propagar a `main` para as branches vivas limpas (FF as sem trabalho próprio; merge nas divergentes limpas; pular as sujas/conflitantes e reportar).
5. **Conflito ao atualizar = pare e resolva com cabeça** (ou escale), nunca escolha um lado no automático numa branch que não é sua. Preservar trabalho > branch "verde rápido".

---

## Migrations & Banco — DOUTRINA (projeto open-source)

Toda mudança de schema sai junta e idempotente: migration versionada em `supabase/migrations/` com linha
`-- manifest:` **+** apêndice em `supabase/baseline.sql` (é só ele que o self-host aplica). Nunca `ALTER`
solto, nunca editar migration já aplicada; função nova em `public` revoga `EXECUTE` de `public` **e** de
`anon`; no baseline vale a **última** definição. Antes de mexer em schema, função SQL, RLS ou de ler o
baseline, leia [`docs/instrucoes/banco.md`](docs/instrucoes/banco.md) — o processo, itens 1 a 10.

---

## Skills relevantes a usar (Claude Code)

Guias embutidos em `.claude/skills/`; carregue o que casar com o pedido:

- `deskcomm-instalar` — instalar, atualizar ou consertar a instalação numa VPS
- `deskcomm-operacao` — usar o CRM no dia a dia, encontrar telas, fluxos e configurações pela interface
- `deskcomm-curso` — atualizar aulas, traduções e capturas do curso a partir das mudanças do produto
- `deskcomm-cliente-novo` — configurar o CRM para um cliente ou nicho (agentes, roteadores, follow-ups, conhecimento)
- `deskcomm-saas` — revender o CRM como SaaS: planos, cobrança pela Stripe ou pelo Asaas, régua, contrato
- `deskcomm-metricas` — desempenho, conversão, custo de IA, funil, relatório
- `deskcomm-prompt` — afinar o prompt de um agente que não performa
- `deskcomm-contribuir` — o espelho da triagem, antes do PR; fica quieto para o mantenedor
- `deskcomm-extensao` — criar extensão em vez de PR no núcleo: régua de destino, contrato do pacote e envio
- `deskcomm-doutrina` — as três regras que mais custam, antes de escrever código

Antes de criar, editar ou instalar um guia (há página pública a acompanhar), ou para a lista das outras
skills úteis, leia [`docs/instrucoes/guias-do-assistente.md`](docs/instrucoes/guias-do-assistente.md).

---

## Definition of Done

Antes de declarar uma task pronta:

1. `pnpm typecheck` passa zerado
2. `pnpm lint` zerado
3. Testes unit/e2e relevantes existem e passam
4. RLS testada se feature toca tabela tenant-aware
5. Audit log emitido se há mutação relevante
6. Rate limit aplicado se rota é pública
7. Zod valida todo input externo
8. Sem `console.log` esquecido
9. Env vars novas adicionadas em `.env.example` + `lib/env.ts`
10. Doc atualizada se mudou contrato (PRD/spec)
11. **Mudança de schema saiu como migration versionada (com `-- manifest:` no cabeçalho) + apêndice no baseline** (ver Doutrina de Migrations) — clones conseguem atualizar
12. **Se tocou UI/fluxo de usuário: provado pela tela como um leigo faria**, em ambiente fresco estilo VPS, com evidência visual (ver Doutrina de QA Visual com Recursos Reais) — curl não conta. Quando o caminho passa por um agente de IA, o caso de aceite mede o **par** (a tela pelo agente + a ferramenta chamada direto, com o mesmo texto cru) e só conta como prova quando os dois concordam — emenda em [`docs/doctrine/prova-em-par.md`](docs/doctrine/prova-em-par.md) (#489)
13. **Living System Checklist respondido** (lei em `docs/doctrine/sistema-vivo.md`): entrada, saída, log, tela, porta, anti-morte, laço de retorno e mapa vivo, cada um **nomeando o artefato concreto**
14. **Tela nova tem porta** — declarada em **`lib/navigation/catalogo.ts`** (não no `registry.ts`), ou na allowlist de `tests/unit/navegacao-completude.test.ts` **com justificativa escrita**
15. **Se tocou Dockerfile, compose ou setup kit: a mudança chega a quem já instalou**, sem edição manual, e `pnpm test:shell` foi rodado
16. **Se o PR muda comportamento, procure a afirmação de estado sobre esse comportamento** nos documentos de autoridade e corrija; onde puder virar comando, troque
17. **Se o PR muda comportamento visível a quem opera uma VPS, ele traz o seu fragmento em `.changes/`** com o efeito no operador (`nada_mudou` / `capacidade_nova` / `exige_acao`), nunca o número; o texto é nota pública. Confira com `pnpm release:conferir`
18. **Se o PR muda comportamento, ele declara o destino: núcleo, extensão, ambos ou infraestrutura**, com a razão medida

Os itens 13 a 18 estão resumidos: antes de responder a qualquer um deles, leia o texto completo em
[`docs/instrucoes/definition-of-done.md`](docs/instrucoes/definition-of-done.md).

Um staff engineer aprovaria? Se não, itera.
