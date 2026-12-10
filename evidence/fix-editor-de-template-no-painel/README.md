# Editor de modelo da Meta no painel de Conexões › Gerenciar

Demanda do hiperbold-crm em 10/12/2026, a partir de um print do Filipe.

## O defeito
O formulário escolhia o layout pela largura da **janela** (`lg:grid-cols-[1fr_20rem]`, `sm:w-56`…).
Num computador o `lg:` ligava dentro do painel lateral, e a prévia de 20rem ia para o lado.

Medido antes, no v2 a 1440 px, com painel de 520 px:
| Campo | Largura |
|---|---|
| Formulário | 109 px |
| Nome | 109 px |
| Cabeçalho | 51 px |
| Botão "Subir imagem" | 51 px |
| Exemplo do {{1}} | 35 px |

No visual atual o painel tem 768 px, e o formulário tinha 356 px.

Os campos que ficam lado a lado eram `flex-1 min-w-0` sem base. Em vez de quebrar a linha, eles encolhiam até perto de zero.

## A correção
- O formulário passa a ser um `@container`. A prévia só vai ao lado com `@3xl` (768 px de largura real do painel); abaixo disso, fica embaixo.
- Todo `sm:`/`lg:` do formulário virou `@md:`/`@3xl:`.
- Os campos lado a lado ganharam `basis-48`: quebram de linha em vez de encolher.

## Medido depois
Com a conexão oficial simulada no Playwright e a tela real:

| Onde | Formulário | Nome | Cabeçalho | Subir imagem | Exemplo {{1}} |
|---|---|---|---|---|---|
| v2, 1440 px (painel de 520 px) | 445 px | 213 px | 219 px | 219 px, ao lado sem sobrepor | 371 px |
| v2, 375 px | 300 px | 300 px | 300 px | 300 px, na linha de baixo | 226 px |
| Visual atual, 1440 px (painel de 768 px) | 692 px | — | — | — | 618 px |

Nos dois temas: nada sai da tela e nada fica sobreposto. "Enviar para revisão" fica alinhado à direita, com folga.

## Capturas

- [`antes-atual-light-1440.png`](antes-atual-light-1440.png)
- [`antes-light-1440.png`](antes-light-1440.png)
- [`antes-light-375.png`](antes-light-375.png)
- [`depois-atual-light-1440.png`](depois-atual-light-1440.png)
- [`depois-atual-light-375.png`](depois-atual-light-375.png)
- [`depois-dark-375.png`](depois-dark-375.png)
- [`depois-light-1440.png`](depois-light-1440.png)
- [`depois-light-375.png`](depois-light-375.png)
