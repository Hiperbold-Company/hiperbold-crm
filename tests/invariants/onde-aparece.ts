import { sql } from "./psql-transporte";

/**
 * Em que tabelas de `public` com `organization_id` alguma linha da organização casa com o
 * padrão. Varre o catálogo, e não uma lista: é o que acha o gatilho que regrava, numa
 * tabela que ninguém lembrou, o dado que a anonimização acabou de tirar.
 */
export function ondeAparece(org: string, padrao: string): string[] {
  const saida = sql(`
    create temp table onde_aparece (t text);
    do $$
    declare r record; n int;
    begin
      for r in select c.table_name as t from information_schema.columns c
                 join information_schema.tables b on b.table_schema = c.table_schema and b.table_name = c.table_name
                where c.table_schema = 'public' and c.column_name = 'organization_id' and b.table_type = 'BASE TABLE'
      loop
        execute format('select count(*) from public.%I x where x.organization_id = $1 and x::text ~* $2', r.t)
          into n using '${org}'::uuid, '${padrao}';
        if n > 0 then insert into onde_aparece values (r.t || ':' || n); end if;
      end loop;
    end $$;
    select 'ACHOU=' || t from onde_aparece order by t;`);
  return saida.split("\n").filter((l) => l.startsWith("ACHOU=")).map((l) => l.slice(6));
}
