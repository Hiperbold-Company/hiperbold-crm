# Repository Guidelines

> Contrato portável para **qualquer** agente de código (Codex, Cursor, OpenCode, Antigravity, Copilot).
> Este arquivo é o núcleo. A **doutrina completa e não-negociável vive em [`CLAUDE.md`](CLAUDE.md)** —
> leia-o antes de tocar em código. O mapa de toda a documentação está em [`docs/index.md`](docs/index.md).
> Precedência quando dois documentos discordam: `CLAUDE.md` > `docs/specs/` > `docs/prd/` >
> `HANDOFF-*.md` > `README.md`.
>
> As partes lidas sob demanda ficam em [`docs/instrucoes/`](docs/instrucoes/), com a mesma autoridade do
> `CLAUDE.md`. Cada seção abaixo diz quando a leitura da parte é obrigatória, **antes** de escrever.

## Project Overview

Sistema operacional de vendas open source com agentes de IA nativos, multi-nicho (e-commerce,
clínicas, imobiliárias, infoprodutos, serviços), WhatsApp como canal primário via WAHA, CRM
inteiro exposto por MCP. Multi-tenant com RLS desde o dia 1; LGPD nativa. Monetização =
**self-host em VPS**, não assinatura. Posicionamento: [`VISION.md`](VISION.md); estado real de
implementação: [`docs/current-state.md`](docs/current-state.md).

**Consequência que muda como você trabalha:** o produto é distribuído como código. Quem instala
numa VPS **é** o usuário. Uma mudança que funciona na máquina do dev e quebra no clone fresco é
**bug de produto**, não detalhe de ambiente. Nada que exija edição manual de arquivo na VPS entra.

Stack canônica (major; a versão exata é o `package.json`):

Next.js 16 (App Router, Turbopack) · React 19 · TypeScript 6 estrito · Tailwind 4 (config em CSS) ·
shadcn/ui (`new-york`) · Supabase (Postgres + Auth + Realtime + Storage) · Zod 4 · Vitest 4 ·
Playwright 1 · Sentry 11 · WAHA 2026.10.1 (engine NOWEB) · Upstash Redis · Vercel AI Gateway
(`@ai-sdk/anthropic|openai|google`).
Ícones: só Phosphor pelo barrel `@/lib/ui/icons`; componente de `shadcn add` tem o import de ícone trocado pelo barrel antes do commit.

> Declare aqui **só a major**: `tests/unit/agents-md-versoes.test.ts` confere com o `package.json`, e
> `tests/unit/documentacao-aponta-para-o-que-existe.test.ts` reprova path citado que não exista.

## Architecture & Data Flow

App Next.js (UI + Route Handlers, borda em `proxy.ts`) → Supabase Postgres com RLS → `event_log` + workers
drenados por cron; trigger Postgres **nunca** faz HTTP. Antes de criar rota, worker ou superfície
não-cookie, ou ao procurar onde algo mora (pastas e arquivos importantes), leia
[`docs/instrucoes/arquitetura.md`](docs/instrucoes/arquitetura.md).

## Development Commands

```bash
pnpm install          # deps (frozen-lockfile no CI)
pnpm dev              # dev server
pnpm build            # next build
pnpm lint             # eslint
pnpm typecheck        # tsc --noEmit -p tsconfig.typecheck.json (inclui tests/)
pnpm test:unit        # vitest — EXCLUI tests/invariants, tests/e2e e tests/journeys (lista viva em vitest.config.ts → exclude)
pnpm test:db          # invariantes de banco + gate do baseline (PRECISA de Docker)
pnpm test:e2e         # Playwright (PRECISA de app rodando + banco semeado)
pnpm gov:verify       # typecheck + lint + lint:channels + lint:role-rank + test:unit
pnpm test:shell       # scripts do kit self-host (bash)
pnpm vitest run lib/foo/bar.test.ts         # um arquivo unit
```

