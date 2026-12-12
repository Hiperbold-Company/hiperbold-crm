# Etiquetas com cor no cartão do funil

Pedido do Filipe (10/12/2026), via hiperbold-crm. A linha "Tags" do cartão era um texto cinza ("a · b · c"). Agora cada etiqueta aparece num chip com a cor configurada.

- **Fonte da cor:** o mesmo provider dos outros chips (`CoresDasEtiquetas`). Ele faz uma leitura por tela, no shell, e nenhuma consulta por cartão. O teste `ContatoNoCard.cor-das-etiquetas.test.tsx` prova que 4 cartões fazem 1 chamada a `/api/v1/tags/cores`.
- **Etiqueta sem cor:** fica no chip neutro de sempre.
- **Mais de 2 etiquetas:** aparecem 2 chips e "+N"; o title lista todas. Com 3 chips, medi que todos encolhiam até "vis…". Nome longo é cortado com reticências.
- **Visão Lista:** fica de fora, porque não tem coluna de etiquetas.

## Medido (getComputedStyle, tela real)
Etiquetas de teste: acompanhar (Vermelho `#cf3716`), visita (Azul `#0091ff`), Facebook (Amarelo `#ffe629`) e investimento, sem cor.

| Chip | Fundo, claro | Texto, claro | Fundo, escuro | Texto, escuro |
|---|---|---|---|---|
| acompanhar | rgb(207, 55, 22) | branco | rgb(207, 55, 22) | branco |
| visita | rgb(0, 145, 255) | preto | rgb(0, 145, 255) | preto |
| facebook | rgb(255, 230, 41) | preto | rgb(255, 230, 41) | preto |
| investimento (sem cor) | rgb(238, 242, 246) | rgb(90, 101, 119) | rgb(28, 43, 77) | rgb(169, 180, 198) |

Os valores são iguais no visual atual e no v2, a 1440 e a 375 px. A linha mede 16 px e nada transborda (`scrollWidth <= clientWidth`).

## Capturas
**Antes** (texto cinza):
- `antes-atual-light-1440.png`
- `antes-dark-1440.png`

**Depois, visual atual:**
- `depois-atual-light-1440.png`
- `depois-atual-dark-1440.png`
- `depois-atual-light-375.png`

**Depois, v2:**
- `depois-light-1440.png`
- `depois-dark-1440.png`
- `depois-light-375.png`
- `depois-dark-375.png`

**Chip neutro ao lado de um colorido:**
- `neutro-depois-light-1440.png`
- `neutro-depois-dark-1440.png`
- `neutro-depois-atual-light-1440.png`
- `neutro-depois-atual-dark-1440.png`
