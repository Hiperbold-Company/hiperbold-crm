"use client";
/**
 * O formulário da tela de distribuição de atendimento (issue #144).
 *
 * A cópia é a parte que importa aqui, não o layout: quem instala este produto
 * numa VPS não sabe o que é "round robin" nem "visibility mode". Cada opção diz
 * o que ACONTECE com o cliente e com o atendente, e cada modo tem a sua
 * consequência escrita — inclusive a ruim.
 */
import { Checkbox } from "@/components/ui/checkbox";
import { useState, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CHAVE_MINHAS_CONEXOES } from "@/hooks/inbox/useMinhasConexoes";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiClient } from "@/lib/api/client";
import type { VisibilityMode } from "@/lib/auth/types";
import {
  PRAZO_MAX_MINUTOS,
  PRAZO_MAX_MINUTOS_DEVOLUCAO,
  PRAZO_MIN_MINUTOS,
} from "@/lib/escalacao/devolucao-automatica";
import { PRAZO_PADRAO_DO_SILENCIO_MINUTOS } from "@/lib/escalacao/atendimento-manual";
import {
  MODOS_DE_CONEXAO_AO_ABRIR,
  ROUTING_MODES,
  VISIBILITY_MODES,
  type ModoDeConexaoAoAbrir,
  type RoutingMode,
} from "@/lib/schemas/routing";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDosAjustes } from "@/lib/redesign/ajustes";
import { useRedesign } from "@/lib/redesign/contexto";

export interface AtendimentoConfig {
  mode: RoutingMode;
  max_retries: number;
  backoff_seconds: number;
  visibility_mode: VisibilityMode;
  /** `null` = nunca devolve sozinho (o padrão do produto). */
  handoff_return_after_minutes: number | null;
  /** "A conversa fica com quem atendeu" — desligado é o padrão do produto. */
  conversation_stays_with_attendant: boolean;
  /** "Quem move um lead sem responsável passa a ser o responsável" — desligado é o padrão. */
  assign_owner_on_move: boolean;
  /** "Assumir preenche a carteira do cliente sem dono" — desligado é o padrão do produto. */
  claim_fills_empty_carteira: boolean;
  /** "A integração que atribui a conversa preenche a carteira" — desligado é o padrão. */
  integration_assign_fills_empty_carteira: boolean;
  /** Minutos de silêncio da IA após resposta pelo celular. `null` = o padrão de 60. */
  manual_reply_silence_minutes: number | null;
  /** Por qual conexão o atendente abre a conversa no funil. `choose` é o padrão. */
  conversation_connection_mode: ModoDeConexaoAoAbrir;
}

/** A cópia dos dois modos de "por qual conexão abrir" (decisão de 16/11/2026). */
const CONEXAO_COPY: Record<ModoDeConexaoAoAbrir, { titulo: string; corpo: string }> = {
  choose: {
    titulo: "Deixar escolher a conexão",
    corpo:
      "Ao abrir a conversa pelo funil, ela sai pela conexão de quem clica. Se o contato já conversou por outra conexão, aparece uma janela para escolher entre iniciar pela própria conexão ou continuar na existente. Conversa já aberta no Chat é respondida pela conexão dela.",
  },
  own_only: {
    titulo: "Só a conexão própria",
    corpo:
      "Cada atendente inicia conversa só pela conexão vinculada a ele, sem janela de escolha, e não abre pelo funil o contato que está na conexão de outro atendente, a não ser que a conversa ou o negócio tenha sido transferido para ele. Gerente e administrador continuam podendo escolher.",
  },
};

/**
 * A cópia dos modos de distribuição. Exportada porque a tela por número
 * (`_channels-form.tsx`, issue #2331) precisa dos MESMOS rótulos: o modo do
 * número é o mesmo conjunto, e o dono do negócio tem que ler a mesma frase nos
 * dois lugares.
 */
export const MODO_COPY: Record<RoutingMode, { titulo: string; corpo: string }> = {
  manual: {
    titulo: "Cada um pega o que quiser",
    corpo:
      "Todo cliente novo cai numa fila aberta e o primeiro atendente que clicar assume. " +
      "Simples, e é onde nasce a discussão de quem furou a fila.",
  },
  round_robin: {
    titulo: "Rodízio automático entre os atendentes",
    corpo:
      "Cliente 1 vai para o atendente A, cliente 2 para o B, e ao acabar a lista volta ao " +
      "primeiro. Quem recebe é sempre quem está há mais tempo sem receber — entre os que " +
      "estão disponíveis e dentro do horário. Ninguém escolhe, então não há fila furada.",
  },
  load: {
    titulo: "Vai para quem tem menos conversas na mão",
    corpo:
      "Cada cliente novo cai com quem está com MENOR número de conversas em aberto. Em caso " +
      "de empate vale o rodízio — quem está há mais tempo sem receber leva. Entre os que estão " +
      "disponíveis e dentro do horário, como nos outros modos. É o modo para time grande, " +
      "onde deixar uma pessoa com tudo e outra parada custa caro.",
  },
};

