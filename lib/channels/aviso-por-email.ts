/**
 * O aviso de conexão caída que sai do navegador.
 *
 * ─── O buraco que isto fecha ────────────────────────────────────────────────
 *
 * O CRM já tinha DOIS lugares onde a queda aparece: o item na Central
 * (`agent_inbox_items`) e a faixa vermelha do topo. Os dois exigem alguém com o
 * produto ABERTO. A queda que dói é a outra: 19h, time fora, número parado a
 * noite inteira, e a descoberta acontece pelo cliente reclamando no dia
 * seguinte. Esse é o caso que só o e-mail alcança.
 *
 * ─── Quem recebe ────────────────────────────────────────────────────────────
 *
 * Os `admin` da organização, que são exatamente quem a faixa deixa clicar em
 * "Ver conexões" (`ConexaoCaidaBanner`). Avisar quem não pode reconectar
 * transforma o alarme em ruído — e ruído ensina a ignorar alarme.
 *
 * E a DONA da conexão (`channel_sessions.owner_user_id`), quando tem vínculo
 * ativo na organização: é ela quem reconecta o próprio número por "Minha
 * conexão". Ela recebe um e-mail SEPARADO (texto próprio, sem o endereço dos
 * admins), e quem é dona e admin ao mesmo tempo recebe um só.
 *
 * ─── O que este módulo NUNCA faz ────────────────────────────────────────────
 *
 * Lançar. Ele é chamado de dentro do vigia de saúde, que roda de 5 em 5 minutos
 * para TODAS as sessões de TODOS os tenants: uma exceção aqui derrubaria a
 * rodada e deixaria as outras conexões sem vigia — trocando um aviso perdido
 * por vigilância nenhuma. Toda falha vira log e um desfecho nomeado.
 *
 * O dedup e a espera não moram aqui: quem chama é `lib/channels/health.ts`. A
 * Central avisa quando o episódio abre (`escalated_status`); o e-mail de queda
 * só sai quando a conexão segue fora por `ESPERA_PARA_EMAIL_DE_QUEDA_MS` (30
 * min), uma vez por queda, e o de volta só sai se o de queda saiu.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { marcaDaSaida } from "@/lib/branding/saida";
import { sendEmail } from "@/lib/email/roteador";
import { roleAtLeast } from "@/lib/auth/types";
import {
  buildConexaoCaidaDonaEmail,
  buildConexaoCaidaEmail,
  buildConexaoVoltouDonaEmail,
  buildConexaoVoltouEmail,
} from "@/lib/email/templates/conexao-caida";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

/** Teto de destinatários por aviso. Organização grande não vira disparo em massa. */
const TETO = 10;

export type DesfechoDoAviso =
  | "enviado"
  | "sem_destinatario"
  | "email_nao_configurado"
  | "falhou";

export interface EventoDeConexao {
  tipo: "caiu" | "voltou";
  /** O MESMO título do item da Central — duas redações divergiriam. */
  titulo?: string;
  corpo?: string | null;
}

/**
 * Os e-mails dos `admin` ativos da organização.
 *
 * O endereço mora no GoTrue, não numa tabela nossa: `user_organizations` só
 * guarda o vínculo. É o mesmo caminho que `app/api/v1/team/route.ts` já usa.
 *
 * `leituraFalhou` separa "não há admin com e-mail" de "não consegui ler": só a
 * primeira é definitiva, e a segunda pede nova tentativa.
 */
async function destinatarios(
  admin: SupabaseClient,
  organizationId: string,
): Promise<{ emails: string[]; leituraFalhou: boolean }> {
  const { data, error } = await admin
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", organizationId)
    .eq("role", "admin")
    .is("revoked_at", null)
    .limit(TETO);
  if (error || !data) return { emails: [], leituraFalhou: true };

  let leituraFalhou = false;
  const emails: string[] = [];
  for (const linha of data as { user_id: string }[]) {
    const { data: u, error: erroDoUsuario } = await admin.auth.admin.getUserById(linha.user_id);
    if (erroDoUsuario) leituraFalhou = true;
    const email = u?.user?.email?.trim();
    if (email) emails.push(email);
  }
  return { emails: [...new Set(emails)], leituraFalhou };
}

async function nomeDaOrganizacao(admin: SupabaseClient, organizationId: string): Promise<string> {
  const { data } = await admin
    .from("organizations")
    .select("display_name")
    .eq("id", organizationId)
    .maybeSingle();
  return ((data as { display_name: string | null } | null)?.display_name ?? "").trim() || "sua organização";
}

/**
 * A dona da conexão, se houver e se o vínculo dela com ESTA organização estiver
 * ativo. Tudo filtrado por `organization_id`: o cliente é o de serviço.
 */
