/**
 * SQLSTATE do gatilho `fn_contato_com_negocio_aberto_nao_sai` (migration 1019). Código próprio
 * (classe `HB`, do fork) para quem chama distinguir esta recusa das outras e responder 409.
 */
export const ERRCODE_CONTATO_COM_NEGOCIO_ABERTO = "HB409";

/**
 * Mensagem do gatilho `fn_contato_com_fichas_unidas_nao_sai` (migration 1310), que recusa com o
 * mesmo `HB409` a exclusão da ficha que reúne outras da mesma pessoa.
 */
export const MENSAGEM_CONTATO_COM_FICHAS_UNIDAS = "contato_com_fichas_unidas";

/**
 * Os vínculos `on delete restrict` que apontam para `contacts` e que a exclusão
 * NÃO apaga de propósito — a lista que a lixeira de uma linha
 * (`deleteContactHandler`) e a exclusão em lote consultam ANTES do primeiro DELETE.
 *
 * O histórico completo da decisão (medido em `supabase/baseline.sql`, issue #752)
 * está no comentário de `deleteContactHandler` em `app/api/v1/contacts/_handler.ts`.
 * Tabela nova com RESTRICT para `contacts` entra aqui como uma linha, e vale para as
 * duas portas de uma vez.
 *
 * A entrada de `crm_leads` NÃO é FK RESTRICT (a FK é `ON DELETE SET NULL`): é regra de negócio,
 * porque negócio em aberto sem contato é negócio sem lead. O `filtro` restringe a contagem às
 * linhas que barram (`status = 'open'`); negócio ganho/perdido não barra. Vale nas duas portas.
 * Quem barra de verdade é o gatilho `trg_contato_com_negocio_aberto_nao_sai` (migration 1019); esta
 * lista é a pré-checagem que diz o motivo antes de apagar.
 *
 * A entrada de `contacts` são as fichas que uma fusão uniu a esta (`is_merged_into`, `ON DELETE SET
 * NULL`): excluir a principal as soltaria com os dados da pessoa. O caminho é anonimizar, e a unida
 * que já foi anonimizada não barra.
 *
 * `coluna`: a que aponta para o contato, quando não é `contact_id`.
 *
 * `contarSemRls`: a lixeira de uma linha conta esta tabela pelo cliente de servidor (filtrado pela
 * organização da sessão), não pelo do usuário. A RLS de `crm_leads` (`fn_can_view_lead`) esconde do
 * `agent` o negócio de outro dono; contado pelo cliente dele, o negócio do colega daria 0 e a tela
 * diria que a ficha pode sair.
 */
export const VINCULOS_RESTRICT_NAO_APAGADOS: ReadonlyArray<{
  tabela: string;
  rotulo: string;
  coluna?: string;
  filtro?: { coluna: string; valor: string };
  contarSemRls?: boolean;
}> = [
  { tabela: "calendar_appointments", rotulo: "compromisso(s) na agenda" },
  {
    tabela: "crm_leads",
    rotulo: "negócio(s) em aberto",
    filtro: { coluna: "status", valor: "open" },
    contarSemRls: true,
  },
  {
    tabela: "contacts",
    coluna: "is_merged_into",
    rotulo: "ficha(s) unida(s) a este contato",
    filtro: { coluna: "is_anonymized", valor: "false" },
    contarSemRls: true,
  },
];
