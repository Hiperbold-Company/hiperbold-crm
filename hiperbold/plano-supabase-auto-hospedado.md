> **PARADO por decisão do Filipe (02/12/2026, noite): por enquanto não se faz NADA da migração de banco. Ela só começa quando ele der o OK explícito.** Este arquivo é só o plano escrito, para quando ele chamar. Débito D-248.

## Motivo e direção dados pelo Filipe (02/12/2026)

- Os cerca de US$ 25 por mês do Supabase em nuvem pagam uma VPS. Numa VPS de 8 GB de RAM, 3 a 4 GB ficam dedicados ao Supabase e o resto serve a outras aplicações.
- Ganhos que ele quer: fim dos limites do plano em nuvem, outras coisas rodando na mesma máquina, e escala pronta para quando o banco crescer.
- Isso aponta para uma VPS própria para o Supabase (dividida com outras aplicações), não para o mesmo servidor do CRM. A escolha final de hospedagem continua sendo dele, quando retomar.

## Medições já feitas (02/12/2026, somente leitura no banco de produção, antes da ordem de parar)

- Postgres 17.6. Banco: 548 MB (o plano abaixo cita 113 MB de novembro: está desatualizado). Maiores tabelas: `crm_lead_activities` 285 MB, `webhook_events_log` 117 MB, `event_log` 28 MB.
- Arquivos (Storage): `whatsapp-media` 3.437 objetos, 2.189 MB; `brand-logos` 9 objetos, 1,5 MB.
- 11 organizações, 7.295 contatos, 10.602 mensagens, 21 usuários, 1 com verificação em duas etapas.
- Conexões no momento: 24 de 60. Papel próprio: `agent_worker`. Publicação do Realtime: 10 tabelas. Sem slot de replicação ativo no momento da leitura.
- Extensões: citext, pg_trgm, pgcrypto, unaccent, uuid-ossp, vector 0.8.2, pg_stat_statements, supabase_vault. Auth no schema 20261116120000; Storage na migration 81. Dois gatilhos em `auth.users`; 7 policies no Storage (o baseline da integração tem 18: conferir quando retomar).
- Horário de menor uso (mensagens por hora, 30 dias): das 2h às 5h; pico das 9h às 16h.
- NÃO medido: folga do servidor (a demanda à `vps-hiperbold` foi cancelada), tipo de chave JWT, fatura, país do datacenter.

# Plano de migração: Hiperbold CRM do Supabase em nuvem para Supabase auto-hospedado (D-248)

Somente leitura do repositório e das regras locais. Nada foi executado, nenhum arquivo alterado, produção não foi acessada. `$R` = `/Users/filipeoliveira/projects/hiperbold-crm/.claude/worktrees/integracao-funcoes`.

---

## PARTE 1. Resumo para o dono (uma página)

**O que muda.** Hoje o banco, o login, os arquivos e o "tempo real" do CRM ficam num serviço alugado (Supabase em nuvem, São Paulo). A proposta é rodar esse mesmo conjunto num servidor seu. O CRM continua igual para o cliente: mesmo endereço, mesmas telas, mesmos dados, mesmas senhas.

**O que você ganha.**
- Fim dos tetos do plano alugado, que já causaram problema: cota de log e de tráfego estourada em 06/11 e o login respondendo "muitas requisições" em 11/11, que deslogou cliente (D-229 e D-231 no `DEBITO.md`).
- Banco ao lado do aplicativo, na mesma máquina ou rede: respostas mais rápidas. O ganho é a medir no ensaio.
- Uma mensalidade a menos: cerca de US$ 25 por mês (valor do Pro registrado no D-229; conferir na fatura).
- Dado do cliente só em servidor seu.

**O que você arrisca.**
- Hoje a Supabase cuida de backup diário, atualização de segurança, painel e suporte. Depois, isso passa a ser nosso (do agente `vps-hiperbold` e deste chat). Um backup mal feito vira perda de dado. O plano trata isso com backup automático cifrado, fora do servidor, e teste de restauração todo mês.
- A economia é pequena (o banco tem cerca de 113 MB e uns 10 usuários, medido em novembro). O motivo principal precisa ser controle e fim dos tetos, não dinheiro. Se o motivo for outro, me diga, porque muda a recomendação.
- Se o banco ficar na mesma máquina do aplicativo, um problema nessa máquina derruba tudo junto (hoje já derruba o aplicativo; passaria a derrubar o banco também).

**Quanto tempo fora do ar.** Estimativa de 30 a 60 minutos, numa janela de 2 horas reservada no horário de menor uso. O número certo sai do ensaio cronometrado (fase 3). Mensagens de WhatsApp que chegarem nesse intervalo podem não aparecer no CRM (continuam no celular); o plano inclui recuperar depois o que for possível.

**Quanto custa por mês (ordem de grandeza).**
- Hoje: cerca de US$ 25 (Pro; fonte D-229).
- Opção A (mesmo servidor do CRM, o v3): zero a mais, se a máquina aguentar (a medir). Se precisar subir o plano dela: a cotar na Hostinger.
- Opção B (um servidor só para o banco): mais uma VPS parecida com o v3. A cotar; a referência é o que você paga hoje no v3.
- Backup fora do servidor: usa o Google Drive que já recebe os backups hoje.

**Decisões que são suas.**
1. Onde hospedar: A (mesmo servidor), B (servidor só do banco) ou ficar na nuvem. Recomendo A, se as medições da fase 0 passarem.
2. Dia e horário da janela, e quanto tempo fora do ar você tolera.
3. Aceitar ou não que todos tenham de entrar de novo (só será necessário se a chave de sessão da nuvem não puder ser copiada; a medir).
4. Autorizar um ensaio com cópia real dos dados no seu PC de homologação, isolado e apagado no fim. A regra atual daquele servidor proíbe cópia da produção no banco de prévia, então isso é uma exceção que só você abre.
5. Por quanto tempo manter a nuvem ligada depois da virada (recomendo 14 dias; custa a mensalidade nesse período).
6. De quantas horas de dado você aceita abrir mão num desastre (recomendo backup de hora em hora: no máximo 1 hora).

Nada acontece na produção sem o seu OK, fase por fase.

---

## PARTE 2. Plano técnico

### 2.1 Inventário do que o app usa do Supabase

