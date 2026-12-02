---
impacto: exige_acao
secao: alterado
titulo: Leituras pela chave de API que já existiam passam a ter limite por minuto
---

A lista de contatos, os tipos de atendimento e a prospecção, quando lidos por chave de API, passam a ter limite próprio de 300 chamadas por minuto por chave e 1.500 por empresa, separado do limite do servidor MCP. Antes essas leituras não tinham limite. Quem passa do limite recebe o código 429 com o tempo para tentar de novo.

## Requer atenção

Antes de atualizar, confira as integrações que leem contatos pela chave de API (n8n, planilhas, sistemas próprios). Uma integração que pagina a lista de contatos acima de 300 chamadas por minuto com a mesma chave, ou acima de 1.500 por minuto somando as chaves da empresa, passa a receber 429 e precisa esperar o tempo indicado no cabeçalho `Retry-After` antes de continuar.