const VISIBILIDADE_COPY: Record<VisibilityMode, { titulo: string; corpo: string }> = {
  all: {
    titulo: "Todos veem tudo",
    corpo: "Qualquer atendente abre a conversa e o negócio de qualquer colega.",
  },
  own_and_unassigned: {
    titulo: "Os seus, mais os que ainda não têm dono",
    corpo:
      "O atendente vê a própria carteira e a fila de quem chegou agora. Não vê o que já é " +
      "de um colega.",
  },
  own: {
    titulo: "Só os seus",
    corpo:
      "O atendente vê apenas o que foi direcionado a ele — nem a fila. Combine com o " +
      "rodízio: sem alguém distribuindo, ninguém recebe nada e as telas ficam vazias.",
  },
};

function Escolha({
  nome,
  valor,
  atual,
  titulo,
  corpo,
  onPick,
  disabled,
}: {
  nome: string;
  valor: string;
  atual: string;
  titulo: string;
  corpo: string;
  onPick: (v: string) => void;
  disabled: boolean;
}) {
  const marcado = atual === valor;
  return (
    <label
      data-testid={`opcao-${nome}-${valor}`}
      data-marcada={marcado ? "sim" : "nao"}
      className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors ${
        marcado ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40"
      }`}
    >
      <input
        type="radio"
        name={nome}
        value={valor}
        checked={marcado}
        onChange={() => onPick(valor)}
        disabled={disabled}
        className="mt-1 shrink-0"
        aria-label={titulo}
      />
      <span className="space-y-1">
        <span className="block text-sm font-medium">{titulo}</span>
        <span className="block text-xs text-muted-foreground">{corpo}</span>
      </span>
    </label>
  );
}

export function AtendimentoForm({ initial }: { initial: AtendimentoConfig }) {
  const rd = useMarcaDosAjustes();
  const ligado = useRedesign();
  const ancora = (nome: string) => (ligado ? nome : undefined);
  const t = useT();
  const [form, setForm] = useState<AtendimentoConfig>(initial);
  const [salvo, setSalvo] = useState<AtendimentoConfig>(initial);
  const [isPending, startTransition] = useTransition();
  const qc = useQueryClient();

  const sujo = JSON.stringify(form) !== JSON.stringify(salvo);

  /**
   * O aviso que evita o pior par de escolhas. Não é decoração: "só os seus" com
   * distribuição manual significa que ninguém enxerga a fila para pegar, então
   * nada é atendido — e a tela de todo mundo fica vazia sem explicação.
   */
  const combinacaoMorta = form.visibility_mode === "own" && form.mode === "manual";

  const devolveSozinho = form.handoff_return_after_minutes !== null;

  function salvar(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        await apiClient.patch("/api/v1/settings/routing", form);
        setSalvo(form);
        // O modo da conexão é lido pelo funil e pelo Chat desta mesma aba.
        void qc.invalidateQueries({ queryKey: CHAVE_MINHAS_CONEXOES });
        toast.success(t("Distribuição de atendimento salva."));
      } catch (err) {
        toast.error(err instanceof Error ? t(err.message) : t("Não consegui salvar."));
      }
    });
  }

  return (
    <form onSubmit={salvar} className="flex max-w-3xl flex-col gap-6" data-testid="form-atendimento">
      <Card id={ancora("sec-quem")} data-rd-ajustes={rd("secao")} className="space-y-4 p-4">
        <div>
          <h2 className="text-sm font-semibold">{t("Quem recebe o cliente novo")}</h2>
          <p className="text-xs text-muted-foreground">
            {t("Vale para conversa que chega sem dono.")}
          </p>
        </div>
        {ligado ? (
          // Redesign (v49): "Como distribuir" é um seletor compacto; a frase do
          // modo escolhido fica sob o rótulo. Mesmo estado, mesmos três modos.
          <div data-rd-ajustes="linha">
            <Label htmlFor="modo_de_distribuicao">{t("Como distribuir")}</Label>
            <select
              id="modo_de_distribuicao"
              data-rd-ajustes="seletor"
              value={form.mode}
              disabled={isPending}
              onChange={(e) => setForm((f) => ({ ...f, mode: e.target.value as RoutingMode }))}
            >
              {ROUTING_MODES.map((m) => (
                <option key={m} value={m}>
                  {t(MODO_COPY[m].titulo)}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">{t(MODO_COPY[form.mode].corpo)}</p>
          </div>
        ) : (
          <div className="space-y-2">
            {ROUTING_MODES.map((m) => (
              <Escolha
                key={m}
                nome="modo"
                valor={m}
                atual={form.mode}
                titulo={t(MODO_COPY[m].titulo)}
                corpo={t(MODO_COPY[m].corpo)}
                disabled={isPending}
                onPick={(v) => setForm((f) => ({ ...f, mode: v as RoutingMode }))}
              />
            ))}
          </div>
        )}

        {form.mode !== "manual" ? (
          <div className={ligado ? "flex flex-col gap-4 border-t pt-4" : "grid gap-4 border-t pt-4 sm:grid-cols-2"}>
            <div data-rd-ajustes={rd("linha")} className="space-y-1">
              <Label htmlFor="max_retries">{t("Tentativas antes de desistir")}</Label>
              <Input
                id="max_retries"
                type="number"
                min={0}
                max={20}
                value={form.max_retries}
                disabled={isPending}
                onChange={(e) =>
                  setForm((f) => ({ ...f, max_retries: Number(e.target.value) }))
                }
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  "Quando não há ninguém disponível, o sistema tenta de novo mais tarde. Ao estourar, a conversa fica na fila esperando alguém.",
                )}
              </p>
            </div>
            <div data-rd-ajustes={rd("linha")} className="space-y-1">
              <Label htmlFor="backoff_seconds">
                {t("Espera entre tentativas (segundos)")}
              </Label>
              <Input
                id="backoff_seconds"
                type="number"
                min={1}
                max={3600}
                value={form.backoff_seconds}
                disabled={isPending}
                onChange={(e) =>
                  setForm((f) => ({ ...f, backoff_seconds: Number(e.target.value) }))
                }
              />
            </div>
          </div>
        ) : null}
      </Card>

      <Card id={ancora("sec-ver")} data-rd-ajustes={rd("secao")} className="space-y-4 p-4">
        <div>
          <h2 className="text-sm font-semibold">{t("O que cada atendente enxerga")}</h2>
          <p className="text-xs text-muted-foreground">
            {t("Restringe apenas quem tem o papel")} <strong>{t("Atendente")}</strong>.{" "}
            {t("Gerente e administrador continuam vendo a operação inteira.")}
          </p>
        </div>
        <div className="space-y-2">
          {VISIBILITY_MODES.map((v) => (
            <Escolha
              key={v}
              nome="visibilidade"
              valor={v}
              atual={form.visibility_mode}
              titulo={t(VISIBILIDADE_COPY[v].titulo)}
              corpo={t(VISIBILIDADE_COPY[v].corpo)}
              disabled={isPending}
              onPick={(x) => setForm((f) => ({ ...f, visibility_mode: x as VisibilityMode }))}
            />
          ))}
        </div>

        {combinacaoMorta ? (
          <p
            data-testid="aviso-combinacao-morta"
            className="rounded-md border border-warning/30 bg-warning-bg p-3 text-xs"
          >
            {t("Com")} <strong>&ldquo;{t("só os seus")}&rdquo;</strong>{" "}
            {t(
              "e distribuição manual, ninguém enxerga a fila para pegar — e nenhum cliente é atendido. Ligue o rodízio para que alguém receba.",
            )}
          </p>
        ) : null}
      </Card>

      <Card id={ancora("sec-ia")} data-rd-ajustes={rd("secao")} className="space-y-4 p-4" data-testid="devolucao-ao-agente">
        <div>
          <h2 className="text-sm font-semibold">{t("Quando a pessoa some, a IA volta?")}</h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Quando alguém assume uma conversa, o agente de IA para de responder nela até ser devolvido. Se ninguém devolve, o cliente que escreve de novo fica sem resposta.",
            )}
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <Checkbox
            data-testid="devolver-sozinho"
            checked={devolveSozinho}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({ ...f, handoff_return_after_minutes: e.target.checked ? 60 : null }))
            }
            className="mt-1 shrink-0"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium">
              {t("Devolver ao agente sozinho depois de um tempo sem resposta da equipe")}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "O tempo conta a partir do último sinal de uma pessoa na conversa: assumir, responder pela tela ou pelo celular. Só devolve onde há agente publicado. Desligado, vale a regra de sempre: a IA só volta quando alguém clica em Devolver.",
              )}
            </span>
          </span>
        </label>
        {devolveSozinho ? (
          <div data-rd-ajustes={rd("linha")} className="max-w-xs space-y-1 border-t pt-4">
            <Label htmlFor="handoff_return_after_minutes">{t("Minutos sem resposta da equipe")}</Label>
            <Input
              id="handoff_return_after_minutes"
              type="number"
              min={PRAZO_MIN_MINUTOS}
              // Teto LARGO (#3313), e só deste campo: o silêncio do celular logo
              // abaixo continua com o teto de 24 h.
              max={PRAZO_MAX_MINUTOS_DEVOLUCAO}
              value={form.handoff_return_after_minutes ?? 60}
              disabled={isPending}
              onChange={(e) =>
                setForm((f) => ({ ...f, handoff_return_after_minutes: Number(e.target.value) }))
              }
            />
            <p className="text-xs text-muted-foreground">
              {t(
                "De 5 minutos a 30 dias. Uma cotação com fornecedor leva dias — 5.000 minutos são três dias e meio. Sessenta minutos é a ordem de grandeza de um atendimento humano.",
              )}
            </p>
          </div>
        ) : null}
      </Card>

      <Card data-rd-ajustes={rd("secao")} className="space-y-4 p-4" data-testid="silencio-apos-resposta-pelo-celular">
        <div>
          <h2 className="text-sm font-semibold">
            {t("Quando alguém responde pelo celular, a IA espera quanto tempo?")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Quando alguém da equipe responde o cliente direto pelo celular, fora do sistema, o agente de IA fica calado naquela conversa por este tempo. Cada nova resposta pelo celular recomeça a contagem.",
            )}
          </p>
        </div>
        <div data-rd-ajustes={rd("linha")} className="max-w-xs space-y-1">
          <Label htmlFor="manual_reply_silence_minutes">
            {t("Minutos de silêncio da IA depois de uma resposta pelo celular")}
          </Label>
          <Input
            id="manual_reply_silence_minutes"
            type="number"
            min={PRAZO_MIN_MINUTOS}
            max={PRAZO_MAX_MINUTOS}
            value={form.manual_reply_silence_minutes ?? PRAZO_PADRAO_DO_SILENCIO_MINUTOS}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({ ...f, manual_reply_silence_minutes: Number(e.target.value) }))
            }
          />
          <p className="text-xs text-muted-foreground">
            {t(
              "Entre 5 minutos e 24 horas. O padrão é 60. Quem atende o dia inteiro pelo celular costuma preferir um prazo curto, como 15, para a IA voltar a responder entre um atendimento e outro.",
            )}
          </p>
        </div>
      </Card>

      <Card id={ancora("sec-conversa")} data-rd-ajustes={rd("secao")} className="space-y-4 p-4" data-testid="conversa-fica-com-quem-atendeu">
        <div>
          <h2 className="text-sm font-semibold">
            {t("Quando alguém responde, a conversa fica com essa pessoa?")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Desligado, vale a regra de sempre: responder pela tela cala a IA por alguns minutos, e a conversa encerrada que recebe mensagem nova volta para a fila.",
            )}
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <Checkbox
            data-testid="fica-com-quem-atendeu"
            checked={form.conversation_stays_with_attendant}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({ ...f, conversation_stays_with_attendant: e.target.checked }))
            }
            className="mt-1 shrink-0"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium">{t("A conversa fica com quem atendeu")}</span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "Responder pelo Inbox numa conversa sem dono passa a assumi-la, e a IA fica calada até alguém devolver. Quando o cliente escreve numa conversa encerrada, ela volta direto para o último atendente, sem passar pela distribuição, se ele ainda faz parte da equipe.",
              )}
            </span>
          </span>
        </label>
      </Card>

      <Card data-rd-ajustes={rd("secao")} className="space-y-4 p-4" data-testid="conexao-ao-abrir">
        <div>
          <h2 className="text-sm font-semibold">{t("Por qual conexão o atendente abre a conversa")}</h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Vale para quem tem conexão vinculada no bloco por número, abaixo. Quem não tem continua como sempre.",
            )}
          </p>
        </div>
        {ligado ? (
          // Redesign (v49): seletor compacto; a frase do modo escolhido fica sob o rótulo.
          <div data-rd-ajustes="linha">
            <Label htmlFor="modo_de_conexao_ao_abrir">{t("Conexão ao abrir a conversa")}</Label>
            <select
              id="modo_de_conexao_ao_abrir"
              data-rd-ajustes="seletor"
              value={form.conversation_connection_mode}
              disabled={isPending}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  conversation_connection_mode: e.target.value as ModoDeConexaoAoAbrir,
                }))
              }
            >
              {MODOS_DE_CONEXAO_AO_ABRIR.map((m) => (
                <option key={m} value={m}>
                  {t(CONEXAO_COPY[m].titulo)}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              {t(CONEXAO_COPY[form.conversation_connection_mode].corpo)}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {MODOS_DE_CONEXAO_AO_ABRIR.map((m) => (
              <Escolha
                key={m}
                nome="conexao-ao-abrir"
                valor={m}
                atual={form.conversation_connection_mode}
                titulo={t(CONEXAO_COPY[m].titulo)}
                corpo={t(CONEXAO_COPY[m].corpo)}
                disabled={isPending}
                onPick={(v) =>
                  setForm((f) => ({ ...f, conversation_connection_mode: v as ModoDeConexaoAoAbrir }))
                }
              />
            ))}
          </div>
        )}
      </Card>

      <Card data-rd-ajustes={rd("secao")} className="space-y-4 p-4" data-testid="dono-ao-mover">
        <div>
          <h2 className="text-sm font-semibold">{t("Negócio sem responsável")}</h2>
          <p className="text-xs text-muted-foreground">
            {t("Vale quando uma pessoa da equipe muda o negócio de etapa.")}
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <Checkbox
            data-testid="dono-ao-mover-interruptor"
            checked={form.assign_owner_on_move}
            disabled={isPending}
            onChange={(e) => setForm((f) => ({ ...f, assign_owner_on_move: e.target.checked }))}
            className="mt-1 shrink-0"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium">
              {t("Quem move um lead sem responsável passa a ser o responsável")}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "Desligado, mover o negócio não muda quem é o responsável. Ligado, o primeiro atendente, gerente ou administrador que mudar a etapa de um negócio sem responsável assume esse negócio, e isso aparece na linha do tempo. Movimentos feitos pelo agente de IA, por automações ou por integrações nunca atribuem.",
              )}
            </span>
          </span>
        </label>
      </Card>

      <Card data-rd-ajustes={rd("secao")} className="space-y-4 p-4" data-testid="assumir-preenche-carteira">
        <div>
          <h2 className="text-sm font-semibold">
            {t("Quem fica com a carteira do cliente sem dono?")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(
              "Desligadas, assumir ou atribuir a conversa só define quem responde. A carteira do cliente continua sendo decisão de quem gerencia.",
            )}
          </p>
        </div>
        <label className="flex cursor-pointer items-start gap-3">
          <Checkbox
            data-testid="assumir-preenche-carteira-chave"
            checked={form.claim_fills_empty_carteira}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({ ...f, claim_fills_empty_carteira: e.target.checked }))
            }
            className="mt-1 shrink-0"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium">
              {t("Assumir a conversa dá a carteira ao cliente sem dono")}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "Quem assume a conversa de um cliente sem carteira passa a ser o dono dele, e as outras conversas abertas dele, sem responsável, vão junto. Quem já tem dono não muda. Depois disso, só gerente ou admin tira o cliente da carteira, e a dona da carteira recebe a tarefa quando o cliente fala com outra pessoa da equipe. Indicado para quem vende por carteira.",
              )}
            </span>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-3">
          <Checkbox
            data-testid="integracao-preenche-carteira-chave"
            checked={form.integration_assign_fills_empty_carteira}
            disabled={isPending}
            onChange={(e) =>
              setForm((f) => ({ ...f, integration_assign_fills_empty_carteira: e.target.checked }))
            }
            className="mt-1 shrink-0"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium">
              {t("Integração que atribui a conversa dá a carteira ao cliente sem dono")}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "Quando um sistema ligado por chave de acesso entrega a conversa a alguém da equipe, o cliente sem carteira passa a ser dessa pessoa. As outras conversas e os negócios abertos dele, sem responsável, vão junto. Quem já tem dono não muda. A chave precisa ter papel de gerente ou administrador.",
              )}
            </span>
          </span>
        </label>
      </Card>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending || !sujo}>
          {isPending ? t("Salvando…") : t("Salvar")}
        </Button>
        {sujo ? (
          <span className="text-xs text-muted-foreground">
            {t("Há mudanças não salvas.")}
          </span>
        ) : null}
      </div>
    </form>
  );
}
