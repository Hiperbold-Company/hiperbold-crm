---
impacto: capacidade_nova
secao: adicionado
titulo: Mais leituras pela chave de API
---

Uma chave de API com permissão de leitura agora também consegue ler os setores de atendimento, a lista de pessoas para quem uma conversa pode ser transferida, o catálogo de produtos e as etiquetas sugeridas de contatos e de conversas. Cada leitura respeita o mesmo papel mínimo que a tela exige e mostra só os dados da empresa dona da chave. As etiquetas somam dados de negócios e conversas: numa empresa em que cada atendente vê só os próprios registros, elas exigem uma chave de gerente ou acima. Criar setor ou produto continua só pela tela. O custo dos produtos só aparece para chave ou pessoa de gerente para cima. As leituras pela chave, estas e as que já existiam (lista de contatos, tipos de atendimento e prospecção; a foto do contato segue no limite dela), têm limite próprio de 300 chamadas por minuto por chave e 1.500 por empresa, separado do limite do servidor MCP; quem passa dele recebe o código 429 com o tempo para tentar de novo. Três leituras mais pesadas (etiquetas sugeridas de contatos e de conversas, e a lista de pessoas para transferência) têm um limite menor: 60 chamadas por minuto por chave e 600 por empresa.
