/** As colunas da 1280 existem no banco que o cliente recebe, e linha antiga nasce sem tropeço. */
import { expect, it } from "vitest";

import { sql } from "./psql-transporte";

it("channel_session_health guarda o tropeço, com zero quedas por padrão", () => {
  const colunas = sql(`
    select string_agg(column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '-'), '|' order by column_name)
      from information_schema.columns
     where table_schema = 'public' and table_name = 'channel_session_health' and column_name like 'episode\\_%';
  `).trim();
  expect(colunas.split("|")).toEqual([
    "episode_drops:integer:NO:0",
    "episode_ended_at:timestamp with time zone:YES:-",
    "episode_item_id:uuid:YES:-",
    "episode_started_at:timestamp with time zone:YES:-",
  ]);
});
