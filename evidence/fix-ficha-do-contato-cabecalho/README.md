# Ficha do contato: botão da conversa e nome no cabeçalho

Demanda do hiperbold-crm em 10/12/2026, a partir de prints do Filipe.

Contato de teste: nome "Liandro Sampaio de Albuquerque", com a última mensagem preenchida.

## O que mudou
1. O botão "Abrir conversa no Chat do CRM" não mostra mais a última mensagem embaixo. Vale para os dois visuais e também para a ficha aberta em painel.
   - É uma opção nova do componente, `comUltimaMensagem={false}`.
   - O dossiê do funil continua mostrando a última mensagem.
2. O nome não é mais espremido letra por letra.
   - **v2:** o `ficha-cabecalho` ganhou `flex-wrap: wrap`. É a mesma correção do lote 4 (a0df0bdc8b), agora trazida para a main.
   - **Visual atual:** o cabeçalho ganhou `sm:flex-wrap`.
   - **Visual atual:** a faixa de botões trocou `shrink-0` por `min-w-0`. Assim os botões quebram entre si em vez de passar da borda ("Editar" ficava cortado a 1024 px).

## Medido (Playwright, tela real)
| Visual | Largura | Antes: largura do nome | Antes: linhas | Depois: largura do nome | Depois: linhas |
|---|---|---|---|---|---|
| v2 | 1440 | 197 px | 2 | 352 px | 1 |
| v2 | 1024 | **15 px** | **27** | 352 px | 1 |
| v2 | 375 | 215 px | 2 | 215 px | 2 (nome longo, quebra por palavra) |
| atual | 1024 | **0 px** | **27** | 334 px | 1 |
| atual | 1440 / 375 | — | — | 334 / 295 px | 1 / 2 |

Depois da correção, nos dois visuais e nos dois temas:
- o botão da conversa tem uma linha só de texto;
- nenhum botão passa da borda do cabeçalho;
- a página não rola na horizontal.

## Capturas

- [`antes-light-1024.png`](antes-light-1024.png)
- [`antes-light-1440.png`](antes-light-1440.png)
- [`antes-light-375.png`](antes-light-375.png)
- [`depois-atual-dark-1024.png`](depois-atual-dark-1024.png)
- [`depois-atual-light-1024.png`](depois-atual-light-1024.png)
- [`depois-atual-light-1440.png`](depois-atual-light-1440.png)
- [`depois-atual-light-375.png`](depois-atual-light-375.png)
- [`depois-dark-1024.png`](depois-dark-1024.png)
- [`depois-dark-375.png`](depois-dark-375.png)
- [`depois-light-1024.png`](depois-light-1024.png)
- [`depois-light-1440.png`](depois-light-1440.png)
- [`depois-light-375.png`](depois-light-375.png)
