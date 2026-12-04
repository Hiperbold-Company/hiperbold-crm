# Enriquecimento de leads ("Buscar dados da empresa") — plano

Aprovado pelo Filipe em 04/12/2026 para planejar. Custo estimado: ~US$ 3/mês para 1.000 leads (a maior parte em tokens de IA do próprio plano da empresa; a busca externa fica abaixo de US$ 1).

## O problema

O bloco "Sobre a empresa" da lateral do Chat só tem dado quando o contato veio da Prospecção (`prospecting_candidates.contact_id`, lido em `app/api/v1/contacts/[id]/crm-summary/route.ts:111`). Contato que chega pelo WhatsApp nunca tem — por isso, desde a 2.10.2, o bloco some quando está vazio.

## O que já existe e será reaproveitado (busca de reuso feita em 04/12)

- **Leitura do site da empresa:** `lib/prospecting/leitura-do-html.ts` e `lib/prospecting/estrategia-site.ts` (a avaliação do site que a Prospecção já faz).
- **Busca da empresa pelo nome:** os provedores da Prospecção (`lib/prospecting/provedor.ts`, `provedor-scavio.ts`, Apify, `provedor-local-http.ts`), com a CHAVE DA PRÓPRIA EMPRESA salva em CRM → Prospecção (`prospecting_settings`, cifrada). Quem paga a busca é a empresa, na conta dela.
- **Resumo por IA:** o mesmo caminho de chamada de modelo do CRM, cobrado dos tokens do plano da empresa (carteira de tokens).
- **Tela:** o componente `components/inbox/LeadEnrichment.tsx` (já mostra nome, categoria, nota, site, redes) e o bloco "perfil-enriquecido" da lateral (`CRMSidePanel.tsx`).
- **Guarda de saída (anti-SSRF):** a mesma do feed do catálogo e do webhook de saída (`buscarNoEnderecoValidado`, https sempre).

## Como vai funcionar (para quem usa)

1. Na lateral da conversa (e na ficha do contato), quando não há dados da empresa, aparece **"Buscar dados da empresa"**. Nada roda sozinho.
2. Ao clicar, o CRM tenta, nesta ordem:
   - **a) pelo e-mail corporativo** do contato (domínio que não é Gmail/Hotmail/Outlook etc.): lê o site desse domínio e resume (setor, descrição curta, cidade, redes, telefone do site);
   - **b) pelo campo Empresa** do contato (ou pelo nome, se parecer empresa): busca no provedor da Prospecção configurado na empresa e pega o melhor resultado (endereço, telefone, site, nota do Google), e lê o site encontrado como em (a);
   - **c) sem e-mail corporativo e sem empresa:** diz que não há como buscar e sugere preencher o campo Empresa.
3. O resultado aparece no bloco "Sobre a empresa", com a data da coleta e um "Atualizar" (respeitando o limite).
4. Sem chave de provedor na Prospecção, só o caminho (a) funciona, e a tela explica onde configurar a chave para o (b).

## Regras

- **Por demanda, nunca automático em toda conversa** (custo acompanha o uso).
- **Limite:** por organização (ex.: 200 buscas/dia) e por contato (1 a cada 7 dias, salvo "Atualizar" de gerente); rate limit no Upstash como o resto.
- **Papel:** atendente pode buscar; o custo de IA aparece no consumo de IA da empresa.
- **LGPD:** é dado de EMPRESA (pessoa jurídica), público. Não buscar dado pessoal do contato (nada de perfil pessoal, CPF, endereço residencial). Anonimizar o contato apaga o enriquecimento junto (entra na cascata de redact).
- **Cuidado com texto de terceiro:** o resumo do site entra na tela e pode entrar no contexto do agente de IA — tratar como não confiável (limites de tamanho, sem instruções; mesma régua do feed do catálogo).

## Banco

- Tabela nova `contact_enrichments` (tenant-aware, RLS): `organization_id`, `contact_id` (FK, on delete cascade), `fonte` (`site` | `busca`), `dados jsonb` (o mesmo formato de `ProspectEnrichment` que a tela já lê), `coletado_em`, `custo_tokens`, `provedor`. Um registro vigente por contato.
- `crm-summary` passa a ler `contact_enrichments` primeiro e, sem ele, `prospecting_candidates` (o que já existe continua aparecendo).
- Migration com `-- manifest:`, bloco no baseline, prova de isolamento entre empresas, entrada na cascata LGPD.

## Etapas

1. **Função (executor + auditor):** rota `POST /api/v1/contacts/[id]/enriquecimento` (auth de sessão, organização da sessão, Zod, rate limit, auditoria, `requireSupportWrite`); serviço que escolhe (a)/(b)/(c); gravação; leitura no `crm-summary`; testes (unitários com fetch mockado, invariante de banco, isolamento).
2. **Tela (design v2):** botão "Buscar dados da empresa", estados (buscando, sem como buscar, sem chave, erro, resultado com data e "Atualizar"), nos dois visuais; também na ficha do contato.
3. **Prova pela tela** no homolog com um contato de e-mail corporativo de demonstração e um com o campo Empresa preenchido; medir o custo real de tokens por busca.
4. **Publicação** junto de uma leva, com OK do Filipe.

## Fora desta etapa (futuro, se pedirem)

- Enriquecimento automático em lote (ex.: todo lead novo de anúncio) — só depois de medir o custo real.
- Dados que só o Apify traz (e-mails e redes da empresa, LinkedIn, número de funcionários).
- Google Places oficial (50x mais caro para o mesmo dado).

## Contrato com a tela (acordado com o design em 04/12; plano visual em ~/temp/2026-12-04/enriquecimento-design/plano-da-tela.md)

- O bloco "Sobre a empresa" volta a aparecer sempre que o contato NÃO está anonimizado (vazio mostra o botão); anonimizado, sem bloco. Na ficha do contato, o mesmo componente com `onde="ficha"`.
- `crm-summary` devolve `enrichment` com `fonte` (`site` | `busca`) e `coletado_em`, e `enriquecimento_status` com: `pode_buscar`, `motivo_sem_busca` (`sem_email_corporativo_nem_empresa` | ...), `tem_chave_provedor`, `parcial`, `proxima_busca_em`, `limite_org_atingido`, `pode_atualizar`.
- Erros da rota: 429 `enrichment_limite_org` / `enrichment_limite_contato` (com `proxima_busca_em` em `details`), 422 `enrichment_sem_dados`.
- O link para CRM › Prospecção (sem chave) só para gerente ou acima; atendente vê "peça a um administrador".
