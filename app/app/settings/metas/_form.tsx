"use client";

/**
 * O cadastro da meta mensal (issue #3025, fatia 1).
 *
 * Um mês e um número. O formulário não escolhe o indicador nem o funil: nesta
 * fatia o indicador é um só (vendas ganhas) e o escopo é a empresa — oferecer um
 * seletor com uma opção seria prometer o que a fatia seguinte traz.
 *
 * Cada recusa vira uma frase que diz O QUE FAZER, como as vizinhas de
 * Configurações: "forbidden_role" mandaria um atendente tentar de novo para
 * falhar igual, então ela diz quem pode.
 *
 * ─── De quem é a meta (migration 1052, do repositório oficial) ─────────────
 * A empresa ou um vendedor. O seletor oferece só quem ESTÁ na equipe com papel
 * agent+ (`/api/v1/team/assignable`): revogado e leitor não aparecem. Se a
 * pessoa sair com a tela aberta, a recusa do servidor diz o motivo e o salvar
 * fica travado até escolher outra pessoa ou a empresa. Trocar o dono repõe os
 * campos com o que está gravado para ELE — nunca carrega o número de outro dono.
 * Meta por funil não é oferecida (decisão do produto).
 */
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { definirMetaMensal } from "@/app/actions/settings/definirMetaMensal";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { useT } from "@/hooks/i18n/useT";
import { centavosDoTexto, textoDosCentavos } from "@/lib/metas/receita";
import { useMarcaDosAjustes } from "@/lib/redesign/ajustes";

/** O símbolo da moeda ("R$", "$", "€") para o rótulo do campo; o código se não houver. */
function simboloDaMoeda(moeda: string, tag: string): string {
  try {
    const parte = new Intl.NumberFormat(tag, { style: "currency", currency: moeda })
      .formatToParts(0)
      .find((p) => p.type === "currency");
    return parte?.value ?? moeda;
  } catch {
    return moeda;
  }
}

const ERRO_EM_PORTUGUES: Record<string, string> = {
  validation_failed: "Confira os campos: o mês e a meta precisam estar preenchidos.",
  unauthenticated: "Sua sessão expirou. Entre de novo.",
  forbidden_tenant: "Você não está em nenhuma organização ativa.",
  forbidden_role: "Só quem administra a empresa pode definir a meta.",
  vendedor_fora_da_equipe: "Essa pessoa não faz mais parte da equipe. Escolha outra pessoa ou a empresa.",
  erro_ao_gravar: "Não consegui gravar a meta agora. Tente de novo em instantes.",
};

/** Valor do seletor quando a meta é da empresa (o vendedor é o id puro). */
const EMPRESA = "empresa";

/** Uma meta já gravada no mês em que a página abriu (sem funil). */
export interface MetaGravada {
  /** Nulo = meta da empresa. */
  vendedor_id: string | null;
  indicador: "vendas_ganhas" | "receita_ganha";
  alvo: number | null;
  alvo_cents: number | null;
}