| Item | Uso | Evidência |
|---|---|---|
| Clientes | browser (anon, URL lida em runtime), server (cookies), admin (service_role); transporte do servidor pode usar endereço interno (`SUPABASE_SERVER_URL`) | `$R/lib/supabase/browser.ts:129-155`, `$R/lib/supabase/server.ts:38-75`, `$R/lib/supabase/admin.ts:26-53`, `$R/lib/supabase/url-do-servidor.ts:90`, `$R/lib/env.ts:98-100,119` |
| Cookie de sessão | nome fixo `sb-deskcomm-auth`, HttpOnly, Strict; não depende do ref do projeto (sobrevive à troca de URL) | `$R/lib/supabase/server.ts:26-35`, `$R/lib/supabase/cookie-secure.ts:17` |
| Auth: senha | `signInWithPassword`, `signUp`, `resetPasswordForEmail`, `verifyOtp`, `resend`, `updateUser`, `exchangeCodeForSession` | `$R/app/actions/auth/*.ts`, `$R/app/auth/callback/route.ts` |
| Auth: Google OAuth (PKCE) | único provedor externo | `$R/app/actions/auth/signInWithGoogle.ts:109`, `$R/app/auth/callback/route.ts:173` |
| Auth: MFA TOTP | enroll, challenge, verify, unenroll, AAL; admin apaga fator | `$R/supabase/config.toml:79-84`; `auth.mfa.*` e `auth.admin.mfa.*` em `app/` e `lib/` |
| Auth: admin API | `getUserById` (51 chamadas), `createUser`, `updateUserById`, `deleteUser`, `listUsers`, `signOut` | grep `auth.admin.` em `$R/app`, `$R/lib` |
| Auth: captcha Turnstile | o `captchaToken` é repassado ao GoTrue, então o GoTrue precisa do segredo do Turnstile | `$R/app/actions/auth/signInWithPassword.ts:90`, `signUp.ts:313`, `requestPasswordReset.ts:71`; `$R/.env.example:32-38` |
| Auth: e-mails e moldes | confirmação e recuperação; na nuvem configurados pela Management API; SMTP SendKit, teto 30/h; autoconfirm ligado por script | `$R/hiperbold/scripts/prod-smtp.sh`, `prod-emails-de-acesso.sh`, `prod-auth-autoconfirm.sh`; `$R/supabase/config.toml:66-77`; moldes servidos pelo app em `/email-templates/<modelo>` (`$R/docs/deploy-selfhost/README.md:246-258`) |
| Auth: gatilhos em `auth.users` | recusa de troca de e-mail e abertura da verificação de cadastro; o baseline engole `insufficient_privilege` | `$R/supabase/baseline.sql:96446`, `:96522` |
| Realtime | `postgres_changes` e `broadcast` pelo hook comum; broadcast do servidor na fila; token por rota própria | `$R/hooks/realtime/useRealtimeChannel.ts:170-183`, `$R/lib/ai/handoff/orchestrator.ts:404-406`, `$R/lib/realtime/channels.ts:13`, `$R/app/api/v1/auth/realtime-token/route.ts` |
| Publicação `supabase_realtime` | 11 tabelas medidas em 09/11 (D-229); criada e completada pelo baseline | `$R/supabase/baseline.sql:4857-4877`, `:8733`, `:9011`, `:16203`, `:19375`, `:24258`, `:61280`, `:115003`; `$R/hiperbold/DEBITO.md:372` |
| Storage | 10 buckets no baseline: `ai-policy`, `lgpd-exports`, `skill-assets`, `whatsapp-media`, `brand-logos` (público), `propostas`, `internal-media`, `bug-reports`, `catalog-photos`, `org-sounds`; 18 policies em `storage.objects`; URLs assinadas em 18 pontos; sem transformação de imagem | `$R/supabase/baseline.sql:4791, 4821, 4835, 7391, 14800, 40597, 42853, 104547, 113446, 114959`; `$R/app/api/v1/messages/[id]/media/route.ts:213`; `$R/lib/branding/logo.ts:121` |
| Edge Functions | não existem | `$R/supabase/config.toml:86-88`; não há `supabase/functions/`; zero `functions.invoke` |
| `pg_cron`, `pg_net`, Vault, webhooks de banco | não existem (zero ocorrências no baseline). Cron é o contêiner `scheduler` chamando rotas do app | `$R/docker-compose.prod.yml:304-327`; doutrina "trigger nunca faz HTTP" em `$R/CLAUDE.md` |
| Extensões | `uuid-ossp`, `pgcrypto` (schema `extensions`), `vector`, `citext`, `pg_trgm`, `unaccent` | `$R/supabase/baseline.sql:5967, 67801-67802`; `$R/hiperbold/scripts/prod-schema.sh:20-21` |
| PostgREST | 252 RPCs distintas chamadas pelo código; schemas expostos `public, storage, graphql_public` | grep `.rpc("`; `$R/supabase/config.toml:10` |
| Conexão direta ao Postgres | app e worker com `pg`; o worker usa LISTEN/NOTIFY, que não funciona em pooler modo transação | `$R/lib/agent-engine/ouvinte-do-banco.ts:12-40`, `$R/workers/agent-worker/main.ts:314-321`, `$R/lib/env.ts:220` |
| Papel próprio no banco | `agent_worker` (bypassrls, default privileges), usado por app e worker em produção | `$R/hiperbold/scripts/role-agent-worker.sql`; `$R/hiperbold/DEBITO.md:396` (D-013) |
| Chaves | `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`; o app não usa o JWT secret diretamente | `$R/lib/env.ts:98-100` |
| Cifra de dados | chave do CPF e chave dos segredos (inclui cabeçalho das conexões MCP) em `private.app_secrets`, linhas `cpf_key` e `nuvemshop_oauth_key`; `AI_CRED_AES_KEY` só no ambiente do app (chaves de IA, servidor MCP externo, banco externo, tronco de voz, Resend da organização) | `$R/hostgator-setup-kit/_common.sh:3257-3297`, `$R/hiperbold/scripts/semear-chave-de-cifra.sh`, `$R/lib/ai/mcp-externo/conexoes.ts:324`, `$R/lib/mcp/servidor-externo/cifra.ts`, `$R/lib/env.ts:190-200` |
| Backup atual | serviço `backup` no EasyPanel: `pg_dump` de `public`+`auth` e de `private`, cifra `age`, Google Drive, 30 dias. Não cobre os arquivos do Storage | `$R/hiperbold/backup/rodar.sh:150-219`, `$R/hiperbold/README.md` (seção Produção) |
| Build x runtime | a imagem é genérica (placeholders no build); URL e chave do Supabase chegam em runtime. Trocar de Supabase não exige imagem nova | `$R/Dockerfile:25-28`, `$R/app/public-env-script.tsx:59-62` |

