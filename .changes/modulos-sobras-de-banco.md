---
impacto: nada_mudou
secao: corrigido
titulo: Instalar o Financeiro e um módulo de dados não trava mais tabelas do núcleo
---

A primeira instalação do Financeiro não bloqueia mais o caixa (`financial_entries`) enquanto liga os lançamentos à comanda, e instalar um módulo de dados de terceiro deixa de bloquear as tabelas do CRM: a proteção é aplicada só às tabelas do próprio módulo. As tabelas de Honorários, do Financeiro e do catálogo de produtos também deixam de conceder à sessão do navegador os privilégios de referência e de gatilho que o Supabase dá por padrão, e que o CRM não usa. Nada muda na tela nem no que cada pessoa pode ver ou editar.
