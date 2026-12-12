"use client";

/**
 * A CASCA DO PAINEL DO CONTATO — TOPO FIXO E QUATRO ABAS (oficial #5472, itens
 * 7 a 10).
 *
 * Este componente NÃO conhece o conteúdo de bloco nenhum: recebe os blocos já
 * montados (`conteudo`, o mesmo mapa `data-modulo` que o painel desenha desde o
 * #3008) e os distribui pelas abas que `lib/inbox/abas-do-contato.ts` declara.
 * A entrega é CASCA e ORDEM: nenhum JSX de bloco é copiado para cá, e nenhuma
 * lógica de bloco é reescrita.
 *
 * ─── Por que o painel inativo usa `lg:hidden`, e não `hidden` ───────────────
 *
 * No celular o painel do contato é a gaveta do `Sheet`, e a regra da casa é que
 * nada que já está na vista suma. Abas que ESCONDEM bloco no celular fariam
 * exatamente isso — quem atende de telefone perderia o bloco de um toque de
 * distância e não saberia que ele existe. Então: abaixo de `lg` os quatro
 * painéis ficam visíveis, empilhados, e a barra de abas só aparece no
 * computador. `hidden` (atributo) tiraria o bloco da árvore de acessibilidade
 * nos DOIS tamanhos — é por isso que a classe leva o prefixo de breakpoint.
 *
 * ─── Aba sem bloco visível some ─────────────────────────────────────────────
 *
 * Um módulo desligado em "Personalizar lateral" não aparece em aba nenhuma, e a
 * aba que fica sem nenhum bloco (nem destaque) sai da barra e dos painéis — uma
 * aba vazia seria um beco.
 *
 * ─── Acessibilidade ────────────────────────────────────────────────────────
 *
 * A barra usa o `Tabs` do app (`components/ui/tabs`) — setas, Home e End vêm do
 * Radix. Cada gatilho declara `aria-controls` para o `id` do seu painel, e cada
 * painel é `role="tabpanel"` com `aria-labelledby` do gatilho: `id` e
 * `aria-controls` são nossos (o Radix deixa sobrescrever), para que o painel
 * exista MESMO quando não é o ativo — é ele que o celular mostra.
 *
 * ─── Redesign v2 ───────────────────────────────────────────────────────────
 *
 * Marcas `rd(...)` próprias (`ficha-fixo`, `ficha-abas`, `ficha-aba`,
 * `ficha-painel`); o visual vem do CSS em `app/globals.css`. As marcas que a
 * ficha já tinha (`ficha-topo` e as dos blocos) continuam no mesmo elemento.
 */

import { useId, useState, type ReactNode } from "react";

import { useMarcaDoChat } from "@/components/inbox/redesign/marca";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useT } from "@/hooks/i18n/useT";
import {
  ABAS_DO_CONTATO,
  LUGAR_DO_BLOCO,
  blocosDoTopo,
  type AbaDoContato,
} from "@/lib/inbox/abas-do-contato";
import type { IdModuloDaLateral, ModuloDaLateral } from "@/lib/inbox/modulos-da-lateral";
import { cn } from "@/lib/utils";

interface Props {
  /** A faixa que já existia no painel (personalizar módulos, recolher). */
  topo: ReactNode;
  /** A identidade do contato (avatar, nome, telefone) — também fixa. */
  identidade: ReactNode;
  /** Avisos que convivem com o conteúdo (ex.: leitura desatualizada). */
  aviso?: ReactNode;
  /** Ordem e visibilidade escolhidas pela pessoa (#3008). */
  modulos: readonly ModuloDaLateral[];
  /** O bloco já montado de cada módulo — o mesmo mapa do painel. */
  conteudo: Record<IdModuloDaLateral, ReactNode>;
  /** O que uma aba mostra acima dos seus blocos (o negócio em destaque). */
  destaques?: Partial<Record<AbaDoContato, ReactNode>>;
  /** Aba aberta no primeiro paint. */
  abaInicial?: AbaDoContato;
}

