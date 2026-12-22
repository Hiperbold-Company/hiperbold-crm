"use client";

import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { usePermission } from "@/hooks/auth/AuthProvider";
import { useEditLead } from "@/hooks/kanban/useUpdateLead";
import type { Lead } from "@/lib/types/leads";
import { updateLeadSchema, type UpdateLeadInput } from "@/lib/schemas/leads";
import { MOEDA_PADRAO, parseReaisToCents, simboloDaMoeda } from "@/lib/money";
import { soChavesAlteradas } from "@/lib/leads/custom-fields-so-diff";
import { CustomFieldsEditor, type CustomFieldDef } from "@/components/contacts/CustomFieldsEditor";
import { agruparCampos, ROTULO_DO_GRUPO, type GrupoDeCampo } from "@/lib/leads/grupo-do-campo";
import { EditorDeEtiquetasDoNegocio } from "@/components/kanban/EditorDeEtiquetasDoNegocio";
import { lerRecorrenciaDoFormulario } from "@/lib/leads/valor-recorrente";
import { CaretDown, CaretRight } from "@/lib/ui/icons";
import { EcoDoValor } from "./EcoDoValor";
import { useVendasDoNegocio } from "@/hooks/leads/useVendasDoNegocio";
import { somaDasVendas } from "@/lib/schemas/lead-vendas";
import { ItensDoNegocio } from "./ItensDoNegocio";
import type { CampoConfirmadoDoDocumento } from "./RevisaoDoDocumento";

/**
 * As etiquetas do negócio SAÍRAM deste formulário (#2979): quem as edita é o
 * `EditorDeEtiquetasDoNegocio`, que grava na hora (no contato, ou no negócio
 * sem contato). Manter um
 * `tagsRaw` aqui seria pior do que redundância — "Salvar" reenviaria a lista
 * carregada na abertura do dossiê e DESFARIA em silêncio a etiqueta que a
 * pessoa acabou de criar no editor.
 */
interface FormShape {
  title: string;
  description: string;
  valueReais: string;
  /** Mensalidade e duração do contrato (fatia 1 da #3602), em texto. */
  valorRecorrenteReais: string;
  recorrenciaMeses: string;
  expected_close_date: string;
}

export interface ControleDosCamposDoNegocio {
  confirmarCampo: (confirmado: CampoConfirmadoDoDocumento) => void;
}

interface Props {
  lead: Lead;
  pipelineId: string;
  fieldDefs?: CustomFieldDef[];
  /** Quando o salvamento dá certo. O dossiê NÃO fecha aqui — ver abaixo. */
  onSaved?: () => void;
  /** O dossiê não tem "cancelar"; o diálogo tem. */
  onCancel?: () => void;
  /** Confirmação externa do próprio card: preserva os outros campos em edição. */
  controle?: Ref<ControleDosCamposDoNegocio>;
}

function centsToReais(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  return (cents / 100).toFixed(2).replace(".", ",");
}

/** Duração em meses como texto (`null` = sem prazo, que é o campo vazio). */
function mesesComoTexto(meses: number | null | undefined): string {
  return meses === null || meses === undefined ? "" : String(meses);
}

/**
 * Os campos do lead — extraídos do `EditLeadDialog` para o dossiê usar os
 * MESMOS, em vez de uma cópia que diverge no mês.
 *
 * `onSaved` existe para o dossiê NÃO FECHAR ao salvar: quem edita precisa ver a
 * atividade que acabou de gerar entrar na timeline. Fechar esconderia o
 * registro justamente de quem o produziu — a funcionalidade que prova "sua ação
 * fica registrada" provaria isso para todo mundo menos para o autor.
 */
