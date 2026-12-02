---
impacto: nada_mudou
secao: corrigido
titulo: O custo do produto fica fora do alcance de quem está abaixo de gerente, também fora da tela
---

O custo do produto só aparece para gerente ou administrador. A tela de Produtos e a API já escondiam o custo de quem está abaixo disso, mas um atendente com conhecimento técnico ainda conseguia ler o custo direto do banco, usando a própria sessão no navegador. Agora o próprio banco recusa essa leitura. O gerente continua vendo e editando o custo na tela de Produtos, no cadastro pela API e na importação de planilha, como antes. O ajuste vem com a atualização normal e não exige nenhuma ação.
