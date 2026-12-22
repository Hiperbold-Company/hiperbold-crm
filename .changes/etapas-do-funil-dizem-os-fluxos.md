---
impacto: capacidade_nova
secao: adicionado
titulo: A leitura das etapas pela chave de API pode dizer os fluxos de follow-up de cada etapa
---

A ferramenta `crm_list_stages` (conexão por chave de API e agentes) aceita o parâmetro opcional `incluir_fluxos`. Ligado, cada etapa vem com os fluxos de follow-up que ela arma quando recebe um negócio, como já mostra a tela de etapas. Se essa leitura falhar, o campo não vem, para não parecer que a etapa não tem fluxo nenhum. Sem o parâmetro, a resposta é a de sempre.
