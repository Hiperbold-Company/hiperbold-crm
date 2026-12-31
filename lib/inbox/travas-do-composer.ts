/**
 * AS TRAVAS DO CAMPO DE MENSAGEM — uma conta só, para toda tela que responde.
 *
 * O `Composer` não decide sozinho quando pode enviar: quem o monta entrega os
 * motivos (contato bloqueado, janela de 24h, perfil sem permissão, conexão de
 * outra pessoa, "assumir antes de responder"). A conta morava dentro do
 * `InboxLayout`; com a conversa aberta também por cima do funil, a cópia
 * divergiria, e o funil deixaria sair o que o Chat barra.
 *
 * Isto é a tela. Quem barra de verdade segue sendo o servidor, no envio.
 */
import { estadoDaJanela } from "@/lib/channels/janela";
import { composerBloqueadoAteAssumir } from "@/lib/inbox/bloqueio-ate-assumir";
import { motivoDaJanelaFechada, motivoDoContato } from "@/lib/inbox/motivo-do-envio-bloqueado";

/** O recorte da conversa que as travas leem. */
export interface ConversaDasTravas {
  status?: string | null;
  assigned_to_user_id?: string | null;
  last_inbound_at?: string | null;
  contacts?: Parameters<typeof motivoDoContato>[0];
  channel_sessions?: { provider?: string | null } | null;
}

export interface ContextoDasTravas {
  /** O relógio da janela de 24h; quem monta o atualiza. */
  agora: Date;
  t: (texto: string) => string;
  usuarioId: string | null;
  suporteSomenteLeitura: boolean;
  /** Permissão `chat.responder` do perfil. */
  podeResponder: boolean;
  /** O motivo do modo "só a conexão própria" (`useBloqueioPelaConexao`). */
  bloqueioPelaConexao: string | null;
  /** `interface_settings.bloquearAteAssumir` da organização. */
  bloquearAteAssumir: boolean;
  participaDoAtendimento: boolean;
  /** `activeOrg.recebe_atendimento`: `false` responde sem assumir. */
  recebeAtendimento?: boolean;
}

export function travasDoComposer(conversa: ConversaDasTravas | null | undefined, ctx: ContextoDasTravas) {
  const provider = conversa?.channel_sessions?.provider ?? null;
  const motivoDaJanela = motivoDaJanelaFechada(
    estadoDaJanela(provider, conversa?.last_inbound_at ?? null, ctx.agora),
    provider,
    ctx.t,
  );
  // Quem não pode responder continua lendo e anotando: barra só a RESPOSTA,
  // pelo mesmo caminho da janela fechada, que deixa a nota interna livre.
  const semPermissao = ctx.podeResponder
    ? null
    : ctx.t("Seu perfil não responde conversas nesta organização. Notas internas continuam liberadas.");
  return {
    motivoDaJanela,
    semPermissao,
    blockedReason: ctx.suporteSomenteLeitura
      ? "Acompanhamento somente leitura"
      : motivoDoContato(conversa?.contacts, ctx.t),
    janelaFechada: motivoDaJanela ?? semPermissao ?? ctx.bloqueioPelaConexao,
    janelaSoDe24h: !!motivoDaJanela && !semPermissao && !ctx.bloqueioPelaConexao,
    disabled: conversa?.status === "closed",
    aguardandoAssumir: composerBloqueadoAteAssumir({
      ligada: ctx.bloquearAteAssumir,
      donoDaConversa: conversa?.assigned_to_user_id ?? null,
      atendenteId: ctx.usuarioId,
      participanteAtivo: ctx.participaDoAtendimento,
      recebeAtendimento: ctx.recebeAtendimento,
    }),
  };
}
