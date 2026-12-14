"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { useT } from "@/hooks/i18n/useT";
/**
 * O QUE ESTE ASSISTENTE CONSULTA ANTES DE RESPONDER (0181).
 *
 * Até aqui não existia superfície nenhuma para isto: o acervo pertencia ao
 * agente e a única tela do produto resolvia o agente por `is_default` — como
 * TODO agente criado pela interface nasce `is_default: false`, cadastrar
 * material para qualquer assistente que não fosse o semeado no bootstrap era
 * impossível pela tela, e o indexador ainda o gravava no agente errado.
 *
 * Três coisas que esta seção faz de propósito, no molde de `FunisDoAgente`:
 *
 *  1. **Nomeia o estado vazio.** Nenhum material marcado é LEGÍTIMO (é o
 *     default, e é falha fechada), mas quem publica e não marca nada concluiria
 *     que quebrou. A frase diz o que acontece, não o que falta.
 *  2. **Avisa quando existe acervo e ele está todo de fora.** É o caso que
 *     produz o pior silêncio: a organização pagou para preparar material, o
 *     assistente atende, e responde de improviso sobre um assunto que está
 *     escrito.
 *  3. **Mostra o material que ainda não foi preparado.** Marcar um material que
 *     não virou trecho nenhum é uma promessa que não se cumpre — ele aparece na
 *     lista e o agente não acha nada nele.
 *  4. **Devolve à tela o material ARQUIVADO que ficou marcado (issue #774).**
 *     O vínculo material-agente não pode travar o ARQUIVAMENTO: quem arquiva está
 *     certo, e é a tela do agente que precisa se adaptar. Antes, o acervo chegava
 *     já filtrado por `is_active` e o id marcado não tinha caixinha nenhuma para
 *     desmarcar — o dono ficava com o salvar recusando ("um dos materiais marcados
 *     não existe mais, ou foi arquivado") e sem caminho de volta pela tela.
 *     Arquivado E marcado agora APARECE, com selo e com o desmarcar a um clique;
 *     arquivado e NÃO marcado continua fora, e não conta como material do
 *     assistente em nenhum aviso.
 */
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { lerConsultaObrigatoria } from "@/lib/agent-engine/agent/regra-da-consulta-obrigatoria";
import { apiClient } from "@/lib/api/client";
import { useMarcaDoAgente } from "@/lib/redesign/agente";

export interface MaterialDoAcervo {
  id: string;
  name: string;
  source_type: string;
  chunks_count: number;
  last_index_status: string | null;
  /**
   * `false` = arquivado no acervo.
   *
   * Opcional de propósito: a página só carrega a coluna de quem está marcado e
   * ficou fora da lista viva. AUSENTE quer dizer material vivo, nunca arquivado —
   * o contrário esconderia material de quem não manda a coluna.
   */
  is_active?: boolean;
}

interface Props {
  materiais: MaterialDoAcervo[];
  value: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  /**
   * `ai_agents.config.consultar_base_sempre` como está no banco (oficial #5727).
   * A MESMA leitura do motor (`lerConsultaObrigatoria`): só o literal `true` liga.
   */
  consultaObrigatoriaInicial?: unknown;
  /**
   * Id do agente. A chave mora em `config` do AGENTE, não da versão, então ela
   * grava por PATCH imediato (como o servidor externo). Ausente = agente novo,
   * sem config para gravar: a caixa não aparece.
   */
  agentId?: string;
}

