---
impacto: capacidade_nova
secao: adicionado
titulo: Agendar campanha e enviar um teste para mim
---

No detalhe da campanha pronta para iniciar, o botão "Agendar" escolhe a data e o horário (no fuso da empresa, com pelo menos 15 minutos de antecedência), e a campanha agendada mostra "Agendada para" com a data e o horário (com o ano quando não é o ano corrente). O novo botão "Enviar um teste para mim" manda a mensagem da campanha para o WhatsApp cadastrado de quem clicou, pelo mesmo número da campanha, sem criar contato nem conversa, e mostra o número mascarado. Há um limite de testes por pessoa (por campanha e por hora), contado em janela fixa; passando dele, a tela avisa para esperar antes do próximo. Quem agenda pela API precisa dar pelo menos 15 minutos de antecedência, e o `Idempotency-Key` do POST de campanha, quando mandado, precisa ser um UUID. Não há migration e não é preciso mudar nada à mão.
