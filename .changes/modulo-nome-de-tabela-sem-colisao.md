---
impacto: nada_mudou
secao: corrigido
titulo: Dois módulos de dados não dividem mais a mesma tabela
---

Um módulo de dados cria as suas tabelas com o nome do publicador, do módulo e do objeto, e o hífen vira sublinhado. Por isso dois módulos diferentes, como `acme` com `crm-vendas` e `acme-crm` com `vendas`, chegavam ao mesmo nome de tabela, e o segundo passava a ler e gravar os dados do primeiro. Agora a instalação do segundo é recusada com o código `modulo_nome_de_tabela_em_uso`, e a tabela do primeiro fica como estava. Atualizar um módulo já instalado continua igual, e nenhuma tabela existente muda de nome.
