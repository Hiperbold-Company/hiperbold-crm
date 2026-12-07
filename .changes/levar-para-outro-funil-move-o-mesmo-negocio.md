---
impacto: capacidade_nova
secao: alterado
titulo: Levar para outro funil move o mesmo negócio, sem criar cópia
---

Levar um negócio para outro funil — pelo card do quadro, pela seleção em lote, pelo
painel da conversa no Inbox, pela automação "Criar ou mover negócio" ou pelo roteador de
intenção da IA — agora move o próprio negócio para o funil escolhido, com o
histórico, os campos e as conversas, do mesmo jeito que o bloco "Mover negócio" das
automações já fazia. Antes, o sistema criava uma cópia no funil de destino e encerrava o
original como perdido, com o motivo "Levado para outro funil". A troca aparece na linha do
tempo do negócio.

Só negócio aberto pode ser levado, e valem os campos obrigatórios da etapa de destino. Quando
a automação ou o roteador não conseguem levar o negócio, ele fica onde estava: a automação
mostra o motivo na aba Atividade e o roteador abre um aviso na Central. Automações que
dependiam do "negócio criado" da cópia passam a receber a troca de etapa do mesmo negócio.

O motivo de perda "Levado para outro funil" é reservado à troca de funil: ele não pode mais
ser escolhido ao perder um negócio, nem pela API.

O quadro deixa de mostrar, e de contar na coluna de Perdido, os negócios encerrados com o
motivo "Levado para outro funil": os da troca antiga e os que ainda nascem por integração
que usa a cópia. Eles continuam guardados, com a
linha do tempo, e abrem pelo link do negócio.

`POST /api/v1/leads/{id}/clone` continua funcionando como antes.
