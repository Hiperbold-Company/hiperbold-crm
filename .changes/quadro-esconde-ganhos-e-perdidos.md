---
impacto: capacidade_nova
secao: adicionado
titulo: O quadro do funil abre sem as colunas de Ganho e Perdido
---

O quadro do funil passa a abrir sem as colunas de Ganho e Perdido, e sem ler os negócios delas: num funil com muito histórico ele abre bem mais rápido. O botão "Exibir ganhos e perdidos", na barra de filtros, traz as duas colunas de volta, e a escolha fica guardada no navegador para cada pessoa e cada funil. "Mover para…" continua oferecendo Ganho e Perdido, e a Lista não muda. Quem integra com `GET /api/v1/pipelines/{id}/board`: sem o parâmetro `incluir_fechados=1` a resposta não traz mais os negócios das etapas de ganho e de perda, e informa isso em `ganhos_e_perdidos_ocultos`.