**O que o plano Pro deixa de dar, e o equivalente.**

| Na nuvem | Auto-hospedado |
|---|---|
| Backup diário gerenciado (retenção a conferir no painel) | dump de hora em hora local + diário cifrado no Drive + teste mensal de restauração (seção 2.6) |
| PITR | só existe se foi contratado à parte (a medir no painel, Database › Backups). Equivalente: arquivamento de WAL em armazenamento externo, como segunda etapa opcional |
| Painel e Management API | Studio só por túnel, nunca público. Os scripts `prod-smtp.sh`, `prod-auth-autoconfirm.sh`, `prod-emails-de-acesso.sh`, `prod-supabase.sh` e `marca-emails.sh` deixam de funcionar; a configuração passa a ser variável do GoTrue |
| Logs e relatórios | `docker logs` com rotação e `pg_stat_statements`; a pilha de logs do Supabase (Logflare, Vector) fica de fora |
| Atualizações e correções de segurança | manuais, pela ref fixada, testadas antes no ensaio |
| Suporte | nenhum; comunidade e nós |
| Limites de taxa do Auth e cotas de tráfego e log | passam a ser configuração nossa; a carga do Realtime (cerca de 91 mil releituras de WAL por dia, D-230) passa para a VPS |

### 2.2 Onde hospedar (decisão do dono)

Fatos: o v3 é uma VPS Hostinger de 8 GB e 2 vCPU, Ubuntu 24.04, exclusiva do CRM e do WAHA, com EasyPanel e Traefik atrás do Cloudflare (`/Users/filipeoliveira/.claude/regras/vps-hiperbold.md`). Os limites de memória de app, worker e WAHA somam 2.560 MB (`$R/docs/runbooks/deploy.md`). O kit do projeto original já prevê CRM e Supabase na mesma máquina (modo single-server): mínimo 4 GB, recomendado 8 GB (`$R/hostgator-setup-kit/install-single-server.sh:13-16, 101-104`).

**O kit não serve como caminho pronto.** O `install-single-server.sh` supõe `docker compose` com Caddy ou Traefik em modo host, recusa Cloudflare Tunnel, gera segredos novos e chama o `install.sh` do CRM. A produção é EasyPanel. Ele serve como fonte de peças já provadas: a ref fixada `SUPABASE_REF="self-hosted/v0.8.1"` (`$R/hostgator-setup-kit/_common.sh:434`), o override (`$R/hostgator-setup-kit/supabase-single-server.override.yml`: rótulos do Traefik para os seis prefixos, pool de conexões do Auth, moldes de e-mail, rede privada, pooler sem porta no host), a sincronização de SMTP e o backup dos anexos (`$R/hostgator-setup-kit/backup.sh`, bloco do Storage). A forma de subir no v3 (serviço Compose do EasyPanel ou compose avulso ligado à rede `easypanel`) fica a validar com a `vps-hiperbold`.

| | A. Mesmo servidor (v3) | B. VPS só para o banco | C. Ficar na nuvem |
|---|---|---|---|
| Custo mensal | zero a mais; subir o plano do v3 se faltar folga (a cotar) | mais uma VPS (a cotar; referência: preço do v3) | cerca de US$ 25 (D-229) |
| Rede | tudo em rede interna; nada do banco exposto; latência mínima | precisa de túnel privado (Tailscale ou WireGuard) ou Postgres exposto com TLS e lista de IPs; mais peças | como hoje |
| Risco | uma máquina para tudo; WAHA e banco disputam 2 vCPU e memória | isolamento; duas máquinas para cuidar e atualizar | tetos do plano; dependência do fornecedor |
| Operação | um lugar só | dobra a manutenção | a menor |
| Previsto pelo kit | sim | parcialmente (`SUPABASE_DOCKER_NETWORK` só cobre mesmo host) | sim |

**Medições que decidem** (fase 0; as do v3 são feitas pela `vps-hiperbold`, com o seu OK):
- Tamanho do banco: `select pg_size_pretty(pg_database_size(current_database()));` e as 15 maiores tabelas por `pg_total_relation_size` (via `$R/hiperbold/scripts/prod-leitura.sh`).
- Storage: `select bucket_id, count(*), pg_size_pretty(sum((metadata->>'size')::bigint)) from storage.objects group by 1 order by 3 desc;`
- Conexões: `select usename, count(*) from pg_stat_activity group by 1;` e `show max_connections;`
- Uso do Micro: painel do Supabase, Reports (CPU, memória, Disk IO dos últimos 30 dias) e a fatura.
- Folga do v3: `free -m`, `df -h`, `uptime`, `docker stats --no-stream`, `nproc`.
- Pegada real da pilha do Supabase: `docker stats` no ensaio da fase 1 (número nosso, não de documentação).

**Requisitos estimados** (a confirmar): banco de cerca de 113 MB (D-229, novembro) pede pouco disco; a pilha em si é o que pesa. Critério para a opção A: com tudo no ar, sobrar pelo menos 2 GB de memória livre e 40 GB de disco no v3, e a carga média ficar abaixo do número de núcleos.

**Recomendação: A**, condicionada a esse critério. Motivos: é a topologia que o projeto original mantém e testa, não expõe o banco, não cria custo, e a base é pequena. Se a medição não passar, subir o plano do v3 antes de partir para B. B só se você quiser isolamento mesmo pagando mais uma máquina. O PC de homologação não é opção para produção (WSL em PC doméstico, rede NAT, depende do logon do Windows), mas é o lugar do ensaio.

### 2.3 Arquitetura alvo

**Serviços.**
- Necessários: `db` (Postgres), gateway de API, `auth` (GoTrue), `rest` (PostgREST), `realtime`, `storage`.
- Fora: `functions` (não há Edge Functions), `imgproxy` (zero uso de transformação), `analytics` e `vector` (logs), `supavisor` (ver pooling).
- Sob demanda: `studio` e `meta`, só em 127.0.0.1 e acessados por túnel SSH ou Tailscale.
- Ressalva: o compose oficial amarra dependências entre serviços. Tirar peças afasta do upstream e complica a atualização. O ensaio mede as duas formas (completa e enxuta) e escolhe; na dúvida, fica a completa, como o kit.

