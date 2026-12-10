# Design do lote 4 do oficial (funil e contatos), sobre oficial/l4-telas 943670ef55

Conferido em 10/12/2026 na prévia (crm-dev), v2 claro e escuro, em 1440, 1024 e 375 px.

## Corrigido nesta branch
- **Ficha do contato no v2:** o nome quebrava no meio da palavra ("Escalaç / ão E2E") em 1440 e 1024 px.
  - Causa: o "Abrir conversa" (`ficha-conversa`, com `flex-basis: 100%`) devia descer para a linha de
    baixo, mas o cabeçalho não quebrava linha, então ele dividia a faixa com o nome.
  - O defeito já vinha da onda 3. O botão novo "Salvar na agenda do celular" só deixou o aperto pior.
  - Correção: `flex-wrap: wrap` no `ficha-cabecalho` (app/globals.css, só sob a chave ligada).
  - Imagens: `v2-ficha-antes-1440.png` e `v2-ficha-corrigida-1440.png`.

## Conferido sem correção
- Botão "Salvar na agenda do celular" na ficha: ícone de 34 px no computador e de 44 px no celular.
- Item "Salvar na agenda do celular" no "Mais ações" do lote: herda o estilo do menu.
- Distribuição de atendimento, cartão "Quem assume a conversa vira o dono do cliente?".
- Diálogo Importar.
- Nas três telas: sem estouro e sem espanhol.

## Não conferido
- Progresso e erros da importação em lotes: só aparecem durante uma importação real.
- ⌘K com palavras em campos diferentes: é regra de busca, não de visual. "etiqueta contato" volta
  "Nada encontrado", enquanto as abas seguem contando o total de destinos ("Todas (55)").

## Capturas complementares

- [`v2-atendimento-carteira-dark-375.png`](v2-atendimento-carteira-dark-375.png)
- [`v2-ficha-dark-375.png`](v2-ficha-dark-375.png)
- [`v2-lote-agenda-dark-375.png`](v2-lote-agenda-dark-375.png)