⚠️ **`pnpm gov:verify` não cobre tudo.** Ele omite `test:db`, `test:e2e` **e** `test:shell`.
Se a mudança toca schema/RLS/tabela tenant-aware, rode `pnpm test:db`. Se toca UI ou fluxo de
usuário, rode `pnpm test:e2e` com evidência visual. Se toca `Dockerfile*`, `docker-compose*` ou
`hostgator-setup-kit/`, rode `pnpm test:shell` — é o único gate que exercita o kit.

## Embedded Assistant Guides

O repositório embute guias em `.agents/skills/` (lidos por Codex, Cursor, OpenCode, Antigravity;
o Claude Code lê o espelho em `.claude/skills/`). Carregue o guia quando o pedido casar, mesmo que
a pessoa não saiba que ele existe — `tests/unit/skills-embutidas.test.ts` exige que este arquivo
cite cada um:

| Situação                                                                            | Guia                    |
| ----------------------------------------------------------------------------------- | ----------------------- |
| Instalar, atualizar ou consertar a instalação numa VPS; domínio, Supabase, WhatsApp | `deskcomm-instalar`     |
| Usar o CRM no dia a dia; encontrar telas, fluxos e configurações pela interface     | `deskcomm-operacao`     |
| Atualizar aulas, traduções e capturas do curso com as mudanças do produto           | `deskcomm-curso`        |
| Configurar o CRM para um cliente ou nicho: agentes, roteadores, follow-ups, base    | `deskcomm-cliente-novo` |
| Revender como SaaS: planos, cobrança pela Stripe ou Asaas, régua, contrato          | `deskcomm-saas`         |
| Desempenho, conversão, custo de IA, funil, relatório                                | `deskcomm-metricas`     |
| O agente responde errado, passa tudo para humano, não usa a agenda; afinar o prompt | `deskcomm-prompt`       |
| Contribuir: corrigir bug, abrir ou atualizar PR, migration, conflito com a `main`   | `deskcomm-contribuir`   |
| Criar extensão/plugin/módulo de nicho, ou transformar um PR de nicho em pacote      | `deskcomm-extensao`     |
| Escrever ou revisar código aqui                                                     | `deskcomm-doutrina`     |

O gate de arquitetura de qualquer peça que atende pessoas é a skill `sistema-vivo` (lei em
[`docs/doctrine/sistema-vivo.md`](docs/doctrine/sistema-vivo.md)).

Antes de criar, editar ou instalar um guia, leia
[`docs/instrucoes/guias-do-assistente.md`](docs/instrucoes/guias-do-assistente.md).

## Code Conventions & Common Patterns

**Receita de route handler** — nesta ordem, sem atalho:

1. Zod valida **todo** input externo (body, query, path).
2. Guard canônico: `requireRole()` de `lib/auth/require-role.ts`,
   `requirePlatformAdmin`, ou secret/HMAC. Nunca reimplemente a comparação de rank na mão.
   Handler **mutante** de `app/api/v1` declara ainda `requireSupportWrite(` (`lib/impersonate/support.ts`)
   antes do efeito: barra escrita em `support_readonly` e não substitui RBAC/MFA.
3. `organization_id` resolvido de **fonte confiável** (cookie/JWT/webhook secret/path token) —
   **nunca do body**.
4. Query: RLS pelo client de sessão, ou filtro manual de `organization_id` quando usa service role.
5. `audit()` (fire-and-forget) se houve mutação.
6. Responda com `ok()` / `fail()` de `lib/api/wrappers.ts` — nunca monte `Response` na mão.

```ts
const authz = await requireRole("manager", { requestId });
if (!authz.ok) return authz.response;
```

**Erros** — `fail(code, message, status)` com código de `lib/api/errors.ts`. Nunca `throw` cru na
borda. Cada response leva `X-Request-Id`, correlacionado com o audit log.

**Nomes e dados** — arquivos e símbolos em PT-BR são a norma (mantenha o idioma do arquivo que
editar). JSON da API em **snake_case**; dinheiro em `_cents` + `currency`; datas ISO-8601 UTC;
UUID v4. Testes ao lado do código (`lib/foo/bar.test.ts`) ou em `tests/`.