export function LeadFieldsForm({ lead, pipelineId, fieldDefs = [], onSaved, onCancel, controle }: Props) {
  const t = useT();
  const org = useActiveOrg();
  // A moeda do negócio JÁ GRAVADO vence: trocar a moeda da empresa não
  // reescreve o que nasceu antes, e o cartão e o dossiê mostram a persistida.
  const moedaDoValor = lead.currency ?? org?.currency ?? MOEDA_PADRAO;
  const edit = useEditLead(pipelineId);
  const [customFields, setCustomFields] = useState<Record<string, unknown>>(lead.custom_fields ?? {});
  // A RÉGUA do diff (issue #2132): o valor carregado ao abrir. Só o que a
  // pessoa mudar daqui vai viajar — devolver o objeto inteiro sobrescrevia o
  // que outra pessoa (ou o MCP `crm_update_lead`) mudou com a ficha aberta.
  const [camposCarregados, setCamposCarregados] = useState<Record<string, unknown>>(
    lead.custom_fields ?? {},
  );
  // O VALOR É A SOMA DOS PRODUTOS quando o negócio tem produtos (gatilho do banco,
  // migration 0972). `null` = sem produtos (ou a lista ainda não chegou): o valor é
  // o que a pessoa digita, como sempre foi.
  const podeEditarItens = usePermission("lead.items.edit");
  const [somaDosProdutos, setSomaDosProdutos] = useState<number | null>(null);
  const ultimaSoma = useRef<number | null>(null);
  // Com VENDAS registradas o valor é a soma delas (migration 1305) e não se digita nem se envia. Só volta
  // a ser digitado quando o negócio relido diz que não há mais venda: aí o campo recebe o valor de volta.
  const vendas = useVendasDoNegocio(lead.id);
  const valorPelasVendas = lead.valor_pelas_vendas === true || (vendas.data?.length ?? 0) > 0;
  const somaDasVendasDoNegocio =
    vendas.data && vendas.data.length > 0 ? somaDasVendas(vendas.data) : lead.value_cents;

  const form = useForm<FormShape>({
    defaultValues: {
      title: lead.title,
      description: lead.description ?? "",
      valueReais: centsToReais(lead.value_cents),
      valorRecorrenteReais: centsToReais(lead.recurring_value_cents),
      recorrenciaMeses: mesesComoTexto(lead.recurring_months),
      expected_close_date: lead.expected_close_date ?? "",
    },
  });

  useEffect(() => {
    form.reset({
      title: lead.title,
      description: lead.description ?? "",
      valueReais: centsToReais(lead.value_cents),
      valorRecorrenteReais: centsToReais(lead.recurring_value_cents),
      recorrenciaMeses: mesesComoTexto(lead.recurring_months),
      expected_close_date: lead.expected_close_date ?? "",
    });
    setCustomFields(lead.custom_fields ?? {});
    setCamposCarregados(lead.custom_fields ?? {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead.id]);

  const tinhaVendas = useRef(valorPelasVendas);
  useEffect(() => {
    if (tinhaVendas.current && !valorPelasVendas) form.setValue("valueReais", centsToReais(lead.value_cents));
    tinhaVendas.current = valorPelasVendas;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valorPelasVendas]);

  useImperativeHandle(controle, () => ({
    confirmarCampo(confirmacao) {
      // A confirmação pode terminar depois de a pessoa abrir outro card.
      if (confirmacao.leadId !== lead.id) return;
      const { campo, valor } = confirmacao;
      // O evento já gravou este valor: atualiza o campo e a régua do diff,
      // preservando os outros rascunhos. Não remonta o formulário (#2132).
      setCustomFields((atuais) => ({ ...atuais, [campo]: valor }));
      setCamposCarregados((atuais) => ({ ...atuais, [campo]: valor }));
    },
  }), [lead.id]);

  /**
   * O total dos produtos mudou. Com produtos, o campo mostra a soma; quando o
   * ÚLTIMO produto sai, o campo volta a ser editável com o último total — o
   * banco não zera o valor (migration 0972), e a ficha não pode mostrar outro.
   */
  function aoMudarOTotalDosProdutos(total: number | null) {
    if (total !== null) form.setValue("valueReais", centsToReais(total));
    else if (ultimaSoma.current !== null) form.setValue("valueReais", centsToReais(ultimaSoma.current));
    ultimaSoma.current = total;
    setSomaDosProdutos(total);
  }

  async function onSubmit(values: FormShape) {
    const reais = values.valueReais.trim();
    let valueCents: number | null = null;
    if (!valorPelasVendas && somaDosProdutos === null && reais.length > 0) {
      // A MESMA moeda que o rótulo do campo mostra ao lado («Valor ($)»): é ela
      // que decide se a vírgula é decimal ou separador de milhar (#3331).
      valueCents = parseReaisToCents(reais, moedaDoValor);
      if (valueCents === null) {
        form.setError("valueReais", { message: t("Valor inválido") });
        return;
      }
    }

    // O RECORRENTE (fatia 1 da #3602) — a régua compartilhada com o diálogo de
    // criação e com o de edição; aqui também vai sempre, para apagar o campo
    // significar "não tem mais mensalidade".
    // Apagar a mensalidade de um negócio que a TINHA leva a duração junto: é a
    // regra 1 do trio, a mesma do servidor (`recorrenciaParaGravar`). Duração
    // digitada num negócio que nunca teve mensalidade segue sendo recusa.
    const apagouAMensalidade =
      lead.recurring_value_cents != null && values.valorRecorrenteReais.trim() === "";
    const leitura = lerRecorrenciaDoFormulario(
      values.valorRecorrenteReais,
      apagouAMensalidade ? "" : values.recorrenciaMeses,
      moedaDoValor,
    );
    if (!leitura.ok) {
      form.setError(leitura.campo === "valor" ? "valorRecorrenteReais" : "recorrenciaMeses", {
        message:
          leitura.motivo === "valor_invalido"
            ? t("Valor inválido")
            : leitura.motivo === "duracao_invalida"
              ? t("Duração inválida")
              : t("Informe a mensalidade para usar a duração"),
      });
      return;
    }

    const patch: Record<string, unknown> = {
      title: values.title.trim(),
      description: values.description.trim() ? values.description.trim() : null,
      // Com produtos o valor é a soma deles, que o banco mantém: não se envia.
      ...(!valorPelasVendas && somaDosProdutos === null ? { value_cents: valueCents } : {}),
      ...leitura.trio,
      expected_close_date: values.expected_close_date || null,
      // Só o que a pessoa alterou (issue #2132) — o merge continua do servidor.
      ...(fieldDefs.length > 0
        ? { custom_fields: soChavesAlteradas(camposCarregados, customFields) }
        : {}),
    };

    const parsed = updateLeadSchema.safeParse(patch);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      toast.error(first?.message ?? t("Dados inválidos"));
      return;
    }

    try {
      await edit.mutateAsync({
        leadId: lead.id,
        patch: parsed.data as UpdateLeadInput,
      });
      // O que acabou de gravar vira a nova régua: o segundo salvamento não
      // reenvia o primeiro, e uma limpeza alheia no intervalo não é atropelada.
      setCamposCarregados({ ...customFields });
      toast.success(t("Negócio atualizado"));
      onSaved?.();
    } catch {
      // toast already shown
    }
  }


  return (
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

        <ItensDoNegocio
          leadId={lead.id}
          pipelineId={pipelineId}
          moeda={lead.currency ?? null}
          podeEditar={podeEditarItens}
          onTotalChange={aoMudarOTotalDosProdutos}
        />

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-2">
            {/* O rótulo segue a moeda do NEGÓCIO (a organização é a reserva):
                  `R$` em duro mentia para quem opera em euro. */}
            <Label htmlFor="valueReais">{t("Valor")} ({simboloDaMoeda(moedaDoValor)})</Label>
            {valorPelasVendas ? (
              <Input
                id="valueReais"
                readOnly
                className="bg-muted/40"
                value={centsToReais(somaDasVendasDoNegocio)}
              />
            ) : (
              <Input
                id="valueReais"
                inputMode="decimal"
                placeholder="0,00"
                readOnly={somaDosProdutos !== null}
                className={somaDosProdutos !== null ? "bg-muted/40" : undefined}
                {...form.register("valueReais")}
              />
            )}
            {valorPelasVendas ? (
              <p className="text-xs text-muted-foreground" data-testid="valor-pelas-vendas">
                {t("Soma das vendas registradas neste negócio.")}
              </p>
            ) : somaDosProdutos !== null ? (
              <p className="text-xs text-muted-foreground" data-testid="valor-pela-soma">
                {t("Soma dos produtos deste negócio.")}
              </p>
            ) : (
              <EcoDoValor control={form.control} moeda={moedaDoValor} />
            )}
            {form.formState.errors.valueReais && (
              <p className="text-xs text-error-fg">
                {t(form.formState.errors.valueReais.message ?? "")}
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

        {/* A MENSALIDADE (fatia 1 da #3602) no dossiê: o mesmo par de campos do
            diálogo do funil, com a mesma leitura — quem edita o negócio da
            conversa não deveria precisar abrir o quadro para corrigir o
            contrato. */}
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

        {agruparCampos(fieldDefs).map((bloco) => (
          <BlocoDeCampos
            // `lead.id` na chave: ao trocar de negócio o bloco recomeça no estado
            // inicial (recolhido, ou aberto se o funil exige algum campo dele).
            key={`${bloco.grupo}:${lead.id}`}
            grupo={bloco.grupo}
            campos={bloco.campos}
            valores={customFields}
            onChange={setCustomFields}
            leadId={lead.id}
          />
        ))}

      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={edit.isPending}>
            {t("Cancelar")}
          </Button>
        )}
        <Button type="submit" disabled={edit.isPending}>
          {edit.isPending ? t("Salvando…") : t("Salvar")}
        </Button>
      </div>
    </form>
  );
}

/** O funil exige este campo em algum momento (destaque ou gatilho de etapa/ganho/perda). */
function campoExigido(c: CustomFieldDef): boolean {
  const o = c.obrigatorio_em;
  return Boolean(c.required || (o && ((o.etapas?.length ?? 0) > 0 || o.ao_ganhar || o.ao_perder)));
}

/**
 * Um bloco de campos do funil na ficha: "Dados do lead" e "Rastreamento".
 *
 * "Dados do lead" fica sempre aberto. "Rastreamento" (utm_*, gclid…) nasce
 * RECOLHIDO: são parâmetros que quase ninguém edita à mão, e vinte linhas de
 * utm antes do botão Salvar empurram o que importa para fora da tela. O
 * cabeçalho diz quantos estão preenchidos, para o recolhido não parecer vazio.
 * Abre sozinho se o funil exigir algum campo do bloco (`required` ou `obrigatorio_em`) — esconder o campo que o
 * funil exige faria o erro de salvar apontar para algo invisível.
 *
 * Os valores continuam no estado do formulário (`valores`), recolhido ou não: o
 * Salvar grava os dois blocos de uma vez.
 */
function BlocoDeCampos({
  grupo,
  campos,
  valores,
  onChange,
  leadId,
}: {
  grupo: GrupoDeCampo;
  campos: CustomFieldDef[];
  valores: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  /** O negócio dono dos campos (campo de arquivo sobe para ele). */
  leadId: string;
}) {
  const t = useT();
  const recolhivel = grupo === "rastreamento";
  const exigeAbrir = campos.some(campoExigido);
  const [aberto, setAberto] = useState(!recolhivel || exigeAbrir);
  const preenchidos = campos.filter((c) => {
    const v = valores[c.key];
    return v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);
  }).length;

  return (
    <section
      className="space-y-2 border-t border-border pt-4"
      data-bloco-de-campos={grupo}
      aria-label={t(ROTULO_DO_GRUPO[grupo])}
    >
      {recolhivel ? (
        <button
          type="button"
          onClick={() => setAberto((v) => !v)}
          aria-expanded={aberto}
          className="flex w-full items-center gap-1.5 text-left text-sm font-medium hover:text-text"
        >
          {aberto ? <CaretDown size={12} aria-hidden /> : <CaretRight size={12} aria-hidden />}
          {t(ROTULO_DO_GRUPO[grupo])}
          <span className="text-xs font-normal text-text-muted">
            · {preenchidos}/{campos.length} {t("preenchidos")}
          </span>
        </button>
      ) : (
        <p className="text-sm font-medium">{t(ROTULO_DO_GRUPO[grupo])}</p>
      )}
      {aberto && (
        <CustomFieldsEditor fields={campos} value={valores} onChange={onChange} mode="lead" leadId={leadId} />
      )}
    </section>
  );
}