export function BasesDoAgente({
  materiais,
  value,
  onChange,
  disabled = false,
  consultaObrigatoriaInicial,
  agentId,
}: Props) {
  const t = useT();
  const rda = useMarcaDoAgente();
  const marcados = new Set(value);
  const [consultaObrigatoria, setConsultaObrigatoria] = React.useState<boolean>(() =>
    lerConsultaObrigatoria({ consultar_base_sempre: consultaObrigatoriaInicial }),
  );
  const [salvandoConsulta, setSalvandoConsulta] = React.useState(false);

  /**
   * Liga/desliga a consulta obrigatória e grava no config do agente pelo MESMO
   * PATCH das outras guardas. Otimista: a caixa responde na hora; se o PATCH
   * falhar, volta ao valor gravado — a tela nunca fica dizendo uma garantia que
   * o banco não tem.
   */
  async function alternarConsultaObrigatoria(ligar: boolean): Promise<void> {
    if (ligar === consultaObrigatoria || !agentId) return;
    const anterior = consultaObrigatoria;
    setConsultaObrigatoria(ligar);
    setSalvandoConsulta(true);
    try {
      await apiClient.patch(`/api/v1/ai/agents/${agentId}`, {
        config: { consultar_base_sempre: ligar },
      });
      toast.success(t("Consulta obrigatória salva — vale a partir da próxima mensagem."));
    } catch (err) {
      setConsultaObrigatoria(anterior);
      showApiError(err);
    } finally {
      setSalvandoConsulta(false);
    }
  }

  function alternar(id: string, marcado: boolean): void {
    const proximo = new Set(marcados);
    if (marcado) proximo.add(id);
    else proximo.delete(id);
    onChange([...proximo]);
  }

  // Arquivado só entra na lista quando está MARCADO — é o que devolve ao dono a
  // caixinha para desmarcar. Arquivado e não marcado fica fora: ele não é mais
  // material deste assistente e não pode reaparecer como se fosse.
  const visiveis = materiais.filter((m) => m.is_active !== false || marcados.has(m.id));
  // O acervo VIVO é a régua dos avisos e da contagem: um arquivado não pode
  // virar "material que este assistente deixou de ler" nem entrar no "ainda não
  // foi preparado" — foi arquivado de propósito, e cobrar preparo dele seria
  // pedir que o dono consertasse uma decisão dele mesmo.
  const ativos = materiais.filter((m) => m.is_active !== false);
  const arquivadosMarcados = visiveis.filter((m) => m.is_active === false);
  const semPreparo = ativos.filter((m) => marcados.has(m.id) && (m.chunks_count ?? 0) === 0);
  const acervoTodoDeFora = ativos.length > 0 && value.length === 0;

  function desmarcarArquivados(): void {
    const arquivados = new Set(arquivadosMarcados.map((m) => m.id));
    onChange(value.filter((id) => !arquivados.has(id)));
  }

  return (
    <Card className="space-y-3 p-4">
      <div>
        <h3 className="text-sm font-medium">{t("O que ele consulta antes de responder")}</h3>
        <p className="text-xs text-muted-foreground">
          {t(
            "Marque o material do seu negócio que este assistente pode ler. Ele procura ali antes de responder, em vez de improvisar — e cita de onde tirou.",
          )}
        </p>
      </div>

      {visiveis.length === 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="agente-sem-acervo">
          {t("Você ainda não cadastrou nenhum material.")}{" "}
          <Link
            href="/app/ai/knowledge/sources"
            className="font-medium text-foreground underline underline-offset-4"
          >
            {t("Comece pelo que ele mais vai precisar")}
          </Link>{" "}
          {t("— as perguntas que se repetem, e a política que você mais explica.")}
        </p>
      ) : (
        <div className="space-y-2" data-testid="agente-bases">
          {visiveis.map((m) => (
            <div key={m.id} className="flex items-center gap-2">
              {/* O mesmo `Checkbox` do ToolPicker e das outras seções desta página. */}
              <Checkbox
                id={`base-${m.id}`}
                data-testid={`base-${m.id}`}
                className="shrink-0"
                checked={marcados.has(m.id)}
                onChange={(e) => alternar(m.id, e.target.checked)}
                disabled={disabled}
                aria-label={m.name}
              />
              <Label htmlFor={`base-${m.id}`} className="text-sm font-normal">
                {m.name}
                {/* Singular e plural viram CHAVES separadas em vez de um sufixo
                    concatenado: em português o plural de "trecho" é +s, em
                    espanhol "fragmento"/"fragmentos" muda a palavra inteira, e
                    um `${…}s` no fim não tem como dizer isso. */}
                <span className="ml-2 text-xs text-muted-foreground">
                  {(m.chunks_count ?? 0) > 0
                    ? `${m.chunks_count} ${m.chunks_count === 1 ? t("trecho") : t("trechos")}`
                    : t("ainda não preparado")}
                </span>
                {m.is_active === false ? (
                  <span
                    data-testid={`base-${m.id}-arquivado`}
                    className="ml-2 text-xs font-medium text-warning-fg"
                  >
                    {t("arquivado no acervo")}
                  </span>
                ) : null}
              </Label>
            </div>
          ))}
        </div>
      )}

      {value.length === 0 && visiveis.length > 0 ? (
        <p data-testid="agente-sem-base-marcada" className="text-xs text-muted-foreground">
          {t(
            "Sem nenhum material marcado, ele conversa normalmente — mas responde só com o que o modelo já sabe, e a ferramenta de busca nem entra na conversa dele.",
          )}
        </p>
      ) : null}

      {acervoTodoDeFora ? (
        <p data-testid="agente-acervo-de-fora" className="text-xs text-warning-fg">
          {t("Você tem")} {ativos.length} {ativos.length === 1 ? t("material") : t("materiais")}{" "}
          {t(
            "no acervo e este assistente não lê nenhum. Ele vai responder de improviso sobre assuntos que já estão escritos.",
          )}
        </p>
      ) : null}

      {arquivadosMarcados.length > 0 ? (
        <p data-testid="agente-base-arquivada-marcada" className="text-xs text-warning-fg">
          {arquivadosMarcados.length === 1
            ? t("Um material marcado aqui foi arquivado no acervo — o agente não lê mais ele.")
            : t(
                "Materiais marcados aqui foram arquivados no acervo — o agente não lê mais eles.",
              )}{" "}
          <button
            type="button"
            data-testid="agente-base-arquivada-desmarcar"
            className="font-medium text-foreground underline underline-offset-4"
            onClick={desmarcarArquivados}
            disabled={disabled}
          >
            {t("Desmarque para voltar a salvar.")}
          </button>
        </p>
      ) : null}

      {/* Oficial #5727: a chave que OBRIGA a consulta. Sempre disponível neste
          fork (decisão do dono: sem o modo de conhecimento do oficial). */}
      {agentId ? (
        <div className="space-y-1 border-t border-border pt-3" data-rd-agente={rda("consulta")}>
          <div className="flex items-start gap-2">
            <input
              id="consultar_base_sempre"
              data-testid="consulta-obrigatoria"
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 rounded-md border-border accent-primary"
              checked={consultaObrigatoria}
              onChange={(e) => void alternarConsultaObrigatoria(e.target.checked)}
              disabled={disabled || salvandoConsulta}
            />
            <Label htmlFor="consultar_base_sempre" className="text-sm font-normal">
              {t("Consultar a base sempre antes de responder")}
            </Label>
          </div>
          <p
            data-testid="consulta-obrigatoria-explicacao"
            data-rd-agente={rda("consulta-ajuda")}
            className="text-xs text-muted-foreground"
          >
            {t(
              "Ligado, ele consulta a base com a mensagem do cliente antes de escrever, em todo turno, e responde com os trechos encontrados. Se a consulta não achar nada, ele avisa que vai confirmar o que não estiver escrito. Custa uma busca por mensagem.",
            )}
          </p>
        </div>
      ) : null}

      {semPreparo.length > 0 ? (
        <p data-testid="agente-base-sem-preparo" className="text-xs text-warning-fg">
          {semPreparo.length === 1
            ? `"${semPreparo[0]?.name}" ${t("está marcado mas ainda não foi preparado — o agente não vai achar nada nele.")}`
            : `${semPreparo.length} ${t("materiais marcados ainda não foram preparados — o agente não vai achar nada neles.")}`}{" "}
          <Link
            href="/app/ai/knowledge/sources"
            className="font-medium text-foreground underline underline-offset-4"
          >
            {t("Ver o acervo")}
          </Link>
        </p>
      ) : null}
    </Card>
  );
}