export function FormularioDaMeta({
  mes,
  metas = [],
  moeda = "BRL",
}: {
  mes: string;
  /** As metas gravadas do mês `mes` (empresa e vendedores). */
  metas?: readonly MetaGravada[];
  moeda?: string;
}) {
  const rd = useMarcaDosAjustes();
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const equipe = useAssignableMembers(true);

  const [periodo, setPeriodo] = useState(mes);
  const [dono, setDono] = useState<string>(EMPRESA);
  const vendedorId = dono === EMPRESA ? null : dono;

  // O que está gravado para um dono no mês em que a página abriu. Em outro mês
  // a página não leu nada: o campo começa vazio (como antes do seletor).
  function gravadas(paraDono: string | null, noPeriodo: string) {
    const doDono = noPeriodo === mes ? metas.filter((m) => m.vendedor_id === paraDono) : [];
    return {
      alvo: doDono.find((m) => m.indicador === "vendas_ganhas")?.alvo ?? null,
      alvoCents: doDono.find((m) => m.indicador === "receita_ganha")?.alvo_cents ?? null,
    };
  }
  const atuais = gravadas(vendedorId, periodo);
  const alvoAtual = atuais.alvo;
  const alvoReceitaAtualCents = atuais.alvoCents;

  const [alvo, setAlvo] = useState(() => {
    const inicial = gravadas(null, mes).alvo;
    return inicial === null ? "" : String(inicial);
  });
  const [receita, setReceita] = useState(() => textoDosCentavos(gravadas(null, mes).alvoCents));

  /** Trocar o dono repõe os campos com o que está gravado para ELE. */
  function trocarDono(novo: string) {
    setDono(novo);
    const deles = gravadas(novo === EMPRESA ? null : novo, periodo);
    setAlvo(deles.alvo === null ? "" : String(deles.alvo));
    setReceita(textoDosCentavos(deles.alvoCents));
  }

  // Quem o servidor recusou como fora da equipe some do seletor na hora; quando
  // a lista recarregada chega, ela é quem manda.
  const [recusa, setRecusa] = useState<{ ids: ReadonlySet<string>; lista: unknown }>(() => ({
    ids: new Set(),
    lista: undefined,
  }));
  const recusados: ReadonlySet<string> = recusa.lista === equipe.data ? recusa.ids : new Set();
  const naEquipe = (equipe.data ?? []).filter((m) => !recusados.has(m.user_id));
  const vendedorSaiu =
    vendedorId !== null &&
    (recusados.has(vendedorId) ||
      (equipe.data !== undefined && !naEquipe.some((m) => m.user_id === vendedorId)));

  // Cada campo é opcional, mas ao menos um precisa ser válido. Campo preenchido
  // e inválido trava o salvar: gravar só o outro em silêncio esconderia o erro.
  const numero = Number.parseInt(alvo, 10);
  const vendasPreenchida = alvo.trim() !== "";
  const vendasValida = Number.isInteger(numero) && numero > 0;
  const receitaCents = centavosDoTexto(receita);
  const receitaPreenchida = receita.trim() !== "";
  const podeSalvar =
    !vendedorSaiu &&
    /^\d{4}-\d{2}$/.test(periodo) &&
    (vendasPreenchida || receitaPreenchida) &&
    (!vendasPreenchida || vendasValida) &&
    (!receitaPreenchida || receitaCents !== null);

  function salvar(evento: React.FormEvent) {
    evento.preventDefault();
    if (vendedorSaiu) {
      toast.error(t("Essa pessoa não faz mais parte da equipe. Escolha outra pessoa ou a empresa."));
      return;
    }
    if (!podeSalvar) {
      toast.error(t("Informe um mês e uma meta maior que zero."));
      return;
    }
    startTransition(async () => {
      const resultados = [];
      if (vendasPreenchida) {
        resultados.push(await definirMetaMensal({ periodo, alvo: numero, vendedor_id: vendedorId }));
      }
      if (receitaPreenchida && receitaCents !== null) {
        resultados.push(
          await definirMetaMensal({
            periodo,
            indicador: "receita_ganha",
            alvo_cents: receitaCents,
            vendedor_id: vendedorId,
          }),
        );
      }
      const falha = resultados.find((r) => !r.ok);
      if (!falha) {
        toast.success(t("Meta salva."));
        router.refresh();
        return;
      }
      const codigo = (falha as { error: string }).error;
      if (codigo === "vendedor_fora_da_equipe" && vendedorId) {
        const lista = equipe.data;
        setRecusa((atual) => ({
          lista,
          ids: new Set(atual.lista === lista ? atual.ids : []).add(vendedorId),
        }));
        void equipe.refetch();
      }
      toast.error(t(ERRO_EM_PORTUGUES[codigo] ?? "Não consegui salvar a meta agora."));
    });
  }

  return (
    <Card data-rd-ajustes={rd("secao")} className="max-w-xl p-6">
      <form onSubmit={salvar} className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <Label htmlFor="periodo">{t("Mês")}</Label>
          <Input
            id="periodo"
            type="month"
            value={periodo}
            onChange={(e) => setPeriodo(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("A meta vale para o mês escolhido, do dia 1º ao último.")}
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="dono-da-meta">{t("De quem é a meta")}</Label>
          <select
            id="dono-da-meta"
            data-rd-ajustes={rd("campo")}
            className="rounded-md border bg-background p-2 text-sm"
            value={dono}
            onChange={(e) => trocarDono(e.target.value)}
          >
            <option value={EMPRESA}>{t("Empresa (todos)")}</option>
            {naEquipe.map((membro) => (
              // O nome é dado da pessoa: não passa por `t()`.
              <option key={membro.user_id} value={membro.user_id}>
                {rotuloDoMembro(membro, t)}
              </option>
            ))}
            {/* Quem saiu com a tela aberta continua escolhido até a troca, marcado. */}
            {vendedorSaiu ? (
              <option value={vendedorId ?? ""} disabled>
                {t("Fora da equipe")}
              </option>
            ) : null}
          </select>
          {vendedorSaiu ? (
            <p role="alert" className="text-xs text-destructive">
              {t("Essa pessoa não faz mais parte da equipe. Escolha outra pessoa ou a empresa.")}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {t(
              "A meta do vendedor soma só os negócios que ele fechou como ganho; a da empresa soma os da empresa inteira. As duas valem juntas.",
            )}
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="alvo">{t("Vendas ganhas no mês")}</Label>
          <Input
            id="alvo"
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={alvo}
            onChange={(e) => setAlvo(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {alvoAtual === null
              ? t("Ainda não há meta para este mês.")
              : t("Salvar de novo corrige a meta deste mês — nada é duplicado.")}
          </p>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="alvo-receita">
            {t("Meta de receita do mês")} ({simboloDaMoeda(moeda, tagDoIdioma)})
          </Label>
          <Input
            id="alvo-receita"
            type="text"
            inputMode="decimal"
            placeholder="0,00"
            value={receita}
            onChange={(e) => setReceita(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {alvoReceitaAtualCents === null
              ? t("Ainda não há meta de receita para este mês.")
              : t("Salvar de novo corrige a meta de receita deste mês — nada é duplicado.")}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Button type="submit" disabled={isPending || !podeSalvar}>
            {isPending ? t("Salvando…") : t("Salvar meta")}
          </Button>
        </div>
      </form>
    </Card>
  );
}
