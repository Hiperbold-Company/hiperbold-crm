---
impacto: nada_mudou
secao: corrigido
titulo: A ligação pelo WhatsApp volta a parear o número
---

O WhatsApp passou a recusar a versão do componente de ligações (WaCalls) que a instalação usava: ao parear o número para ligações, o QR não chegava e a sessão ficava em "conectando" para sempre. A imagem padrão agora é uma versão mantida do mesmo componente, com a biblioteca do WhatsApp atualizada. Só afeta instalações que ligaram o perfil de voz (`COMPOSE_PROFILES=voz`); as demais não sobem esse componente e não percebem diferença. Quem usa o padrão recebe a imagem nova na próxima atualização, sem fazer nada.

Quem sobrescreveu `WACALLS_IMAGE` no `.env` continua na imagem que escolheu: troque para `ghcr.io/desklabs-opensource/wacalls@sha256:03f9e47fadc1afa909f512bbdda0fa4091d4646310f9a76ce3c752f05eafd1ff`, ou apague a linha para voltar ao padrão.