**Versões fixadas.** Ref `self-hosted/v0.8.1`, com Postgres 17 (o kit anuncia Postgres 17, e o restore dele foi medido em `supabase/postgres` 17.6.1.136; `$R/hostgator-setup-kit/_common.sh`, comentário da função de restore). A versão da nuvem é a medir (`select version();`); a major tem de ser a mesma. O baseline tem piso pg15 e o CI roda pg15 e pg17 (`$R/tests/unit/baseline-no-piso-do-postgres.test.ts`, `$R/scripts/test-db.sh`), então pg17 está coberto. Nenhuma tag móvel.

**Rede.**
- Público, com TLS, pelo Traefik do EasyPanel atrás do Cloudflare: só os prefixos `/auth/v1`, `/rest/v1`, `/realtime/v1` (WebSocket), `/storage/v1`. Recomendo um subdomínio próprio (exemplo: `api-crm.hiperbold.com.br`) em vez de prefixos no domínio do app; a CSP do app já aceita qualquer `https:` e `wss:` (`$R/lib/security/cabecalhos.ts:35-38`).
- Precisa ser público porque o navegador fala direto com o Auth, o Realtime e as URLs assinadas, e porque os provedores de WhatsApp baixam mídia por URL assinada.
- Só interno: Postgres 5432, Studio, meta. O servidor do app usa `SUPABASE_SERVER_URL` apontando para o gateway interno.
- Cloudflare: conferir WebSocket ligado e o limite de upload (os buckets vão até 50 MB).

**Segredos.** Arquivo `.env` do Supabase no servidor (dono root, permissão 600): senha do Postgres, JWT secret, anon e service_role, segredos internos. Cópia no cofre de segredos do Filipe, fora do Git, como manda a regra da VPS. Rotação: senha do banco e do `agent_worker` a qualquer momento (reinicia app e worker); JWT secret e chaves só em manutenção combinada, porque desloga todos.

**Pooling.** Com tudo na mesma rede, conexão direta ao Postgres 5432. O worker exige isso para o LISTEN. Manter o pool do Auth do override (`GOTRUE_DB_MAX_IDLE_POOL_SIZE=10`, medido pelo kit). Conferir a soma dos pools contra `max_connections` no ensaio.

### 2.4 Estratégia de migração dos dados

**Schema: a fonte da verdade é o `pg_dump` da produção, não o `baseline.sql`.** Motivos: (1) tabelas de módulo nascem por função quando o módulo é instalado e não estão no baseline (ADR-0002, `$R/CLAUDE.md`, doutrina de Extensões, item 6); (2) os privilégios reais (revokes explícitos) estão no banco; (3) é o estado que os dados conhecem. O baseline entra depois, reaplicado como faz o `update.sh` (caminho testado por `pnpm test:db:update`), para criar o que não vem no dump de `public`: buckets e policies do Storage, publicação do Realtime e gatilhos em `auth.users`.

**Dados: dump e restore, sem replicação lógica.** Com cerca de 113 MB, dump e restore levam minutos. Replicação lógica traria complexidade e risco sem ganho de janela.

