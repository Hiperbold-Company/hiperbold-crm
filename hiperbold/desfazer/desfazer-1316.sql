\set ON_ERROR_STOP on
-- Desfaz a 1316. Com o código novo no ar, a Central volta a mostrar à equipe inteira os avisos sem destinatário.
drop policy if exists agent_inbox_items_segue_o_que_aponta on public.agent_inbox_items;
drop function if exists public.fn_quem_alcanca_o_aviso(uuid, uuid, uuid[]);
drop function if exists public.fn_aviso_aponta_para_algo_que_existe(uuid, text, uuid);
notify pgrst, 'reload schema';
