---
impacto: exige_acao
secao: alterado
titulo: Leituras pela chave de API que já existiam passam a ter limite por minuto
---

A lista de contatos, os tipos de atendimento e a prospecção, quando lidos por chave de API, passam a contar no mesmo limite de chamadas por minuto do servidor MCP (por chave e por empresa, conforme o plano). Antes essas leituras não tinham limite. Quem passa do limite recebe o código 429 com o tempo para tentar de novo.

## Requer atenção

Antes de atualizar, confira as integrações que leem contatos pela chave de API (n8n, planilhas, sistemas próprios). Uma integração que pagina a lista de contatos acima de 60 chamadas por minuto com a mesma chave, ou acima do limite do plano da empresa, passa a receber 429 e precisa esperar o tempo indicado no cabeçalho `Retry-After` antes de continuar.
