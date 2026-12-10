---
impacto: nada_mudou
secao: corrigido
titulo: fbp, fbc e ids de anúncio enviados pela captação agora preenchem o campo do funil
---

Quando um formulário mandava `fbp`, `fbc`, `ad_id`, `adset_id` ou `campaign_id` pelo "Receber dados" e o funil tinha um campo com essa chave, o campo ficava vazio. O valor chegava, mas ficava só na origem do negócio. Agora ele é copiado para o campo, como já acontecia com `utm_*`, `gclid` e `fbclid`, e esses campos aparecem no bloco Rastreamento da ficha. Negócios que já entraram não são preenchidos de novo. Não é preciso mudar nada para atualizar.
