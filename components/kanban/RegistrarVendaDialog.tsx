"use client";

import { useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useFusoDaOrganizacao } from "@/hooks/auth/AuthProvider";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useMutacoesDasVendas } from "@/hooks/leads/useVendasDoNegocio";
import { diaNoFuso } from "@/lib/kanban/datas-do-lead";
import { formatValorDoNegocio, MOEDA_PADRAO, parseReaisToCents } from "@/lib/money";
import { useMarcaDoPipeline } from "@/lib/redesign/pipeline";
import {
  TAMANHO_MAXIMO_DA_OBSERVACAO,
  vendaDoNegocioCreateSchema,
} from "@/lib/schemas/lead-vendas";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import type { Lead } from "@/lib/types/leads";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  leadId: string;
  /** O nome do negócio, para a janela dizer de quem é a venda. */
  titulo: string | null;
  moeda: string | null;
  /** O valor que o negócio já Ganho tem hoje, quando esta é a primeira venda dele. */
  fechamento?: FechamentoDoNegocio | null;
}

export interface FechamentoDoNegocio {
  valor_cents: number;
  closed_at: string;
}

/** O valor do fechamento que a primeira venda vai preservar (gatilho da 1305), ou `null`. */
export function fechamentoDoNegocio(
  lead: Pick<Lead, "status" | "value_cents" | "valor_pelas_vendas" | "closed_at">,
): FechamentoDoNegocio | null {
  return lead.status === "won" && !lead.valor_pelas_vendas && lead.closed_at && (lead.value_cents ?? 0) > 0
    ? { valor_cents: lead.value_cents!, closed_at: lead.closed_at }
    : null;
}

/**
 * "Registrar venda": valor, data e observação. Vale em qualquer etapa, e o mesmo negócio aceita várias.
 *
 * Quem usa MONTA este componente só ao abrir: o formulário nasce limpo, com a data de hoje no fuso da
 * empresa (a mesma régua da rota, que recusa data futura).
 */
export function RegistrarVendaDialog({ open, onOpenChange, leadId, titulo, moeda, fechamento }: Props) {
  const t = useT();
  const rd = useMarcaDoPipeline();
  const moedaDoNegocio = moeda ?? MOEDA_PADRAO;
  const fuso = useFusoDaOrganizacao();
  const { registrar } = useMutacoesDasVendas(leadId);
  const [hoje] = useState(() => diaNoFuso(new Date(), fuso) ?? "");
  const [valor, setValor] = useState("");
  const [data, setData] = useState(hoje);
  const [observacao, setObservacao] = useState("");
  const tagDeIdioma = useTagDeIdioma();
  const diaDoFechamento = fechamento
    ? new Intl.DateTimeFormat(tagDeIdioma, {
        dateStyle: "short",
        timeZone: fusoUtilizavel(fuso),
      }).format(new Date(fechamento.closed_at))
    : null;
  // `isPending` só muda no próximo desenho: a trava é o que segura dois cliques no mesmo instante.
  const enviando = useRef(false);

  const centavos = parseReaisToCents(valor, moedaDoNegocio);
  const lida = vendaDoNegocioCreateSchema(hoje).safeParse({ valor_cents: centavos, data, observacao });
  const recusado = (campo: "valor_cents" | "data") =>
    !lida.success && lida.error.issues.some((i) => i.path[0] === campo);
  // O campo vazio não é erro ainda: a mensagem só aparece sobre o que já foi digitado.
  const erroDoValor =
    valor.trim() === "" || !recusado("valor_cents")
      ? null
      : centavos === null
        ? t("Valor inválido")
        : centavos === 0
          ? t("O valor da venda precisa ser maior que zero.")
          : t("Valor alto demais. Confira os dígitos.");
  const erroDaData = !recusado("data")
    ? null
    : data > hoje
      ? t("A data da venda não pode ser no futuro.")
      : t("Data inválida.");

  async function salvar(e: FormEvent) {
    e.preventDefault();
    // O portal do React faz este envio subir até o formulário da ficha.
    e.stopPropagation();
    if (!lida.success || enviando.current) return;
    enviando.current = true;
    try {
      await registrar.mutateAsync(lida.data);
      toast.success(t("Venda registrada"));
      onOpenChange(false);
    } catch {
      // o toast de erro já saiu; a janela fica com o que foi digitado
    } finally {
      enviando.current = false;
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="registrar-venda" data-rd-pipeline={rd("venda-formulario")}>
        <form onSubmit={(e) => void salvar(e)} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("Registrar venda")}</DialogTitle>
            <DialogDescription>
              {titulo ? `${titulo}. ` : null}
              {t("A venda conta na meta e nos relatórios no dia informado, em qualquer etapa do negócio.")}
            </DialogDescription>
          </DialogHeader>

          {fechamento && (
            <p
              className="rounded-md border border-warning bg-warning-bg px-3 py-2 text-xs text-warning-fg"
              data-testid="venda-aviso-fechamento"
            >
              {t("Este negócio já está ganho. O valor dele continua contando no dia do fechamento, e esta venda soma:")}{" "}
              <span className="whitespace-nowrap tabular-nums">
                {formatValorDoNegocio(fechamento.valor_cents, moedaDoNegocio)} ({diaDoFechamento})
              </span>
            </p>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="venda-valor">{t("Valor da venda")}</Label>
            <Input
              id="venda-valor"
              className="max-md:min-h-11"
              inputMode="decimal"
              placeholder="0,00"
              value={valor}
              onChange={(e) => setValor(e.target.value)}
              aria-invalid={erroDoValor ? true : undefined}
              aria-describedby="venda-valor-ajuda"
              autoFocus
            />
            <p
              id="venda-valor-ajuda"
              className={erroDoValor ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
            >
              {erroDoValor
                ? erroDoValor
                : centavos !== null
                  ? formatValorDoNegocio(centavos, moedaDoNegocio)
                  : null}
            </p>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="venda-data">{t("Data da venda")}</Label>
            <Input
              id="venda-data"
              className="max-md:min-h-11"
              type="date"
              max={hoje}
              value={data}
              onChange={(e) => setData(e.target.value)}
              aria-invalid={erroDaData ? true : undefined}
              aria-describedby={erroDaData ? "venda-data-erro" : undefined}
            />
            {erroDaData ? (
              <p id="venda-data-erro" className="text-xs text-destructive">
                {erroDaData}
              </p>
            ) : null}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="venda-observacao">{t("Observação (opcional)")}</Label>
            <Textarea
              id="venda-observacao"
              rows={2}
              maxLength={TAMANHO_MAXIMO_DA_OBSERVACAO}
              placeholder={t("O que foi vendido")}
              value={observacao}
              onChange={(e) => setObservacao(e.target.value)}
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="max-md:min-h-11"
              onClick={() => onOpenChange(false)}
              disabled={registrar.isPending}
            >
              {t("Cancelar")}
            </Button>
            <Button
              type="submit"
              className="max-md:min-h-11"
              disabled={!lida.success || registrar.isPending}
              data-testid="registrar-venda-salvar"
            >
              {registrar.isPending ? t("Salvando…") : t("Registrar venda")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