Sequência proposta (a provar no ensaio):
1. Destino sobe vazio; Auth e Storage criam os próprios schemas na versão deles.
2. Extensões criadas nos mesmos schemas da origem (a medir: `select e.extname, e.extversion, n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace;`). pgvector do destino igual ou mais novo.
3. `public` e `private`: `pg_dump -Fc --no-owner --schema=public --schema=private`, **com privilégios** (sem `--no-privileges`), restaurado pela conta `postgres`. O kit mediu que restaurar por `supabase_admin` gera 2.714 erros de dono na atualização seguinte e zero por `postgres` (`$R/hostgator-setup-kit/_common.sh`, comentário #2381 antes de `url_do_restore`). O backup diário atual usa `--no-privileges` e por isso não serve como dump de migração.
4. `auth`: só dados (`--data-only --schema=auth`, sem `auth.schema_migrations`), carregados como `supabase_admin` com `session_replication_role = replica` para não disparar gatilhos. Vão junto senhas com hash, identidades do Google, fatores MFA, sessões e refresh tokens.
5. Storage: metadados e arquivos por **um único método**, cópia pela API S3 do Storage com `rclone` (origem: endpoint S3 da nuvem; destino: endpoint S3 do Storage novo), que grava arquivo e linha de `storage.objects` juntos. Não restaurar `storage.objects` por dump, para não duplicar. Pré-cópia dias antes e só a diferença na janela, para o Storage não ditar o tempo fora do ar.
6. Reaplicar o `baseline.sql` (idempotente) e semear nada: as chaves de cifra já vieram em `private.app_secrets`.
7. Recriar o papel `agent_worker` com `$R/hiperbold/scripts/role-agent-worker.sql` (papéis não vêm em dump). Listar papéis próprios na origem: `select rolname from pg_roles where rolname !~ '^(pg_|supabase|postgres$|anon$|authenticated$|service_role$|authenticator$|dashboard_user$|pgbouncer$)';`
8. Reiniciar o Realtime para ler a publicação (como faz `$R/hiperbold/scripts/supabase-local.sh:42-50`) e mandar `notify pgrst, 'reload schema'`.

**Sessões e JWT secret (a medir, não dá para afirmar pelo repositório).**
- Se o projeto da nuvem assina com o segredo legado (HS256) e ele é exportável pelo painel: usar o **mesmo** JWT secret no destino. Efeitos: ninguém é deslogado (o cookie tem nome fixo e as sessões vêm no dump) e as chaves anon e service_role atuais continuam válidas, o que reduz a virada a trocar URL e endereço do banco e simplifica o rollback. A rotação das chaves fica para uma manutenção posterior.
- Se o projeto usa chaves assimétricas ou as chaves novas (`sb_publishable`, `sb_secret`): aceitar que todos entrem de novo e gerar chaves novas. Avisar os clientes antes.
- Como medir: painel, Settings › API (tipo de chave e JWT Settings), e o prefixo da chave no EasyPanel sem imprimir o valor.

**MFA.** A medir no ensaio se `auth.mfa_factors.secret` vem em claro ou cifrado pela nuvem. Se vier cifrado, os fatores não funcionam no destino: plano B é zerar os fatores (`$R/hostgator-setup-kit/reset-mfa.sh` como referência) e pedir novo cadastro a quem usa. O critério de pronto do ensaio inclui um login com TOTP de um usuário real (o do Filipe).

**Versões de Auth e Storage.** Comparar `select max(version) from auth.schema_migrations;` e `select max(id) from storage.migrations;` da nuvem com as do destino. Se a nuvem estiver à frente, a carga de dados pode falhar por coluna desconhecida; a saída é subir a imagem do serviço no destino ou carregar por lista de colunas. O ensaio decide.

**Sequências.** Vêm no dump de `public`. Conferir: para cada sequência, `last_value` igual nos dois lados.

**Default ACL e papéis.** O projeto tem invariantes que supõem o default ACL do Supabase (`$R/scripts/test-db.sh`, prelude; `$R/tests/invariants/audit-log-sob-o-default-acl-do-supabase.test.ts`). A imagem `supabase/postgres` auto-hospedada grava o mesmo default ACL (medido pelo projeto num Supabase local 17.6.1.106, comentário em `test-db.sh`). Critérios no destino:
- `select defaclrole::regrole, defaclobjtype, defaclacl from pg_default_acl where defaclnamespace = 'public'::regnamespace;` igual à origem.
- Consulta do `CLAUDE.md` sobre `api_audit_log` (UPDATE, DELETE, TRUNCATE para anon, authenticated, service_role) devolve vazio.
- Soma de verificação dos privilégios de tabela e de função (`information_schema.role_table_grants` e `routine_privileges`, agregados com md5) igual nos dois lados.
- Rodar a suíte de invariantes contra uma cópia do destino no ensaio.

**Publicação do Realtime.** `select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1;` igual nos dois lados. Conferir também o slot de replicação ativo.

**Gatilhos em `auth.users` e policies do Storage.** `select tgname from pg_trigger where tgrelid = 'auth.users'::regclass and not tgisinternal;` e `select count(*) from pg_policies where schemaname = 'storage';` iguais nos dois lados. Se o baseline não conseguir criar os gatilhos pela conta `postgres`, criar como `supabase_admin`.

**Chaves de cifra da aplicação.**
- `private.app_secrets` (CPF e segredos, inclusive cabeçalho das conexões MCP) vai no dump de `private`. Critério: `select name, md5(value) from private.app_secrets order by 1;` igual nos dois lados (só o hash, nunca o valor).
- `AI_CRED_AES_KEY`, `CPF_ENCRYPTION_KEY`, `NUVEMSHOP_OAUTH_ENCRYPTION_KEY`, `INTERNAL_SECRET`, `LGPD_SIGNING_KEY` ficam no ambiente do app e **não mudam**.
- Perigo: `ensure_encryption_key` do kit gera chave nova quando não acha no `.env` e a grava por cima da do banco (`on conflict do update`, `$R/hostgator-setup-kit/_common.sh:3257-3297`). Trocar a chave torna ilegível todo CPF, token e credencial já cifrados. Por isso `install.sh`, `install-single-server.sh` e `update.sh` do kit **não rodam** contra o banco migrado; o script do fork (`semear-chave-de-cifra.sh`) recusa trocar e é o único permitido.

**URLs gravadas.** Varrer a cópia do ensaio por endereços absolutos da nuvem: `pg_dump --data-only` e `grep -c 'supabase.co'`. O logo é montado a partir da base em runtime (`$R/lib/branding/logo.ts:121`), mas pode haver URL absoluta gravada em configurações ou mensagens. Achou: corrigir por script versionado antes da janela.

**Paridade da configuração do Auth.** Tirar da nuvem `GET https://api.supabase.com/v1/projects/<ref>/config/auth` (os scripts `prod-*.sh` já usam; gravar em arquivo 600, sem imprimir) e traduzir para variáveis do GoTrue: Site URL e lista de redirects, autoconfirm (o kit força desligado; a produção ligou por decisão do produto, D-201 e D-204), SMTP SendKit e teto de 30 e-mails por hora, moldes apontando para `/email-templates/confirmation` e `/recovery` do app, MFA TOTP, validade do JWT 3600 s e rotação de refresh token, Turnstile (provedor e segredo), Google (client id e secret; e acrescentar no Google Cloud o redirect `https://<novo>/auth/v1/callback`), política de senha e limites de taxa.

### 2.5 Como as migrations pendentes (1028 a 1076) entram

**Recomendação: aplicar todas na nuvem antes, pelo fluxo normal de publicação, e só então migrar igual por igual.**
- O próprio D-248 diz que ele só começa depois de esgotar o D-247 (`$R/hiperbold/DEBITO.md:7`). As pendentes pertencem ao D-247.
- Separa dois riscos: mudança de schema e mudança de infraestrutura. Se algo quebrar, sabe-se de qual veio.
- A validação da janela (contagem e soma de verificação por tabela) só funciona com schema idêntico nos dois lados.
- O rollback para a nuvem continua simples.
- O apêndice do baseline do fork já cobre 1028 a 1072 (conferido por grep em `$R/supabase/baseline.sql`); 1073 a 1076 entram quando ficarem prontas.

**1068 (código antes do banco):** segue a regra de `$R/hiperbold/funcoes-novas.md:130`, na nuvem: publicar o código, conferir o deploy e só então aplicar a 1068. Na migração ela já estará aplicada e não exige ordem especial. Fica um cuidado para depois: rollback de imagem para versão anterior à 1068 quebra a tela de Produtos (erro 42501).

**1072 (dono das funções):** conferir na nuvem antes de aplicar, como manda `funcoes-novas.md:131`. No destino, restaurar com `--no-owner` pela conta `postgres` deixa as três funções com o mesmo dono; a mesma consulta vira critério de pronto: `select proname, proowner::regrole from pg_proc where proname in ('fn_atualizar_setting_da_organizacao','fn_settings_da_organizacao_aplicar','fn_settings_da_organizacao_exigir_permissao');` com um dono só.

**Alternativas rejeitadas.**
- Migrar e aplicar no destino: mistura os dois riscos na mesma janela e tira o rollback simples.
- Restaurar dados sobre um banco já no schema novo (baseline mais recente): carga só de dados em schema diferente falha em coluna, constraint e gatilho, perde tabelas de módulo e não é um caminho que o projeto testa.

### 2.6 Passo a passo em fases

Cada fase começa com o OK do Filipe. Ações em servidor são da `vps-hiperbold`.

**Fase 0. Medições e decisão de hospedagem.**
- Fazer: as medições da seção 2.2 e da Parte 4 (somente leitura); cotar o que for "a cotar"; levar ao dono a escolha A, B ou C.
- Pronto quando: tabela de medições preenchida e decisão registrada no `DEBITO.md`.
- Retorno: nenhum efeito; basta não seguir.

**Fase 1. Ensaio completo na homologação com cópia real.**
- Onde: `hiperbold-homolog` (PC do próprio dono, por Tailscale). A regra do servidor diz que o banco de prévia nunca é cópia da produção (`/Users/filipeoliveira/.claude/regras/hiperbold-homolog.md`), então o ensaio exige exceção aprovada pelo dono e roda **separado** da prévia e do banco de desenvolvimento: pasta, projeto compose, portas e volumes próprios.
- Pilha: a mesma do destino (compose oficial na ref fixada), não a CLI do Supabase que a homologação usa hoje (`$R/scripts/local-supabase.sh`, `$R/hiperbold/scripts/supabase-local.sh`). A CLI serve para desenvolvimento e não reproduz a configuração de produção.
- LGPD: o dump sai da nuvem direto para o PC do dono, por conexão cifrada, sem passar por nuvem de teste, GitHub, Codespaces ou Mac; arquivos 600 em pasta 700; nenhum endereço público (fora do túnel Cloudflare, só Tailscale); apagar volumes e dumps ao fim e registrar o descarte. A perguntar: o disco do PC é cifrado?
- Proteção contra envio real: a cópia tem follow-ups, campanhas e cobranças agendadas. O app do ensaio sobe **sem** worker e **sem** scheduler, sem credenciais de WhatsApp, e-mail, Asaas e Meta, e em rede Docker sem saída para a internet. Sem isso, o ensaio mandaria mensagem a cliente de verdade.
- Fazer: executar a sequência da seção 2.4 inteira, medir a pegada (`docker stats`), resolver as incógnitas (JWT, MFA, versões de Auth e Storage, gatilhos, URLs gravadas, método do Storage) e rodar os invariantes contra o resultado.
- Pronto quando: contagens e somas batem; login por senha, por Google (se der sem envio externo) e com TOTP funcionam; Realtime entrega evento com usuário logado; upload e download funcionam; CPF e uma credencial cifrada abrem; invariantes verdes; descarte comprovado.
- Retorno: apagar o ensaio. Produção intacta.

**Fase 2. Subir o ambiente alvo vazio e endurecido.**
- Fazer: pilha na ref fixada no local escolhido; segredos gerados (ou o JWT secret da nuvem, conforme a medição); TLS e rota pública só dos quatro prefixos; Postgres e Studio sem porta pública; configuração do Auth em paridade; limites de memória por contêiner; `max_slot_wal_keep_size` definido; backup e monitoramento já ligados; DNS do subdomínio novo.
- Pronto quando: `/auth/v1/health` responde pelo endereço público; varredura de portas de fora mostra só 80 e 443; um ciclo de backup e restauração do ambiente vazio passa; `docker stats` com tudo no ar dentro do critério da seção 2.2.
- Retorno: derrubar a pilha nova. Produção intacta.

**Fase 3. Migração de ensaio no alvo, cronometrada.**
- Fazer: com a produção no ar, rodar a migração completa para o alvo (dump da nuvem, restore, pré-cópia do Storage), cronometrar cada passo, validar, e depois zerar os dados do alvo. Ensaiar também o caminho de volta (dump do alvo, restore num projeto de teste) para conhecer o tempo do rollback.
- Atenção: o dump da nuvem é leitura leve, mas o restore é carga no v3. Com a base pequena deve ser curto; medir, e fazer fora do horário de uso.
- Pronto quando: tempo total medido e roteiro da janela escrito comando a comando, com responsável e critério de cada passo.
- Retorno: zerar o alvo. Produção intacta.

**Fase 4. Janela real.**
1. Pré-condições: D-247 publicado e pendentes aplicadas na nuvem; backup cifrado do dia conferido; aviso aos clientes enviado; pré-cópia do Storage em dia.
2. Congelar escritas: parar `scheduler`, `worker` e `app` no EasyPanel (`$R/hiperbold/scripts/easypanel/acao.mjs stopService`), nessa ordem; conferir zero conexão de aplicação em `pg_stat_activity`. Opcional: página de manutenção (o kit tem `manutencao.sh`; a validar no EasyPanel).
3. Dump final da nuvem (`public`+`private` com privilégios; `auth` só dados) e diferença final do Storage.
4. Restore no alvo, reaplicar baseline, recriar `agent_worker`, reiniciar Realtime, recarregar o PostgREST.
5. Validações antes de reabrir:
   - contagem de linhas por tabela de `public` e de `auth` igual nos dois lados;
   - soma de verificação das tabelas críticas (`organizations`, `contacts`, `conversations`, `messages`, `crm_leads`, `auth.users`, `auth.identities`, `auth.mfa_factors`, `private.app_secrets`) por `md5(string_agg(... order by id))`;
   - sequências, publicação, gatilhos, policies, default ACL e dono das funções da 1072 (consultas da seção 2.4);
   - contagem e bytes por bucket iguais.
6. Virar as variáveis de `app`, `worker` e `backup` no EasyPanel: `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVER_URL`, `SUPABASE_DB_URL`, e as duas chaves se o JWT secret mudou. Guardar o conjunto antigo para o retorno. Subir `app`, depois `worker`, depois `scheduler`.
7. Conferir pela tela: `/` 200 e `/app` 307; `/api/v1/health` com `healthy` e a versão esperada; login de um usuário real (o Filipe, pelo Chrome dele, por causa do Turnstile); envio e recebimento de uma mensagem de teste; evento em tempo real entre duas abas; upload e download de mídia; abrir um contato com CPF; uma conexão MCP; "esqueci a senha" chegando por e-mail; log do worker com `ouvinte_do_banco=ativo`.
8. Ponto de decisão: qualquer validação dos passos 5 ou 7 falhando **antes** de liberar para os clientes, volta-se à nuvem trocando as variáveis de volta. Nada foi escrito no destino, perda zero.
9. Liberar, recuperar mensagens recebidas durante a queda (a conferir a rotina que o produto tem para isso) e comunicar.

**Fase 5. Observação com a nuvem de pé, sem escrita.**
- Fazer: nuvem ligada e intocada (ninguém aponta para ela); desligar o serviço de backup antigo ou apontá-lo para o destino; acompanhar por 14 dias erros, conexões, disco, slot do Realtime e backups; fazer um teste de restauração real do backup novo.
- Critério para desligar a nuvem: 14 dias sem incidente de dado, um ciclo de cobrança e um fim de semana passados, teste de restauração aprovado, backup externo com 14 cópias boas. Antes de apagar o projeto: dump final cifrado guardado por 90 dias (prazo a decidir), cancelar o plano, apagar o projeto e registrar a data (LGPD).

**Fase 6. Rollback, fase por fase.**
- Fases 0 a 3: produção nunca foi tocada; basta descartar o que foi criado.
- Fase 4, antes de liberar: trocar as variáveis de volta e subir os serviços. Perda zero. Tempo: minutos.
- Fase 4 e 5, depois de liberar: o que foi escrito no destino não existe na nuvem. Voltar sem perder dado é a mesma migração ao contrário: nova janela, dump do destino, limpar e recarregar os dados na nuvem (schema idêntico), diferença do Storage de volta, trocar variáveis. Por isso o caminho de volta é ensaiado e cronometrado na fase 3. Alternativa de emergência, só com decisão do dono: voltar na hora aceitando perder o que foi escrito desde a virada.
- Depois de desligar a nuvem: o retorno passa a ser restauração de backup no próprio servidor ou num projeto novo.

### 2.7 Operação depois

**Backup.**
- Aproveitar o serviço `backup` do EasyPanel (`$R/hiperbold/backup/rodar.sh`), apontado para o banco novo pela rede interna, com a conta dona (não a `agent_worker`, que não lê `auth` nem `private`).
- Acrescentar o que hoje falta: arquivos do Storage (tar do volume, cifrado com `age`, enviado ao Drive) e os metadados de `storage`.
- Frequência e retenção propostas: dump local de hora em hora, guardado 48 horas; diário cifrado no Drive, 30 dias; mensal, 12 meses (a decidir).
- A chave privada `age` continua fora do servidor.
- Teste de restauração mensal na homologação, com dado sintético ou com a exceção aprovada, registrado.
- Arquivamento de WAL (recuperação ao minuto): segunda etapa, só se o dono quiser perder menos de 1 hora; custo de armazenamento a cotar.

**Monitoramento** (Uptime Kuma já existente).
- Manter os três monitores do app (`/api/v1/health`, `/health/worker`, `/health/scheduler`).
- Acrescentar: `/auth/v1/health` do endereço novo; monitor do tipo push para o backup (sem backup bom em 26 horas, alarma; o serviço já tem `rodar.sh saude`); disco do servidor abaixo de 20% livre; conexões acima de 80% de `max_connections`; slot de replicação do Realtime inativo ou retendo WAL (`select slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) from pg_replication_slots;`), que é a causa clássica de disco cheio em Supabase próprio.

**Atualização do Supabase.** Uma ref por vez, sempre fixa; primeiro na homologação, com a suíte de invariantes; backup antes; ler as notas da versão; janela curta. Sugestão: revisar a cada trimestre e sempre que sair correção de segurança do Postgres ou do Auth. Acompanhar a ref que o kit do projeto original fixa (`_common.sh`), que já vem testada por eles.

**Quem cuida.** Servidor, pilha do Supabase, backup, DNS e Traefik: `vps-hiperbold`, com o "pode" do Filipe por ação. Schema, migrations e validação: este chat. Rotina escrita em runbook no repositório (`hiperbold/`).

**O que muda no deploy do app.**
- Imagem: nada. A URL do Supabase é de runtime (`$R/app/public-env-script.tsx`, `$R/Dockerfile:25-28`); a regra de não embutir marca nem URL na imagem segue respeitada. O fluxo GHCR e `deploy-easypanel.yml` não muda.
- Variáveis no EasyPanel: `NEXT_PUBLIC_SUPABASE_URL` (endereço público novo), `SUPABASE_SERVER_URL` (gateway interno, nova), `SUPABASE_DB_URL` (`agent_worker` no host interno, porta 5432), `SUPABASE_DB_ADMIN_URL` só nos scripts, `SUPABASE_SSL_ROOT_CERT` sai se existir, e as chaves anon e service_role só se o JWT secret mudar.
- Fluxo de schema: `prod-schema.sh`, `prod-leitura.sh` e `backup-prod.sh` continuam valendo, mas o banco não é mais alcançável pela internet. Passam a rodar por túnel SSH para o v3, com o `.env.production` apontando para a porta local do túnel.
- Scripts que morrem: os da Management API (lista na seção 2.1). A configuração de e-mail e de cadastro passa a ser variável do GoTrue, e os moldes passam a se atualizar sozinhos por URL.
- Texto a ajustar: `hiperbold/README.md` (seção Produção e fluxo de trabalho) e a mensagem do health que manda "reiniciar o projeto no Supabase" (`$R/app/api/v1/health/route.ts:222`).

---

## PARTE 3. Riscos e incógnitas (do mais grave ao menos grave)

1. **Perda de dado por backup insuficiente depois da virada.** Hoje há backup gerenciado mais o nosso; depois só o nosso, e o Storage hoje não tem backup nenhum. Reduzir: backup de banco e de arquivos ligado e testado na fase 2, antes de qualquer dado real; teste mensal de restauração; alarme de backup atrasado.
2. **Trocar ou perder chave de cifra.** CPF, tokens e credenciais ficam ilegíveis para sempre. Reduzir: dump de `private` incluído, conferência por hash, variáveis do app intocadas, proibição de rodar os instaladores do kit no banco migrado.
3. **Ensaio com cópia real disparando mensagem, e-mail ou cobrança a cliente.** Reduzir: ensaio sem worker, sem scheduler, sem credenciais e sem saída de rede.
4. **Privilégios diferentes no destino** (função ou tabela exposta à chave pública, auditoria apagável). Reduzir: dump com privilégios, restore pela conta `postgres`, baseline reaplicado, comparação de ACL e invariantes rodando contra o destino.
5. **Servidor único sem folga** (2 vCPU com WAHA, app, worker e a pilha inteira): lentidão ou falta de memória derrubando o banco. Reduzir: medir na fase 0 e no ensaio, limites de memória por contêiner, pilha enxuta, subir o plano do v3 ou ir para a opção B.
6. **Disco cheio por WAL retido pelo slot do Realtime ou por logs.** Reduzir: `max_slot_wal_keep_size`, rotação de logs, alarme de disco e de slot.
7. **Auth não migra limpo**: versão do schema diferente, segredo de MFA cifrado, JWT não exportável. Reduzir: tudo medido no ensaio; planos B definidos (subir imagem do Auth, zerar MFA, aceitar novo login com aviso).
8. **Mensagens de WhatsApp perdidas na janela** (provedores que não reenviam webhook). Reduzir: janela no horário de menor uso, o mais curta possível, e rotina de recuperação depois.
9. **Configuração do Auth fora de paridade**: Turnstile ignorado, autoconfirm errado (reabre o risco do D-204 ou trava o cadastro), e-mail de recuperação sem sair, Google sem o redirect novo. Reduzir: extrair a configuração da nuvem e conferir item a item; testar cada fluxo no passo 7 da janela.
10. **Rollback tardio custoso**: depois de liberar, voltar exige migração inversa. Reduzir: ensaiar a volta, critério de decisão claro, nuvem intacta por 14 dias.
11. **URLs absolutas da nuvem gravadas no banco** (logos, mídia): imagens quebradas quando a nuvem for desligada. Reduzir: varredura no ensaio e correção por script.
12. **Mídia inacessível para os provedores** se a rota pública do Storage ficar restrita demais, ou upload barrado pelo limite do Cloudflare. Reduzir: teste de envio de mídia real na janela; conferir limites.
13. **Divergência com o projeto original**: o kit supõe que ele próprio instalou o Supabase; rodar `update.sh` do kit aqui é proibido. Reduzir: runbook próprio do fork; acompanhar a ref fixada do upstream.
14. **Incógnita sobre a ref `self-hosted/v0.8.1`**: conheço o conteúdo dela só pelo que o kit declara (lista de serviços no override, Postgres 17). Reduzir: ler o compose da ref no ensaio antes de qualquer decisão sobre serviços a retirar.
15. **LGPD**: mudança de local e de operador do dado. Reduzir: confirmar o país do datacenter do v3, atualizar o registro de operadores e a política, apagar o projeto da nuvem com data registrada.

---

## PARTE 4. O que medir e o que perguntar antes de fechar o plano

**Medir (somente leitura; produção só com o OK do Filipe).**

| O quê | Como |
|---|---|
| Tamanho do banco e maiores tabelas | `pg_database_size`, `pg_total_relation_size` via `hiperbold/scripts/prod-leitura.sh` |
| Tamanho e contagem do Storage por bucket | `select bucket_id, count(*), sum((metadata->>'size')::bigint) from storage.objects group by 1;` |
| Versão do Postgres e extensões | `select version();` e a consulta de `pg_extension` da seção 2.4 |
| Versões do Auth e do Storage | `auth.schema_migrations`, `storage.migrations`; `GET /auth/v1/health` |
| Tipo de chave JWT e se o segredo é exportável | painel, Settings › API; prefixo da chave no EasyPanel sem imprimir o valor |
| Segredo de MFA em claro ou cifrado; quantos usuários têm MFA | `select count(*) from auth.mfa_factors where status = 'verified';` e inspeção no ensaio |
| Configuração do Auth | `GET /v1/projects/<ref>/config/auth` (Management API), gravado em arquivo 600 |
| Papéis próprios | consulta de `pg_roles` da seção 2.4 |
| Gatilhos em `auth.users`, policies do Storage, publicação, default ACL | consultas da seção 2.4 |
| Módulos instalados (tabelas fora do baseline) | comparar `pg_tables` de `public` da produção com um banco só de baseline |
| Conexões e pico | `pg_stat_activity`, `max_connections` |
| Uso do Micro e plano, região, PITR e retenção de backup | painel do Supabase (Reports, Billing, Database › Backups) e fatura |
| Folga do v3 | `free -m`, `df -h`, `uptime`, `docker stats --no-stream`, `nproc` (pela `vps-hiperbold`) |
| Pegada da pilha do Supabase, completa e enxuta | `docker stats` no ensaio |
| Horário de menor uso | mensagens por hora dos últimos 30 dias: `select extract(hour from created_at at time zone 'America/Sao_Paulo') h, count(*) from messages where created_at > now() - interval '30 days' group by 1 order by 1;` |
| URLs absolutas da nuvem gravadas | `grep -c 'supabase.co'` sobre o dump de dados, no ensaio |
| Tempo de dump, restore, cópia do Storage e do caminho de volta | cronômetro nas fases 1 e 3 |

**Perguntar ao dono.**
1. Qual é o motivo principal: custo, limites, controle do dado, ou outro? (Muda a recomendação entre A, B e ficar.)
2. Opção A, B ou C? Se B, qual orçamento mensal?
3. Quanto você paga hoje no v3 e na fatura do Supabase? (Para fechar a comparação sem inventar número.)
4. Em que país fica o datacenter do v3?
5. Qual dia e horário para a janela, e qual o máximo de tempo fora do ar aceitável?
6. Aceita que todos entrem de novo, se a chave de sessão não puder ser copiada? E que quem usa verificação em duas etapas recadastre, se necessário?
7. Autoriza a exceção de usar cópia real no PC de homologação, isolada e apagada no fim? O disco daquele PC é cifrado?
8. Quanto dado aceita perder num desastre (1 hora, 24 horas, minutos)?
9. Por quanto tempo manter a nuvem depois da virada, e por quanto tempo guardar o dump final?
10. Subdomínio para o endereço novo do Supabase (sugestão: `api-crm.hiperbold.com.br`) ou prefixos no próprio `crm.hiperbold.com.br`?
11. Algum sistema de fora (n8n, relatórios, integrações) fala direto com o Supabase da nuvem, usando a URL ou a chave dele?
12. Avisar os clientes da manutenção por qual canal e com quantos dias de antecedência?

**Perguntar à `vps-hiperbold`.**
- Forma preferida de subir a pilha no v3 (serviço Compose do EasyPanel ou compose avulso na rede `easypanel`) e como rotear o subdomínio novo pelo Traefik com o middleware `cloudflare-only`.
- Onde guardar o `.env` do Supabase e o volume do Postgres, e se o backup do EasyPanel alcança esse volume.
- Limites do Cloudflare da conta (tamanho de upload, WebSocket).

---
