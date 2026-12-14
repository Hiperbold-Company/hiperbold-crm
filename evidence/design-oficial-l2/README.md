# Lote 2 (oficial 1.142) — acabamento do visual novo

- `v2-chat-light-1440.png`: antes. As abas da ficha cortam "Acervo" (286px de conteúdo em 259px) e "Pedidos · Carrinho abandonado" sai em 16px, maior que o título.
- `v2-ficha-corrigida.png`: depois. As quatro abas cabem na ficha padrão (296px), com reticências se a ficha for estreitada, e a linha "funil · etapa" fica em 13px.

Medido com `getBoundingClientRect` e `getComputedStyle` na prévia 3493 (ref 772243a2b7).

## 2D1/2D2 (integração 3f3ea5647a)

Conferido nos dois visuais, claro e escuro, em 1440/1024/375: aba "Traço do turno"
(lista e painel do rastro), caixa "Consultar a base sempre" e tela "Arquivos para
enviar". Nenhum estouro horizontal, nenhum texto em espanhol.

- `v2-traco-antes.png`: a pílula do meio dizia "completo", em minúscula, diferente
  de Execuções ("Deu certo").
- `v2-traco-corrigido.png`: a pílula agora diz "Deu certo", como na tela vizinha.
