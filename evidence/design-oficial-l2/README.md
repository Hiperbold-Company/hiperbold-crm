# Lote 2 (oficial 1.142) — acabamento do visual novo

- `v2-chat-light-1440.png`: antes. As abas da ficha cortam "Acervo" (286px de conteúdo em 259px) e "Pedidos · Carrinho abandonado" sai em 16px, maior que o título.
- `v2-ficha-corrigida.png`: depois. As quatro abas cabem na ficha padrão (296px), com reticências se a ficha for estreitada, e a linha "funil · etapa" fica em 13px.

Medido com `getBoundingClientRect` e `getComputedStyle` na prévia 3493 (ref 772243a2b7).
