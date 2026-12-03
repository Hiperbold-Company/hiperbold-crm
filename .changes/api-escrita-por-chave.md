---
impacto: capacidade_nova
secao: adicionado
titulo: Etiquetas de conversa e produtos pela chave de API
---

Uma chave de API com permissão de escrita agora consegue colocar e tirar etiquetas de uma conversa (chave de atendente ou acima) e cadastrar e alterar produtos do catálogo (chave de gerente ou acima). Pela chave, a conversa só aceita mudança de etiquetas: assumir, encerrar ou arquivar o atendimento continua só pela tela. As etiquetas são enviadas como a lista completa, como já acontecia com as etiquetas de contato, que a chave de atendente já conseguia alterar. Numa empresa em que cada atendente vê só os próprios registros, mexer em etiquetas de conversa ou de contato pela chave exige uma chave de gerente ou acima. Excluir produto, importar planilha e enviar fotos de produto continuam só pela tela. O cadastro de produto pela chave aceita o cabeçalho `Idempotency-Key`, para que um reenvio não crie o produto duas vezes. Marcar e remarcar compromisso na agenda pela chave já funcionava e continua igual; o registro de auditoria dessas ações agora mostra a chave que agiu. Cada escrita mexe só nos dados da empresa dona da chave, fica no registro de auditoria em nome da chave e conta no limite de escrita da chave: quem passa dele recebe o código 429 com o tempo para tentar de novo.
