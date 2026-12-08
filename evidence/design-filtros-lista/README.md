# Evidências — evidence/design-filtros-lista

Pipeline › Lista: a linha de filtros era espremida até 8px com o v2 a partir de 1024px (overflow-x: auto zera o min-height do item flex numa tela de altura fixa). flex-shrink: 0 a mantém em 46px, conteúdo inteiro (scrollHeight = clientHeight). v2 desligado e 375px já estavam inteiros.

Capturas (largura × tema no nome quando houver):

- [antes-v2-1280-claro.png](antes-v2-1280-claro.png)
- [depois-v2-1280-claro.png](depois-v2-1280-claro.png)
- [depois-v2-1280-escuro.png](depois-v2-1280-escuro.png)
- [depois-v2-375-claro.png](depois-v2-375-claro.png)
- [v1-1280-claro-sem-mudanca.png](v1-1280-claro-sem-mudanca.png)
