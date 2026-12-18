-- manifest: webhook_sources.confirms_contact_identity (boolean, padrão false): opção da fonte "Esta integração confirma a identidade do contato"; só com ela ligada e envio assinado (HMAC) o recadastro troca o e-mail principal do contato
--
-- A fonte guarda as opções em colunas booleanas (authorize_ai_on_capture, update_existing_lead_on_capture,
-- reuse_open_lead_on_capture, exige_carimbo); não há jsonb de configurações nela, e esta segue as irmãs.
-- Idempotente: add column if not exists.

alter table public.webhook_sources
  add column if not exists confirms_contact_identity boolean not null default false;

comment on column public.webhook_sources.confirms_contact_identity is
  'Opção da fonte (decisão do dono do produto, 18/12/2026), DESLIGADA por padrão: "Esta integração confirma a identidade do contato". Ligada, quando quem já é contato se cadastra de novo por esta fonte com outro e-mail num envio assinado (HMAC), o e-mail novo vira o principal e o anterior vai para o payload da atividade lead_reregistered. Desligada, o e-mail novo fica só no payload (email_recebido). Só liga em fonte com assinatura, como as opções irmãs. O nome do contato nunca é trocado.';
