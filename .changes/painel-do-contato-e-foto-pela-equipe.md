---
impacto: capacidade_nova
secao: adicionado
titulo: Painel do contato em abas, anotações no negócio e foto do contato enviada pela equipe
---

O painel do contato na conversa ficou organizado em quatro abas, com o topo fixo e o negócio ativo em destaque (oficial #5792). A lista de conversas mostra primeiro a etiqueta com cor (oficial #5820, parcial: a etiqueta da conversa continua fora da lateral, por decisão do produto). As anotações sobre o cliente aparecem no topo do negócio (oficial #5760).

A equipe pode enviar a foto de perfil do contato pela ficha, em PNG ou JPG de até 2 MB, e trocar ou remover depois (oficial #5751). A foto enviada recebe o selo "Enviada pela equipe" e não é substituída pela foto do WhatsApp na atualização automática; remover volta a usar a do WhatsApp. O servidor confere o tipo pelo conteúdo do arquivo e recusa SVG. Na anonimização (LGPD), a foto agora sai sempre, também pelo botão "Anonimizar" da ficha, que antes a deixava guardada; no pedido de acesso do titular, o pacote informa que há foto, de onde veio e quando mudou.

Quando a leitura do painel do contato falha por lentidão da API, o painel mantém o que já tinha lido daquele contato e avisa no topo que os dados são da leitura anterior, com um botão para tentar de novo, em vez de esvaziar todas as seções (oficial #5691).

A atualização aplica uma migration no banco (1238); não é preciso mudar nada à mão.
