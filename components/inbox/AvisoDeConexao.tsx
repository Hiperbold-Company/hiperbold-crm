"use client";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { Button } from "@/components/ui/button";
import { useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useT } from "@/hooks/i18n/useT";
import { useContinuarPorOutroNumero } from "@/hooks/inbox/useContinuarPorOutroNumero";
import { useMinhasConexoes } from "@/hooks/inbox/useMinhasConexoes";
import { useOndeResponder } from "@/hooks/inbox/useOndeResponder";
import { modeloDaContinua } from "@/lib/channels/numero-do-atendente";
import {
  MENSAGEM_CONEXAO_PROPRIA_OBRIGATORIA,
  avisoDeConexaoAlheia,
  conversaAberta,
  envioPermitidoPelaConexao,
  nomeDaConexao,
} from "@/lib/inbox/conexao-ao-abrir";

interface ConversaDoAviso {
  id?: string;
  channel_session_id: string | null | undefined;
  status?: string | null;
  assigned_to_user_id?: string | null;
}

/**
 * O motivo para travar a RESPOSTA no modo "só a conexão própria": a mesma
 * `envioPermitidoPelaConexao` que o servidor aplica no envio. `null` = pode
 * responder (ou ainda não se sabe — o servidor recusa de qualquer forma).
 */
export function useBloqueioPelaConexao(
  conversa: ConversaDoAviso | null | undefined,
  userId: string | null | undefined,
): string | null {
  const t = useT();
  const minhas = useMinhasConexoes();
  if (!conversa?.channel_session_id || !minhas?.restrito) return null;
  const sid = conversa.channel_session_id;
  const permitido = envioPermitidoPelaConexao({
    restrito: true,
    sessaoEhMinha: minhas.minhas_conexoes_ids.includes(sid),
    sessaoTemResponsaveis: minhas.conexoes_com_responsavel_ids.includes(sid),
    // Quem tem número próprio CONECTADO não tem a exceção da transferência: no
    // servidor, a guarda do número (#3642) recusa antes e aponta a conversa
    // que continua no número dele.
    conversaAbertaEMinha:
      !minhas.minha_conexao?.conectada &&
      conversaAberta(conversa.status) &&
      !!userId &&
      conversa.assigned_to_user_id === userId,
  });
  return permitido ? null : t(MENSAGEM_CONEXAO_PROPRIA_OBRIGATORIA);
}

/**
 * "Você está respondendo pela conexão <nome>" — acima da caixa de texto, quando
 * a conversa aberta NÃO está numa conexão vinculada a quem está vendo.
 *
 * Responder a conversa existente continua pela conexão DELA (uma atendente
 * cobre a outra); o aviso só torna visível o número que o cliente vai ver.
 * Quem não tem conexão vinculada só vê o aviso no número de outra pessoa. Quando o modo "só a
 * conexão própria" trava a resposta, o motivo aparece aqui no lugar.
 */
export function AvisoDeConexao({
  conversa,
  userId,
  contactId,
  onAbrirConversa,
}: {
  conversa: ConversaDoAviso;
  userId: string | null | undefined;
  /** O contato da conversa — sem ele não há para onde continuar. */
  contactId?: string | null;
  /** Seleciona a conversa no Chat (a que continua, ou a aberta no meu número). */
  onAbrirConversa?: (id: string) => void;
}) {
  const t = useT();
  const rd = useMarcaDoChat();
  const minhas = useMinhasConexoes();
  const { data: sessoes } = useChannelSessions();
  const bloqueio = useBloqueioPelaConexao(conversa, userId);
  // QUEBRA 2: a caixa travou e eu tenho número próprio conectado — o servidor
  // recusaria o envio apontando a conversa que continua no meu número, mas a
  // tela nunca chega a enviar. Pergunta antes, pela mesma regra.
  const perguntar = !!bloqueio && !!minhas?.minha_conexao?.conectada && !!conversa.id && !!contactId;
  const { data: onde } = useOndeResponder(conversa.id ?? "", perguntar);
  const continuar = useContinuarPorOutroNumero();

  if (bloqueio) {
    const continuarPor = (channelSessionId: string | null | undefined) => {
      if (!contactId || !channelSessionId) return;
      continuar.mutate(
        { contact_id: contactId, channel_session_id: channelSessionId },
        { onSuccess: (id) => onAbrirConversa?.(id) },
      );
    };
    const continua = perguntar ? onde?.continua : null;
    const meuNumero = perguntar && !continua ? onde?.meu_numero : null;
    return (
      <>
        <p
          role="status"
          data-testid="aviso-de-conexao-bloqueio"
          data-rd-chat={rd("conexao-trava")}
          className="border-t border-border bg-warning-bg px-4 py-1.5 text-xs text-foreground"
        >
          {bloqueio}
        </p>
        {(continua || meuNumero) && (
          <div
            role="status"
            data-testid="onde-responder"
            data-rd-chat={rd("continua")}
            className="mx-4 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-warning/40 bg-warning-bg px-3 py-2 text-xs"
          >
            {continua ? (
              <>
                <span data-rd-chat={rd("continua-texto")}>{t(modeloDaContinua(continua)).replace("{nome}", continua.nome ?? "")}</span>
                {/* Só a conversa no MEU número tem botão: a de colega não se toma. */}
                {continua.propria && continua.channel_session_id && (
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="btn-abrir-conversa-que-continua"
                    data-rd-chat={rd("continua-acao")}
                    disabled={continuar.isPending}
                    onClick={() => continuarPor(continua.channel_session_id)}
                  >
                    {/* Sem dono (a IA atende): o clique assume e cala a IA, como o Assumir. */}
                    {continua.nome === null
                      ? t("Assumir e abrir no meu número")
                      : t("Abrir a conversa no meu número")}
                  </Button>
                )}
              </>
            ) : (
              <>
                <span data-rd-chat={rd("continua-texto")}>{t("Responda ao cliente pelo seu número.")}</span>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="btn-continuar-pelo-meu-numero"
                  data-rd-chat={rd("continua-acao")}
                  disabled={continuar.isPending}
                  onClick={() => continuarPor(meuNumero?.channel_session_id)}
                >
                  {t("Continuar pelo meu número")}
                </Button>
              </>
            )}
          </div>
        )}
      </>
    );
  }
  if (
    !avisoDeConexaoAlheia(
      minhas?.minhas_conexoes_ids,
      conversa.channel_session_id,
      minhas?.conexoes_com_responsavel_ids,
    )
  )
    return null;
  const sessao = sessoes?.find((s) => s.id === conversa.channel_session_id);
  if (!sessao) return null;
  const nome = t(nomeDaConexao(sessao));

  return (
    <p
      role="note"
      data-testid="aviso-de-conexao"
      data-rd-chat={rd("conexao-aviso")}
      className="border-t border-border bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground"
    >
      {t("Você está respondendo pela conexão")} <strong className="font-medium text-foreground">{nome}</strong>
    </p>
  );
}
