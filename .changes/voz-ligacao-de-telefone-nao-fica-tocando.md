---
impacto: nada_mudou
secao: corrigido
titulo: Ligação de telefone que cai ou é recusada não fica mais "tocando" na tela
---

Quando uma ligação pelo número de telefone (SIP) caía antes de o agente de voz atender, ela ficava registrada como "tocando" para sempre, e o aviso de ligação chegando voltava a cada carregamento da tela. Agora a ligação é encerrada assim que o canal some, e uma rotina encerra a cada 5 minutos qualquer ligação que ficou presa tocando por mais de 5 minutos (ligação em andamento não é tocada). O botão de recusar do aviso também passa a funcionar em ligações de telefone: a ligação recusada é encerrada de verdade, a IA não atende, e se a recusa falhar a tela mostra o motivo. Só afeta instalações com telefonia ligada; nas demais a rotina nem consulta o banco.
