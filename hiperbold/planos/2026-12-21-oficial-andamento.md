# Oficial 1.143 a 1.167: andamento do porte

Todo turno do porte começa lendo este arquivo. A lista de itens está em [`2026-12-21-oficial-1.143-a-1.167.md`](2026-12-21-oficial-1.143-a-1.167.md); a caixa de cada item se marca lá.

## Regras

- Conferência por fase (só leitura) antes de qualquer executor: já temos, portar ou não se aplica, com prova.
- Executor só depois de a 2.30.1 estar na `main`. No máximo 3 por vez, cada um em worktree própria, com testes dirigidos.
- `lib/waha/ingest.ts` e `supabase/baseline.sql`: um executor por vez. Número de migration quem dá é o chat principal.
- Uma versão por fase: integração, revisor e auditor, CI inteiro, OK do Filipe, deploy e conferência no ar antes da fase seguinte.
- Pedem OK do Filipe: migration em produção, publicação de versão minor, as 38 dúvidas e cada função nova da fase 7 (visual v2, prévia e teste dele).

## Ordem aprovada (21/12/2026)

1. 15 correções urgentes: 34, 46, 51, 155, 217, 252, 262, 320, 390, 409, 413, 457, 480, 41 e 21.
2. "Registrar venda em qualquer negócio" (lugar a reconfirmar: depois, o Filipe pediu as 7 fases em sequência).
3. Restante das fases 1 a 7.

## Situação

| Etapa | Situação |
|---|---|
| 2.30.0 (PR #145) | CI no fim; auditoria do funil, Tenants e e-mail de queda em andamento |
| 2.30.1 (mover sem recarregar) | pronta na branch, falta auditoria e PR |
| 15 urgentes | conferência em andamento |
| Fase 1 (restante) | conferência em andamento |
| Fase 2 (restante) | conferência em andamento |
| Fases 3 a 7 | não iniciadas |
