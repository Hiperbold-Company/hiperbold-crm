# Design do lote 3 do oficial (automações), sobre oficial/l3a-automacoes 6cf9995923

Conferido em 10/12/2026 na prévia (crm-dev), v2 claro e escuro, em 1440, 1024 e 375 px.

## Corrigido nesta branch
- **Fila de follow-up (#5897):** os títulos das colunas que ordenam ("Fluxo / Promessa", "Próximo disparo",
  "Status") saíam em caixa baixa ao lado dos outros, que vêm em maiúsculas. Causa: o `<button>` não herda o
  `text-transform` do `<th>`. Correção: `[text-transform:inherit]` no botão (QueueTab.tsx).
- **Editor de regras, hora e dia do gatilho (#5839):** o campo "Hora do aviso" cortava o texto de exemplo
  ("Qualquer hor"), e o rótulo dele ficava mais alto que o de "Dia da semana". Correção: o campo passou de
  `w-32` para `w-40` e a linha usa `items-start` (RuleEditor.tsx).

## Conferido sem correção
- Paginação numerada e ordenação da fila: certas nos três tamanhos e nos dois temas.
  - Em 1024 px a tabela rola para o lado dentro da própria caixa.
  - No celular a fila vira cartões.
- Passo do follow-up com arquivo (#5822): mostra o campo de arquivo, o campo de link e a explicação.
- Designer de regras: "Tarefa interna" com "Dono da carteira do contato" (#5749) e a caixa "Arquivar conversa" (#5688).
- Nada sai da tela e não há espanhol.

## Débitos (não são deste lote)
- O campo de arquivo é o nativo do navegador, sem estilo; o texto ("Choose File" / "Escolher arquivo") segue o
  idioma do navegador. Todos os uploads do produto são assim.
- O editor de follow-up no celular não mostra o painel do passo.
- O designer aproxima demais as caixas quando há poucas.

## Capturas complementares

- [`v2-designer-arquivar-1440.png`](v2-designer-arquivar-1440.png)
- [`v2-fila-antes-1440.png`](v2-fila-antes-1440.png)
- [`v2-fila-corrigida-1024.png`](v2-fila-corrigida-1024.png)
- [`v2-fila-dark-375.png`](v2-fila-dark-375.png)
- [`v2-passo-arquivo-1440.png`](v2-passo-arquivo-1440.png)
- [`v2-regra-hora-corrigida-1024.png`](v2-regra-hora-corrigida-1024.png)
- [`v2-regra-hora-dark-375.png`](v2-regra-hora-dark-375.png)
