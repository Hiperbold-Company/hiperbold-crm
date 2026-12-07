---
impacto: capacidade_nova
secao: alterado
titulo: Levar para outro funil move o mesmo negócio, sem criar cópia
---

Levar um negócio para outro funil — pelo card do quadro, pela seleção em lote ou pelo
painel da conversa no Inbox — agora move o próprio negócio para o funil escolhido, com o
histórico, os campos e as conversas, do mesmo jeito que o bloco "Mover negócio" das
automações já fazia. Antes, o sistema criava uma cópia no funil de destino e encerrava o
original como perdido, com o motivo "Levado para outro funil". A troca aparece na linha do
tempo do negócio.

Só negócio aberto pode ser levado, e valem os campos obrigatórios da etapa de destino.

O quadro deixa de mostrar, e de contar na coluna de Perdido, os negócios encerrados com o
motivo "Levado para outro funil": os da troca antiga e os que ainda nascem por automação,
pelo roteador de intenção ou por integração que usa a cópia. Eles continuam guardados, com a
linha do tempo, e abrem pelo link do negócio.

Para integrações: a nova rota `POST /api/v1/leads/{id}/mover-para-outro-funil` (corpo
`pipeline_id` e `stage_id` opcional) faz essa troca. `POST /api/v1/leads/{id}/clone` continua
funcionando como antes.
