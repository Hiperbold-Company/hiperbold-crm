"use client";
import { useEffect, useId, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { useCarteiraDoContato, useDefinirCarteira } from "@/hooks/contacts/useCarteiraDoContato";
import { useT } from "@/hooks/i18n/useT";
import { UsersThree } from "@/lib/ui/icons";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";
import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { quemPodeSerEscolhido } from "@/lib/team/recebe-atendimento";

interface Props {
  contactId: string;
  /**
   * `lateral` (patch 2.10.x): a versão compacta da lateral do Chat, nos dois
   * visuais. Sem `Card` nem ícone (a seção da lateral já separa os blocos),
   * só o título, uma frase, o seletor e o Salvar — que só aparece quando a
   * escolha mudou. Fora da lateral (ficha do contato), o cartão fica igual.
   *
   * `topo` (oficial #5472, item 7): a versão de UMA linha do topo fixo do painel
   * do Inbox — o dono e o seletor, sem `<h3>`, sem frase explicativa e sem
   * caixa. É o mesmo componente, a mesma leitura e a mesma gravação (um seletor
   * e uma régua de permissão só): no oficial isto é a prop `compacto`, aqui é um
   * valor da `variante` que o fork já tinha.
   */
  variante?: "cartao" | "lateral" | "topo";
}

/**
 * CARTÃO "CARTEIRA" DA FICHA DO CONTATO (#2591, regra 2).
 *
 * Responde uma pergunta só: **de quem é este cliente?** — o que a issue diz que
 * o CRM não sabia, e por que o cliente do vendedor A atendido por B fazia o
 * negócio nascer no nome errado.
 *
 * ─── Ler para todos, mudar para quem TEM o cliente ──────────────────────────
 *
 * Quem atende PRECISA ver o dono (regra 2). Mudar é outra coisa: a issue mediu
 * que a policy de UPDATE de `contacts` não olha papel, então a coluna só se
 * grava pela rota `PATCH /contacts/[id]/carteira`.
 *
 * Até a v1.94 essa rota era `manager`+, e este cartão repetia a régua em
 * `role === "manager"` — o que dava o seletor a todo gerente e NEGAVA ao
 * atendente dono do cliente (#3746). Hoje quem responde é o servidor, no
 * `pode_alterar` do GET: `manager`+ sempre; `agent` no cliente que já está na
 * carteira dele, ou no cliente SEM dono cuja conversa está com ele (doc 250). A tela só desenha o
 * seletor quando essa resposta é `true`, e continua não sendo ela a guarda —
 * quem recusa o `PATCH` é `lib/carteira/posse.ts`.
 *
 * ─── O nome do dono vem da lista de membros, não da rota ─────────────────────
 *
 * A rota da carteira devolve o id; o nome sai de `useAssignableMembers` (a mesma
 * lista que preenche o seletor). Duas razões: uma fonte de nomes só, e a lista
 * já está em cache quando o seletor abre.
 */
export function CartaoDaCarteira({ contactId, variante = "cartao" }: Props) {
  const t = useT();
  const rd = useMarcaDoChat();
  const carteira = useCarteiraDoContato(contactId, true);
  // A capacidade vem do SERVIDOR (#3746): é a mesma régua que o PATCH aplica.
  // Comparar papel aqui daria o seletor a todo gerente e negaria a todo
  // atendente — inclusive ao dono do cliente, que é o defeito que a issue mediu.
  const podeMudar = carteira.data?.pode_alterar === true;
  // A lista de membros serve DUAS coisas: o nome do dono (regra 2 — quem atende
  // precisa ver o NOME de quem é o cliente) e as opções do seletor. Por isso é
  // buscada sempre, não só para gerente+; a rota dela é `agent`+, o mesmo piso de
  // quem vê a ficha.
  const membros = useAssignableMembers(true);
  const definir = useDefinirCarteira(contactId);
  // O cartão monta DUAS vezes na conversa (painel xl, oculto mas montado, e o
  // diálogo "Ficha"): id fixo fazia o label do diálogo apontar para o select oculto.
  const idDoSeletor = useId();

  // `__sem_dono__` é o sentinela de "sem dono" no select nativo (a opção de valor
  // vazio existe no HTML, mas o sentinela deixa o estado explícito no código).
  const [selecionado, setSelecionado] = useState<string>("__sem_dono__");
  const donoAtual = carteira.data?.dono_user_id ?? null;

  useEffect(() => {
    if (carteira.data) setSelecionado(carteira.data.dono_user_id ?? "__sem_dono__");
  }, [carteira.data]);

  const membroDoDono = (membros.data ?? []).find((m) => m.user_id === donoAtual) ?? null;
  const nomeDoDono = membroDoDono?.full_name ?? null;
  const opcoesDeDono = quemPodeSerEscolhido(membros.data, donoAtual);
  const porQueNaoConta =
    membroDoDono?.recebe_atendimento === false ? t("Não recebe atendimento") : t("Não conta: saiu da equipe ou só lê");
  const conta = carteira.data?.qualificado === true;
  const selecionadoLimpo = selecionado === "__sem_dono__" ? null : selecionado;
  const mudou = selecionadoLimpo !== donoAtual;

  // Erro de leitura não é "sem dono": afirmar ausência sem ter lido seria mentir.
  if (carteira.isError) return null;

  if (variante === "topo") {
    return (
      <div
        data-testid="carteira-do-contato"
        data-rd-chat={rd("carteira")}
        className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
      >
        <UsersThree size={14} weight="duotone" aria-hidden className="shrink-0 text-muted-foreground" />
        {!carteira.data ? (
          <Skeleton className="h-5 w-32" />
        ) : (
          <>
            {donoAtual ? (
              <span className="text-muted-foreground" data-testid="carteira-dono">
                {t("Dono da carteira:")}
                {/* Sem seletor, o nome não aparece em lugar nenhum: escrito aqui. */}
                {!podeMudar && (
                  <strong className="ml-1 font-medium text-text" data-testid="carteira-dono-nome">
                    {nomeDoDono ?? t("Membro da equipe")}
                  </strong>
                )}
              </span>
            ) : (
              <span className="text-muted-foreground" data-testid="carteira-vazio">
                {t("Sem dono: o atendimento segue o fluxo de sempre.")}
              </span>
            )}
            {podeMudar && (
              <select
                id={idDoSeletor}
                aria-label={t("Escolha o vendedor dono")}
                // Abaixo de `lg`: 16px (menor que isso o iPhone amplia a tela ao
                // tocar) e um piso de largura, para a linha quebrar em vez de
                // espremer o seletor ao lado da frase.
                className="h-11 min-w-[10rem] flex-1 rounded-md border bg-background px-1.5 text-base lg:h-8 lg:min-w-0 lg:text-xs"
                value={selecionado}
                data-testid="carteira-seletor"
                onChange={(e) => setSelecionado(e.target.value)}
              >
                <option value="__sem_dono__">{t("Sem vendedor dono")}</option>
                {donoAtual && !membroDoDono && (
                  <option value={donoAtual} data-testid="carteira-opcao-dono-atual">
                    {nomeDoDono ?? t("Membro da equipe")}
                  </option>
                )}
                {opcoesDeDono.map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {rotuloDoMembro(m, t)}
                  </option>
                ))}
              </select>
            )}
            {donoAtual && !conta && (
              <Badge variant="warning" data-testid="carteira-dono-inativo">
                {porQueNaoConta}
              </Badge>
            )}
            {podeMudar && mudou && (
              <Button
                size="sm"
                className="h-11 shrink-0 px-2 text-xs lg:h-8"
                disabled={definir.isPending}
                data-testid="carteira-salvar"
                data-rd-chat={rd("carteira-salvar")}
                onClick={() => definir.mutate(selecionadoLimpo)}
              >
                {definir.isPending ? t("Salvando...") : t("Salvar")}
              </Button>
            )}
          </>
        )}
      </div>
    );
  }

  if (variante === "lateral") {
    // Fragmento de propósito: o `<h3>` precisa ser o primeiro filho da
    // `<section>` de quem chama — é o padrão de título de seção da lateral.
    return (
      <>
        <h3 className="text-xs font-semibold text-text" data-testid="carteira-do-contato" data-rd-chat={rd("carteira")}>
          {t("Carteira")}
        </h3>
        {!carteira.data ? (
          <Skeleton className="mt-2 h-8 w-full" />
        ) : (
          <>
            {donoAtual ? (
              <p className="mt-1 text-xs text-muted-foreground" data-testid="carteira-dono">
                {t("O vendedor dono deste cliente.")}
                {/* Sem seletor, o nome não aparece em lugar nenhum: escrito aqui. */}
                {!podeMudar && (
                  <strong className="mt-0.5 block text-sm font-medium text-text" data-testid="carteira-dono-nome">
                    {nomeDoDono ?? t("Membro da equipe")}
                  </strong>
                )}
              </p>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground" data-testid="carteira-vazio">
                {t("Sem dono: o atendimento segue o fluxo de sempre.")}
              </p>
            )}
            {(podeMudar || (donoAtual && !conta)) && (
              <div className="mt-2 flex items-center gap-2" data-rd-chat={rd("carteira-linha")}>
                {podeMudar && (
                  <select
                    id={idDoSeletor}
                    aria-label={t("Escolha o vendedor dono")}
                    className="h-11 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm lg:h-9"
                    value={selecionado}
                    data-testid="carteira-seletor"
                    onChange={(e) => setSelecionado(e.target.value)}
                  >
                    <option value="__sem_dono__">{t("Sem vendedor dono")}</option>
                    {/* O dono fora da lista (saiu da equipe) ou com a lista ainda
                        carregando: sem esta opção o select nativo cai na primeira,
                        e a tela afirmaria "Sem vendedor dono" de quem tem dono. */}
                    {donoAtual && !membroDoDono && (
                      <option value={donoAtual} data-testid="carteira-opcao-dono-atual">
                        {nomeDoDono ?? t("Membro da equipe")}
                      </option>
                    )}
                    {opcoesDeDono.map((m) => (
                      <option key={m.user_id} value={m.user_id}>
                        {rotuloDoMembro(m, t)}
                      </option>
                    ))}
                  </select>
                )}
                {donoAtual && !conta && (
                  <Badge variant="warning" data-testid="carteira-dono-inativo">
                    {porQueNaoConta}
                  </Badge>
                )}
                {podeMudar && mudou && (
                  <Button
                    size="sm"
                    className="h-11 shrink-0 lg:h-9"
                    disabled={definir.isPending}
                    data-testid="carteira-salvar"
                    data-rd-chat={rd("carteira-salvar")}
                    onClick={() => definir.mutate(selecionadoLimpo)}
                  >
                    {definir.isPending ? t("Salvando...") : t("Salvar")}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </>
    );
  }

  return (
    <Card className="p-4" data-testid="carteira-do-contato">
      <div className="flex items-start gap-3">
        <UsersThree size={20} weight="duotone" aria-hidden className="mt-0.5 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{t("Carteira")}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("O vendedor dono deste cliente. Sem dono, o atendimento segue o fluxo de sempre.")}
          </p>

          {!carteira.data ? (
            <Skeleton className="mt-3 h-6 w-40" />
          ) : donoAtual ? (
            <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="carteira-dono">
              <span className="text-sm">
                {t("Dono da carteira:")}{" "}
                <strong>{nomeDoDono ?? t("Membro da equipe")}</strong>
              </span>
              {!conta && (
                <Badge variant="warning" data-testid="carteira-dono-inativo">
                  {porQueNaoConta}
                </Badge>
              )}
            </div>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground" data-testid="carteira-vazio">
              {t("Sem vendedor dono. O atendimento segue o fluxo de sempre.")}
            </p>
          )}

          {podeMudar && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <div className="space-y-1">
                <Label htmlFor={idDoSeletor}>{t("Escolha o vendedor dono")}</Label>
                {/* Select NATIVO, como o das telas de cobrança e agenda: o dono é um
                    punhado de ids e o rótulo é o nome do membro — a lista não pede
                    um combobox com busca, e um `<select>` é alcançável por teclado
                    e leitor de tela sem mais uma camada de JS. */}
                <select
                  id={idDoSeletor}
                  className="h-11 w-full lg:h-9 max-w-xs rounded-md border bg-background px-2 text-sm"
                  value={selecionado}
                  data-testid="carteira-seletor"
                  onChange={(e) => setSelecionado(e.target.value)}
                >
                  <option value="__sem_dono__">{t("Sem vendedor dono")}</option>
                  {opcoesDeDono.map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {rotuloDoMembro(m, t)}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                size="sm"
                disabled={!mudou || definir.isPending}
                data-testid="carteira-salvar"
                onClick={() => definir.mutate(selecionadoLimpo)}
              >
                {definir.isPending ? t("Salvando...") : t("Salvar carteira")}
              </Button>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
