"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useConfirmar } from "@/components/ui/confirmar";
import { Skeleton } from "@/components/ui/skeleton";
import { usePapelNaOrganizacao, useUser } from "@/hooks/auth/AuthProvider";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useMutacoesDasVendas, useVendasDoNegocio } from "@/hooks/leads/useVendasDoNegocio";
import { roleAtLeast } from "@/lib/auth/types";
import { rotuloPorQuantidade } from "@/lib/metrics/meta-do-mes";
import { formatValorDoNegocio, MOEDA_PADRAO } from "@/lib/money";
import { useMarcaDoPipeline } from "@/lib/redesign/pipeline";
import { podeExcluirVenda, somaDasVendas, type VendaDoNegocio } from "@/lib/schemas/lead-vendas";
import { Plus, Trash } from "@/lib/ui/icons";

import { RegistrarVendaDialog, type FechamentoDoNegocio } from "./RegistrarVendaDialog";

interface Props {
  leadId: string;
  titulo: string | null;
  moeda: string | null;
  /** `negocios.registrar`. A rota cobra de novo: esconder o controle é cortesia. */
  podeRegistrar: boolean;
  /** "Registrar venda" ligada na empresa. Desligada, a lista e a exclusão ficam; o botão, não. */
  registroLigado: boolean;
  /** O valor do negócio já Ganho que a primeira venda preserva (`fechamentoDoNegocio`). */
  fechamento?: FechamentoDoNegocio | null;
  /** A ficha está aberta? Fechada, nada é pedido ao servidor. */
  aberto: boolean;
}

/** As VENDAS registradas do negócio, dentro da ficha: lista, total e o botão de registrar outra. */
export function VendasDoNegocio({ leadId, titulo, moeda, podeRegistrar, registroLigado, fechamento, aberto }: Props) {
  const t = useT();
  const rd = useMarcaDoPipeline();
  const moedaDoNegocio = moeda ?? MOEDA_PADRAO;
  const vendasQ = useVendasDoNegocio(aberto ? leadId : null);
  const [registrando, setRegistrando] = useState(false);
  const vendas = vendasQ.data;

  return (
    <div className="space-y-3" data-testid="vendas-do-negocio" data-rd-pipeline={rd("vendas")}>
      {vendas ? (
        vendas.length === 0 ? (
          <p className="text-xs text-text-muted" data-testid="vendas-vazio">
            {podeRegistrar && registroLigado
              ? t("Nenhuma venda registrada. Registre a primeira para ela contar na meta, mesmo sem marcar o negócio como ganho.")
              : t("Nenhuma venda registrada neste negócio.")}
          </p>
        ) : (
          <>
            <ul className="divide-y divide-border">
              {vendas.map((venda) => (
                <LinhaDaVenda
                  key={venda.id}
                  venda={venda}
                  moeda={moedaDoNegocio}
                  podeRegistrar={podeRegistrar}
                />
              ))}
            </ul>
            <div
              className="flex items-baseline justify-between gap-2 text-sm"
              data-testid="vendas-total"
              data-rd-pipeline={rd("vendas-total")}
            >
              <span className="text-text-muted">
                {vendas.length} {rotuloPorQuantidade(vendas.length, t("venda"), t("vendas"))}
              </span>
              <span className="font-medium tabular-nums">
                {formatValorDoNegocio(somaDasVendas(vendas), moedaDoNegocio)}
              </span>
            </div>
          </>
        )
      ) : vendasQ.isError ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="text-xs text-destructive">{t("Não foi possível carregar as vendas.")}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:min-h-11"
            onClick={() => void vendasQ.refetch()}
          >
            {t("Tentar novamente")}
          </Button>
        </div>
      ) : (
        <div className="space-y-2" aria-busy="true" data-testid="vendas-carregando">
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-2/3" />
        </div>
      )}

      {podeRegistrar && registroLigado && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="w-full max-md:min-h-11"
          onClick={() => setRegistrando(true)}
          data-testid="abrir-registrar-venda"
          data-rd-pipeline={rd("venda-registrar")}
        >
          <Plus className="size-4" aria-hidden />
          {t("Registrar venda")}
        </Button>
      )}

      {registrando && (
        <RegistrarVendaDialog
          open
          onOpenChange={setRegistrando}
          leadId={leadId}
          titulo={titulo}
          moeda={moeda}
          // Só na primeira venda: depois dela o valor do fechamento já está na lista.
          fechamento={(vendas?.length ?? 0) === 0 ? fechamento : null}
        />
      )}
    </div>
  );
}

function LinhaDaVenda({
  venda,
  moeda,
  podeRegistrar,
}: {
  venda: VendaDoNegocio;
  moeda: string;
  podeRegistrar: boolean;
}) {
  const t = useT();
  const rd = useMarcaDoPipeline();
  const usuario = useUser();
  const papel = usePapelNaOrganizacao();
  const { confirmar } = useConfirmar();
  const { excluir } = useMutacoesDasVendas(venda.lead_id);
  const tagDeIdioma = useTagDeIdioma();
  // `date` do banco não tem fuso: UTC dos dois lados mantém o dia.
  const dia = new Intl.DateTimeFormat(tagDeIdioma, { dateStyle: "short", timeZone: "UTC" }).format(
    new Date(`${venda.data}T00:00:00Z`),
  );
  const valor = formatValorDoNegocio(venda.valor_cents, moeda);
  const ehGerente = papel !== null && roleAtLeast(papel, "manager");
  const podeExcluir = podeRegistrar && podeExcluirVenda(venda, usuario.id, ehGerente);

  async function pedirExclusao() {
    const sim = await confirmar({
      titulo: t("Excluir esta venda?"),
      descricao: t("Ela sai da meta e dos relatórios, e o valor do negócio é refeito."),
      confirmar: t("Excluir venda"),
      perigo: true,
    });
    if (sim) excluir.mutate(venda.id, { onSuccess: () => toast.success(t("Venda excluída")) });
  }

  return (
    <li
      className="flex items-start justify-between gap-2 py-2"
      data-testid="venda-do-negocio"
      data-rd-pipeline={rd("venda-linha")}
    >
      <div className="min-w-0">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-medium tabular-nums">{valor}</span>
          <time dateTime={venda.data} className="text-xs tabular-nums text-text-muted">
            {dia}
          </time>
        </p>
        {venda.do_fechamento ? (
          <p className="mt-0.5 text-xs text-text-muted" data-testid="venda-do-fechamento">
            {t("Valor do fechamento")}
          </p>
        ) : null}
        {venda.observacao ? (
          <p className="mt-0.5 whitespace-pre-wrap break-words text-xs text-text-muted">{venda.observacao}</p>
        ) : null}
      </div>
      {podeExcluir && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="shrink-0 max-md:min-h-11 max-md:min-w-11"
          aria-label={`${t("Excluir venda")}: ${valor}`}
          disabled={excluir.isPending}
          onClick={() => void pedirExclusao()}
          data-testid="venda-excluir"
        >
          <Trash className="size-4" aria-hidden />
        </Button>
      )}
    </li>
  );
}
