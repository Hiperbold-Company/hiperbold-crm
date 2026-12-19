---
impacto: nada_mudou
secao: corrigido
titulo: O monitor não acusa mais o worker parado quando a fila está vazia
---

Com a fila vazia, o worker dormia até 5 minutos e só dava sinal de vida ao acordar, acima do limite de 3 minutos do monitor. Ele aparecia como parado estando saudável. Agora ele acorda pelo menos uma vez por minuto. O atendimento não era afetado, porque uma mensagem nova já acordava a fila na hora. Não é preciso mudar nada para atualizar.