**Log** — `lib/logger.ts` (estruturado, JSON). `console.log` é proibido em código merged —
`no-console` é `warn` no ESLint e o DoD cobre o resto. Nunca logue segredo, token, CPF, telefone
ou e-mail; o `beforeSend` do Sentry higieniza, mas não é a única camada.

**Multi-tenancy** — `organization_id uuid not null references organizations(id) on delete cascade`
em toda tabela tenant-aware. `lib/supabase/admin.ts` **bypassa RLS**: toda query com service role
filtra `organization_id` manualmente. Sem gate automático para isso — a responsabilidade é sua.

**Migrations** — mudança de schema sai **sempre** como migration versionada com linha `-- manifest:` **mais**
apêndice idempotente em `supabase/baseline.sql`; nunca edite migration já aplicada. Antes de mexer em schema,
função SQL ou RLS, ou de ler o baseline, leia [`docs/instrucoes/banco.md`](docs/instrucoes/banco.md).

**Marca própria (white-label)** — **nunca** escreva "Deskcomm"/"DeskcommCRM" em código que alcança o usuário.
Antes de mexer em marca, e-mail, ícone ou tema, leia
[`docs/instrucoes/marca-propria.md`](docs/instrucoes/marca-propria.md).

**Canais** — antes de mexer em WhatsApp/WAHA, envio, ingestão, campanha ou opt-out, leia
[`docs/instrucoes/canais-e-waha.md`](docs/instrucoes/canais-e-waha.md). **Auditoria e LGPD** — antes de mexer
em audit, retenção ou dado pessoal, leia
[`docs/instrucoes/auditoria-e-lgpd.md`](docs/instrucoes/auditoria-e-lgpd.md).

- **`lib/auth/public-paths.ts`** — adicionar path aqui remove a checagem de auth de borda.
  Só com guard próprio dentro da rota.
- **`.env*`** — não abra, não copie valor, não logue. Só `.env.example` é template.

**Anti-patterns proibidos** — string que deveria ser FK; duplicação sem source of truth declarado;
feature nomeando um provider de canal (gate `pnpm lint:channels`); tela nova sem porta declarada em
`lib/navigation/catalogo.ts` (gate `tests/unit/navegacao-completude.test.ts`); `getSession()` no
server; segredo em query string; `throw` cru na borda da API.

## Runtime/Tooling Preferences

- **Node ≥ 22** (`engines`, `.nvmrc` = 22; os workflows fixam `node-version: 22`). Gerenciador:
  **pnpm 9.15.9** (`packageManager`). Não use npm/yarn.
- **TypeScript estrito** via `tsconfig.typecheck.json`; `strict`, `noUncheckedIndexedAccess`,
  `isolatedModules`, alias `@/*` → raiz. `pnpm typecheck` é a régua.
- **ESLint flat config** (`eslint.config.mjs`, ESLint 10): `next/core-web-vitals`,
  `react-hooks`, `typescript-eslint`. `next lint` foi removido no Next 16 — o script chama o CLI.
- **Prettier** com `prettier-plugin-tailwindcss`; classes Tailwind em ordem canônica.
- **Env vars** — nova variável entra em `.env.example` **e** em `lib/env.ts`. Nunca leia nem logue
  valor de `.env*`; só `.env.example` é template. Segredo/token só em header, nunca em query string.
- **Gerados — não edite** — `lib/database.types.ts`, `graphify-out/`, `pnpm-lock.yaml`, `.next/`.

Antes de montar ambiente ou mexer em Tailwind, Sentry ou ferramenta de build, leia
[`docs/instrucoes/ambiente-e-ferramentas.md`](docs/instrucoes/ambiente-e-ferramentas.md).

## Testing & QA

