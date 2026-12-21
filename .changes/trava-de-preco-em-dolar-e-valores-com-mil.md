---
impacto: nada_mudou
secao: corrigido
titulo: A trava de preço entende "R$ 2k", "R$ 5 mil" e valores em dólar
---

A trava que impede o agente de oferecer preço abaixo do mínimo lia "R$ 2k" como R$ 2 e "R$ 5 mil" como R$ 5, e barrava mensagens corretas. Agora ela lê o valor inteiro.

Nas empresas que usam dólar como moeda, a trava também passa a conferir os preços escritos em dólar, como "$39" e "US$ 39". Nas empresas em real, nada muda nos valores em dólar.
