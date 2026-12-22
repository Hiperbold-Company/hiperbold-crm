---
impacto: nada_mudou
secao: corrigido
titulo: A Atividade mostra uma linha só por automação em espera
---

Na aba **Atividade**, uma automação que espera a hora de enviar agora ocupa uma linha só, atualizada a cada nova tentativa. Quando ela finalmente roda, o resultado entra no lugar do "Aguardando", que antes ficava na lista para sempre. As esperas antigas que já estavam na lista continuam lá.

Quando o cliente tem um compromisso marcado, a agenda é consultada de novo a cada hora. Se o compromisso for cancelado, a mensagem que estava esperando volta a sair em até uma hora, respeitando as outras regras de envio.
