---
impacto: capacidade_nova
secao: adicionado
titulo: A demanda respondida fecha sozinha depois de 24 h
---

A demanda da conversa fecha sozinha como resolvida quando a equipe respondeu e o cliente ficou 24 h sem escrever. Conta como resposta da equipe a mensagem enviada por uma pessoa ou por um agente de IA; campanha, automação, aviso do sistema e mensagem enviada por outro sistema pela API não contam. A demanda não fecha se a equipe marcou um próximo passo com data futura, nem quando a última resposta foi da IA e a conversa espera uma pessoa. Se o cliente escrever depois, uma demanda nova é aberta, como já acontecia. O fechamento à mão, com qualquer desfecho, continua disponível, e o registro na linha do tempo diz que o fechamento foi automático. A atualização aplica uma migration no banco e agenda a verificação de hora em hora; não é preciso mudar nada à mão.
