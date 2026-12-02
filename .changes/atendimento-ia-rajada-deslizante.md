---
impacto: nada_mudou
secao: corrigido
titulo: Mensagens seguidas do mesmo contato viram uma resposta só da IA
---

Quando o cliente escreve em várias bolhas seguidas, o jeito normal de digitar no WhatsApp, o CRM já juntava as mensagens numa resposta só, mas a janela dessa junção era fixa: nascia com a primeira mensagem e não andava mais. Bolhas com 10 a 20 segundos de intervalo caíam fora dela, e a IA respondia uma vez para cada bolha. Agora a janela anda a cada mensagem nova do mesmo contato, até um teto de 45 segundos contados da primeira mensagem (variável `INBOUND_BURST_MAX_MS` do worker; `0` volta ao comportamento antigo). Quem escreve sem parar recebe uma resposta por rajada, e quem mandou uma mensagem só recebe a resposta no mesmo tempo de antes. Não é preciso mudar nada para atualizar.
