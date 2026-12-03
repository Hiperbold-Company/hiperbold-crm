---
impacto: capacidade_nova
secao: adicionado
titulo: Catálogo sincronizado pelo feed da revenda, como módulo opcional desinstalado de fábrica
---

Quem administra o servidor pode instalar, em Módulos, o Catálogo sincronizado por feed. Instalado, a tela de Produtos de cada empresa ganha a seção Catálogo por feed: o gerente cola o endereço do feed (JSON ou CSV) que o sistema de estoque da revenda publica, confere o que vai mudar e sincroniza. A partir daí, a cada 2 horas o servidor busca o feed, cria o produto novo, atualiza preço e estoque do que mudou e desativa o que saiu do feed, sem apagar nenhum produto. Um feed vazio, sem nenhum item reconhecível, ou que desativaria mais da metade dos produtos não desativa nada.

A seção mostra se o catálogo está em dia, a última sincronização e o que ela fez. Quem está abaixo de gerente vê só o domínio do endereço, nunca o caminho com a chave da revenda. Quando a leitura falha três vezes seguidas, abre um aviso na Central, que some sozinho na primeira leitura que der certo. O endereço só é buscado se for público (endereços internos do servidor são recusados), com limite de 8 MB e de 20 segundos.

Sem o módulo instalado, que é o padrão, nada muda: a seção não aparece, a rota responde como inexistente, a tabela da fonte nem é criada e nenhum feed é buscado. Empresa suspensa ou arquivada não tem o feed buscado. Nenhuma ação é pedida a quem opera a instalação.

Porte do oficial (#4179, issue #3587, de @webtecnica).
