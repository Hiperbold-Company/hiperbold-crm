---
impacto: nada_mudou
secao: corrigido
titulo: O catálogo por feed respeita o preço enviado em centavos
---

Nos campos `preco_cents` e `preco em centavos`, o preço entrava multiplicado por 100. Agora ele é lido como centavos, e o valor inválido aparece como erro do item, sem alterar o produto.
