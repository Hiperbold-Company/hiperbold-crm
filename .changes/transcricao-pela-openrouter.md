---
impacto: capacidade_nova
secao: alterado
titulo: A transcrição de áudio pela chave da instalação ficou mais barata
---

Com `OPENROUTER_API_KEY` no `.env` e sem `TRANSCRIPTION_MODEL` nem `TRANSCRIPTION_BASE_URL`,
as notas de voz transcritas pela chave da instalação passam a ser ouvidas pelo
`microsoft/mai-transcribe-2` na OpenRouter (US$ 0,10 por hora), em vez do `whisper-1` da OpenAI
(US$ 0,36 por hora). A `OPENAI_API_KEY`
continua como reserva quando a OpenRouter falha. O modelo pode ser trocado em
`TRANSCRIPTION_OPENROUTER_MODEL`. O desconto na carteira continua por minuto de áudio.

Empresas com chave própria (OpenAI ou ElevenLabs em Provedores de IA) e instalações que já
configuraram `TRANSCRIPTION_*` seguem exatamente como estavam. A transcrição de quem conversa pela
OpenRouter com a própria chave, que parou de funcionar quando o modelo antigo saiu do catálogo
da OpenRouter, voltou a funcionar.
