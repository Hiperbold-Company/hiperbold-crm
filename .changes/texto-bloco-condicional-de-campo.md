---
impacto: capacidade_nova
secao: adicionado
titulo: A linha da mensagem some quando o campo está vazio
---

No texto da automação (inclusive o e-mail enviado por ela), do follow-up e da mensagem de campanha agora vale o bloco `{{#campo}}...{{/campo}}`: o trecho entre a abertura e o fechamento só sai quando o campo tem valor. Se o bloco era a linha inteira, a linha some junto, e o cliente para de receber o rótulo sozinho, como `🔢 Apólice:` sem nada depois. Exemplo: `{{#seguro_apolice}}🔢 Apólice: {{seguro_apolice}}{{/seguro_apolice}}`.

Na campanha a linha continua na prévia com a variável visível, e a pessoa sem o dado segue fora do envio, como já era, para você ver o que falta preencher.

Nada muda para quem não usa o bloco: texto sem `{{#` sai exatamente como hoje, e nenhuma automação já publicada precisa ser reeditada.
