---
impacto: capacidade_nova
secao: adicionado
titulo: Na conversa e na ficha do contato, "Buscar dados da empresa" traz site, redes, telefone e um resumo do que a empresa faz
---

Um clique em "Buscar dados da empresa", na lateral da conversa ou na ficha do contato, procura a empresa pelo domínio do e-mail corporativo ou pelo campo Empresa e mostra o bloco "Sobre a empresa": site, redes sociais, telefone e um resumo curto (o que faz, setor e cidade) escrito pela IA a partir do site público. Quando nada é encontrado, a tela diz isso, e a tentativa fica registrada.

Só dado de empresa sai do CRM: o domínio do e-mail e o texto do campo Empresa. Nome, e-mail inteiro, telefone e endereço da pessoa nunca vão para a busca, e campo marcado como restrito também não. O mesmo contato só é buscado de novo depois de 7 dias (gerente pode forçar). Há teto de buscas por pessoa e por organização a cada hora e por dia, e a tela mostra em quantos minutos dá para tentar de novo. O resumo conta no consumo de IA da organização.

LGPD: a exportação de dados do titular passa a incluir o enriquecimento, e a anonimização do contato o apaga. A atualização cria a tabela `contact_enrichments`, sem pedir nenhuma ação.
