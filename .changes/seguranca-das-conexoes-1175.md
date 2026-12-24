---
impacto: nada_mudou
secao: corrigido
titulo: Conexões mais protegidas com o banco, nos arquivos recebidos e nos avisos de outros sistemas
---

A conexão com o banco na nuvem do Supabase agora vai sempre criptografada. Banco próprio, local ou de outro provedor conecta como antes, e quem já escolheu o modo de criptografia no endereço do banco continua com a escolha.

Ao baixar uma foto, um áudio, um vídeo ou um documento recebido, o sistema confere cada redirecionamento, não manda a chave da conexão para outro servidor, nem quando o endereço do arquivo vem adulterado, e limita tamanho e tempo. Todas as chamadas ao WAHA (QR Code, código de pareamento, envio, reenvio, gestão das conexões e verificação de saúde) seguem a mesma regra da chave; quem redireciona de http para https no mesmo endereço continua funcionando.

A foto de produto no PDF da proposta segue a mesma regra: foto que não é JPG ou PNG, ou que passa de 5 MB, sai como item sem foto, e a proposta é enviada normalmente.

Avisos recebidos de outros sistemas têm tamanho máximo: 9 MB no WhatsApp, 5 MB no canal da instalação, 4 MB no Instagram e no Messenger e 1 MB em lojas e cobrança. Não é preciso mudar nada para atualizar.
