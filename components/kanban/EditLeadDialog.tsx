"use client";
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useItensDoNegocio } from "@/hooks/leads/useItensDoNegocio";
import type { Lead } from "@/lib/types/leads";
import { MOEDA_PADRAO, simboloDaMoeda } from "@/lib/money";
import { EditorDeEtiquetasDoNegocio } from "@/components/kanban/EditorDeEtiquetasDoNegocio";
import { useDealFieldsForm, type DealFormValues } from "./useDealFieldsForm";
import { EcoDoValor } from "./EcoDoValor";

/**
 * As etiquetas do negócio SAÍRAM deste formulário (#2979): quem as edita é o
 * `EditorDeEtiquetasDoNegocio`, que grava na hora (no contato, ou no negócio
 * sem contato). Manter um
 * `tagsRaw` aqui seria pior do que redundância — "Salvar" reenviaria a lista
 * carregada na abertura do diálogo e DESFARIA em silêncio a etiqueta que a
 * pessoa acabou de criar no editor.
 */
interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  lead: Lead;
  pipelineId: string;
}

export function EditLeadDialog({ open, onOpenChange, lead, pipelineId }: Props) {
  const t = useT();
  const org = useActiveOrg();
  // A moeda do negócio JÁ GRAVADO vence: trocar a moeda da empresa não
  // reescreve o que nasceu antes, e o cartão e o dossiê mostram a persistida.
  const moedaDoValor = lead.currency ?? org?.currency ?? MOEDA_PADRAO;
  // Com produtos no negócio o valor é a soma deles (migration 0972): o campo vira
  // leitura e o valor não é enviado. Os produtos se mexem na ficha (dossiê).
  const itens = useItensDoNegocio(open ? lead.id : null);
  // Com vendas registradas, a soma é a delas (migration 1305), e vence a dos produtos.
  const valorPelasVendas = lead.valor_pelas_vendas === true;
  const valorPelosProdutos = valorPelasVendas || (itens.data?.length ?? 0) > 0;

  const { form, save, isPending } = useDealFieldsForm(lead, pipelineId, moedaDoValor, valorPelosProdutos, open);

  async function onSubmit(values: DealFormValues) {
    const result = await save(values);
    // Quem digitou enquanto salvava continua com o diálogo aberto e o rascunho nele.
    if (result && !result.hasDraft) onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Editar negócio")}</DialogTitle>
          <DialogDescription>
            {t("Atualize os campos. Mover de etapa ou marcar ganho/perdido tem opções próprias.")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="title">{t("Título")}</Label>
            <Input
              id="title"
              {...form.register("title", { required: true, minLength: 2 })}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="description">{t("Descrição")}</Label>
            <Textarea id="description" rows={3} {...form.register("description")} />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              {/* O rótulo segue a moeda do NEGÓCIO (a organização é a reserva):
                  `R$` em duro mentia para quem opera em euro. */}
              <Label htmlFor="valueReais">{t("Valor")} ({simboloDaMoeda(moedaDoValor)})</Label>
              <Input
                id="valueReais"
                inputMode="decimal"
                placeholder="0,00"
                readOnly={valorPelosProdutos}
                {...form.register("valueReais")}
              />
              {valorPelosProdutos ? (
                <p className="text-xs text-muted-foreground">
                  {valorPelasVendas
                    ? t("Soma das vendas registradas neste negócio. Para mudar, abra a ficha.")
                    : t("Soma dos produtos deste negócio. Para mudar, abra a ficha.")}
                </p>
              ) : (
                <EcoDoValor control={form.control} moeda={moedaDoValor} />
              )}
              {form.formState.errors.valueReais && (
                <p className="text-xs text-error-fg">
                  {form.formState.errors.valueReais.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="expected_close_date">{t("Fechamento previsto")}</Label>
              <Input
                id="expected_close_date"
                type="date"
                {...form.register("expected_close_date")}
              />
            </div>
          </div>

          {/* A MENSALIDADE (fatia 1 da #3602): o negócio de setup + mensalidade
              aparece com os dois valores no card, e este é o lugar de mudá-los.
              Apagar o valor recorrente limpa periodicidade e duração junto. */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="valorRecorrenteReais">
                {t("Valor recorrente (mensal)")} ({simboloDaMoeda(moedaDoValor)})
              </Label>
              <Input
                id="valorRecorrenteReais"
                inputMode="decimal"
                placeholder="0,00"
                {...form.register("valorRecorrenteReais")}
              />
              <EcoDoValor
                control={form.control}
                moeda={moedaDoValor}
                campo="valorRecorrenteReais"
              />
              {form.formState.errors.valorRecorrenteReais && (
                <p className="text-xs text-error-fg">
                  {form.formState.errors.valorRecorrenteReais.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="recorrenciaMeses">{t("Duração (meses)")}</Label>
              <Input
                id="recorrenciaMeses"
                inputMode="numeric"
                placeholder={t("sem prazo")}
                {...form.register("recorrenciaMeses")}
              />
              {form.formState.errors.recorrenciaMeses && (
                <p className="text-xs text-error-fg">
                  {form.formState.errors.recorrenciaMeses.message}
                </p>
              )}
            </div>
          </div>

          {/* As etiquetas: as do CONTATO quando o negócio tem contato (parte 2a da
              unificação), as do próprio negócio quando não tem — ver o componente. */}
          <EditorDeEtiquetasDoNegocio lead={lead} pipelineId={pipelineId} orgId={org?.orgId ?? ""} />

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? t("Salvando…") : t("Salvar")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