async function donaDaConexao(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
): Promise<{ email: string; podeReconectar: boolean } | null> {
  const { data: sessao } = await admin
    .from("channel_sessions")
    .select("owner_user_id")
    .eq("organization_id", organizationId)
    .eq("id", channelSessionId)
    .maybeSingle();
  const donaId = (sessao as { owner_user_id?: string | null } | null)?.owner_user_id;
  if (!donaId) return null;

  const { data: vinculo } = await admin
    .from("user_organizations")
    .select("role")
    .eq("organization_id", organizationId)
    .eq("user_id", donaId)
    .is("revoked_at", null)
    .maybeSingle();
  const role = (vinculo as { role?: string | null } | null)?.role;
  if (!role) return null;

  const { data: u } = await admin.auth.admin.getUserById(donaId);
  const email = u?.user?.email?.trim();
  if (!email) return null;
  // Leitor não reconecta (as rotas de "Minha conexão" recusam abaixo de `agent`).
  return { email, podeReconectar: roleAtLeast(role, "agent") };
}

type Envio = DesfechoDoAviso | "nao_enviado";

async function enviar(
  organizationId: string,
  args: Parameters<typeof sendEmail>[0],
): Promise<Envio> {
  try {
    const r = await sendEmail(args);
    if (r.ok) return "enviado";
    // `not_configured` é o estado NORMAL de quem instalou sem e-mail: não é
    // erro de operação e não merece log de erro a cada queda.
    if (r.error === "not_configured") return "email_nao_configurado";
    logger.warn("[conexao] aviso por e-mail não saiu", {
      organizationId,
      motivo: r.error,
      detail: r.details,
    });
    return "falhou";
  } catch (err) {
    logger.warn("[conexao] aviso por e-mail falhou", {
      organizationId,
      detail: err instanceof Error ? err.message : String(err),
    });
    return "falhou";
  }
}

export async function avisarConexaoPorEmail(
  admin: SupabaseClient,
  input: {
    organizationId: string;
    /** A conexão que caiu/voltou: é por ela que se acha a dona. Sem ela, só os admins. */
    channelSessionId?: string;
    apelido: string;
    evento: EventoDeConexao;
  },
): Promise<DesfechoDoAviso> {
  try {
    const [{ emails: admins, leituraFalhou }, dona] = await Promise.all([
      destinatarios(admin, input.organizationId),
      input.channelSessionId
        ? donaDaConexao(admin, input.organizationId, input.channelSessionId).catch((err) => {
            logger.warn("[conexao] leitura da dona falhou; só os admins são avisados", {
              organizationId: input.organizationId,
              detail: err instanceof Error ? err.message : String(err),
            });
            return null;
          })
        : Promise.resolve(null),
    ]);
    // Dona que também é admin já está em `admins`: um e-mail só, o dos admins.
    const donaAvisavel =
      dona && !admins.some((e) => e.toLowerCase() === dona.email.toLowerCase()) ? dona : null;
    if (admins.length === 0 && !donaAvisavel) return leituraFalhou ? "falhou" : "sem_destinatario";

    const [marca, orgName] = await Promise.all([
      marcaDaSaida(input.organizationId),
      nomeDaOrganizacao(admin, input.organizationId),
    ]);
    const base = env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
    const tags = [{ name: "tipo", value: `conexao_${input.evento.tipo}` }];
    const caiu = input.evento.tipo === "caiu";

    const desfechos: Envio[] = [];

    if (admins.length > 0) {
      const conexoesUrl = `${base}/app/connections`;
      const email = caiu
        ? buildConexaoCaidaEmail({
            apelido: input.apelido,
            orgName,
            titulo: input.evento.titulo ?? `WhatsApp "${input.apelido}" está desconectado`,
            corpo: input.evento.corpo ?? null,
            conexoesUrl,
            marca,
          })
        : buildConexaoVoltouEmail({ apelido: input.apelido, orgName, conexoesUrl, marca });
      desfechos.push(
        await enviar(input.organizationId, {
          to: admins,
          subject: email.subject,
          html: email.html,
          text: email.text,
          fromName: marca.nome,
          tags,
        }),
      );
    }

    if (donaAvisavel) {
      const minhaConexaoUrl = caiu && input.channelSessionId
        ? `${base}/app/minha-conexao?reconectar=${encodeURIComponent(input.channelSessionId)}`
        : `${base}/app/minha-conexao`;
      const email = caiu
        ? buildConexaoCaidaDonaEmail({
            apelido: input.apelido,
            orgName,
            minhaConexaoUrl,
            podeReconectar: donaAvisavel.podeReconectar,
            marca,
          })
        : buildConexaoVoltouDonaEmail({ apelido: input.apelido, orgName, minhaConexaoUrl, marca });
      desfechos.push(
        await enviar(input.organizationId, {
          to: donaAvisavel.email,
          subject: email.subject,
          html: email.html,
          text: email.text,
          fromName: marca.nome,
          tags,
        }),
      );
    }

    if (desfechos.includes("enviado")) return "enviado";
    if (desfechos.includes("falhou")) return "falhou";
    return "email_nao_configurado";
  } catch (err) {
    logger.warn("[conexao] aviso por e-mail falhou", {
      organizationId: input.organizationId,
      detail: err instanceof Error ? err.message : String(err),
    });
    return "falhou";
  }
}