export function PainelDoContatoAbas({
  topo,
  identidade,
  aviso,
  modulos,
  conteudo,
  destaques,
  abaInicial = "resumo",
}: Props) {
  const t = useT();
  const rd = useMarcaDoChat();
  const [aba, setAba] = useState<AbaDoContato>(abaInicial);
  // `useId` evita colisão quando o painel monta duas vezes (painel xl + gaveta).
  const base = useId();
  const idDoGatilho = (a: AbaDoContato) => `${base}-aba-${a}`;
  const idDoPainel = (a: AbaDoContato) => `${base}-painel-${a}`;

  const visiveis = modulos.filter((modulo) => modulo.visivel);
  const noTopo = blocosDoTopo().filter((id) => visiveis.some((modulo) => modulo.id === id));

  /** Os módulos visíveis de uma aba, na ordem da PESSOA (`modulos`), sem o topo. */
  const modulosDaAba = (declarada: AbaDoContato) =>
    visiveis.filter((modulo) => LUGAR_DO_BLOCO[modulo.id].aba === declarada && !LUGAR_DO_BLOCO[modulo.id].noTopo);

  // Aba sem módulo visível e sem destaque não existe: nem gatilho, nem painel.
  const abasComConteudo = ABAS_DO_CONTATO.filter(
    (declarada) => modulosDaAba(declarada.id).length > 0 || Boolean(destaques?.[declarada.id]),
  );
  // A aba aberta pode ter sumido (módulo desligado com ela aberta): cai na primeira que sobra.
  const abaAtiva: AbaDoContato = abasComConteudo.some((d) => d.id === aba)
    ? aba
    : (abasComConteudo[0]?.id ?? aba);

  return (
    <Tabs
      value={abaAtiva}
      onValueChange={(valor) => setAba(valor as AbaDoContato)}
      // `contents`: a raiz do Radix não entra na pilha do `<aside>`, então o
      // `gap-4` entre os blocos continua sendo o de antes.
      className="contents"
    >
      {/*
        O TOPO FIXO: o que não pode rolar para fora — personalizar, recolher, a
        identidade do contato, a carteira e a barra de abas. `sticky` no mesmo
        `top-0` da faixa que já existia; o `-mx-4 -mt-4` estica até a borda do
        painel, cancelando o `padding` do `<aside>` (no v2 o CSS zera isso).
      */}
      <div
        data-testid="inbox-topo-do-contato"
        data-rd-chat={rd("ficha-fixo")}
        className="sticky top-0 z-10 -mx-4 -mt-4 flex shrink-0 flex-col gap-2 border-b border-border bg-background px-4 pt-1 pb-2"
      >
        {topo}
        {identidade}
        {noTopo.map((id) => (
          <div key={id} data-modulo={id} className="contents">
            {conteudo[id]}
          </div>
        ))}
        {/*
          A barra só no computador: no celular os painéis ficam todos visíveis
          (abaixo), e uma barra que não esconde nada seria só ruído.
        */}
        {abasComConteudo.length > 0 && (
          <TabsList
            className="hidden w-full justify-start lg:flex"
            data-testid="inbox-abas-do-contato"
            data-rd-chat={rd("ficha-abas")}
          >
            {abasComConteudo.map((declarada) => (
              <TabsTrigger
                key={declarada.id}
                value={declarada.id}
                id={idDoGatilho(declarada.id)}
                // Sobrescreve o `aria-controls` do Radix (que apontaria para um
                // `TabsContent` inexistente): o painel é nosso, e existe sempre.
                aria-controls={idDoPainel(declarada.id)}
                data-aba-botao={declarada.id}
                data-rd-chat={rd("ficha-aba")}
                className="flex-1 px-2 text-xs"
              >
                {t(declarada.rotulo)}
              </TabsTrigger>
            ))}
          </TabsList>
        )}
      </div>

      {aviso}

      {abasComConteudo.map((declarada) => {
        const ativa = declarada.id === abaAtiva;
        return (
          <div
            key={declarada.id}
            id={idDoPainel(declarada.id)}
            role="tabpanel"
            data-aba={declarada.id}
            data-estado={ativa ? "ativa" : "inativa"}
            data-rd-chat={rd("ficha-painel")}
            aria-labelledby={idDoGatilho(declarada.id)}
            className={cn("flex flex-col gap-4", !ativa && "lg:hidden")}
          >
            {destaques?.[declarada.id]}
            {modulosDaAba(declarada.id).map((modulo) => (
              <div key={modulo.id} data-modulo={modulo.id} className="contents">
                {conteudo[modulo.id]}
              </div>
            ))}
          </div>
        );
      })}
    </Tabs>
  );
}
