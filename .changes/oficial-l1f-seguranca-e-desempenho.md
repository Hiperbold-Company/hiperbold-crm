---
impacto: nada_mudou
secao: corrigido
titulo: Contagens do Inbox mais leves e correções de segurança e de envio
---

As contagens das abas do Inbox (Fila, Automático, Minhas, Todas, Fechadas e Arquivadas) passam a sair de uma leitura só do banco, em vez de seis, e continuam respeitando o que cada atendente pode ver. Com uma etiqueta escolhida, a contagem segue como antes. A atualização aplica uma migration no banco; não é preciso mudar nada à mão.

Também entram correções vindas do projeto oficial: a verificação automática de isolamento entre empresas passou a cobrir mais caminhos do código, e algumas consultas ganharam o filtro da empresa como reforço (#5888); endereços IPv6 que escondem um IPv4 interno são recusados nos envios para fora (#5845); um limite por hora devolve o aviso na hora, em vez de deixar o botão esperando (#5776); a loja Nuvemshop com resposta de erro vazia não é mais lida como sucesso (#5705); a validade da proposta é contada em dias do calendário da empresa (#5697); o follow-up de silêncio não fala por cima de uma resposta da equipe recém-enviada (#5883); imagem enviada sem o tipo informado pelo navegador é reconhecida pela extensão (#5880); e o padrão do WhatsApp por QR Code no compose passa para o WAHA 2026.11.1, que volta a receber mensagens (#5796).