Teste ao lado do código ou em `tests/{unit,api,invariants,e2e}`, determinístico. Mudança visível é provada
pela tela, em ambiente fresco estilo VPS, com evidência; `curl` não prova UX. Antes de escrever spec e2e,
rodar a suíte inteira, mexer em CI ou abrir PR, leia
[`docs/instrucoes/testes-e-ci.md`](docs/instrucoes/testes-e-ci.md); antes de mexer em UI,
[`docs/instrucoes/qa-visual.md`](docs/instrucoes/qa-visual.md).

## Limitações conhecidas

Antes de mexer em rate limit, `Idempotency-Key`, convite ou handler com service role, ou de afirmar o que o
produto cobre, leia [`docs/instrucoes/limitacoes-conhecidas.md`](docs/instrucoes/limitacoes-conhecidas.md).

## Regras de segurança

- Sempre `getUser()` no backend. **Nunca `getSession()`** (confia no cookie sem revalidar).
- API key/token **nunca** em query string — só header. Plaintext do bearer é mostrado
  **uma vez**; no banco só hash SHA256.
- HMAC de webhook com `crypto.timingSafeEqual`. Fail-closed quando o secret falta.
- Nunca logue segredo, token, CPF, telefone ou e-mail. Sentry tem `beforeSend` que
  higieniza — não confie nele como única camada.
- Não commite screenshot/dump com dado real de cliente.
- Descadastro (STOP): quem bloqueia é só a regra de `lib/opt-out/deteccao.ts`, quando o próprio cliente
  manda o STOP (não há bloqueio à mão no produto — `lib/channels/pos-entrada.ts` é o único escritor); o Jev
  (`lib/ai/decisao/pedidos.ts`) só é perguntado onde ela disse não, e nunca bloqueia ninguém — no
  máximo abre um aviso na Central ("Avisar a equipe").

## Packaging — se você tocou `Dockerfile*`, `docker-compose*.yml` ou `hostgator-setup-kit/`

Nenhum serviço de produção constrói na máquina do cliente, e bump de versão não exige edição manual na VPS.
Rode `pnpm test:shell`. Antes de tocar nesses arquivos ou de qualquer deploy, leia
[`docs/instrucoes/deploy-e-packaging.md`](docs/instrucoes/deploy-e-packaging.md).

## Extensões — se sua mudança muda comportamento

Declare o destino (núcleo, extensão, ambos ou infraestrutura) respondendo: **se nenhuma organização ativar
isto, a operação comum continua inteira?** Antes de criar função de produto, módulo ou extensão, leia
[`docs/instrucoes/extensoes.md`](docs/instrucoes/extensoes.md).

## Critério de conclusão

**Antes de declarar pronto**, siga a **Definition of Done de [`CLAUDE.md`](CLAUDE.md)** — não
confie na memória, conte lá:

```bash
sed -n '/^## Definition of Done/,/^Um staff engineer/p' CLAUDE.md | grep -cE '^[0-9]+\. '
```

Em resumo: typecheck/lint zerados, testes relevantes verdes, RLS testada se tocou tabela
tenant-aware, `audit()` se houve mutação, Zod em todo input externo, migration + baseline +
`-- manifest:` da tripla se mudou schema, prova visual se mudou UI, `pnpm test:shell` se tocou packaging,
Living System Checklist respondido (lei em `docs/doctrine/sistema-vivo.md`) e mapa vivo em
`docs/architecture/` atualizado para peça nova.

Mudança visível a quem opera uma VPS traz fragmento em `.changes/` com o **efeito no operador**, nunca o
número. O texto completo dos itens do DoD e a regra de release estão em
[`docs/instrucoes/definition-of-done.md`](docs/instrucoes/definition-of-done.md): leia antes de declarar pronto.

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

## Regra final — não invente

Este repositório tem PRDs, specs, regras de negócio e doutrina escritos
(`docs/prd/`, `docs/specs/`, `docs/business-rules/`, `docs/doctrine/`).
**Nunca invente regra de negócio, número, SLA ou comportamento de produto.**
Se a regra não está escrita, diga que não está e pergunte — não preencha a lacuna com
suposição plausível. Ao documentar, marque o que é `CONFIRMADO` (provado por código) e o
que é `INFERIDO`.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
