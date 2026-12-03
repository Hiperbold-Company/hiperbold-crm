"use client";

/**
 * A ETIQUETA DE CONTATO NOVO NA TELA DE TAGS (porte da 1.132.0 do oficial, #5558;
 * ideia do #5441), com o controle da fase 15 do design.
 *
 * O oficial é um campo de texto livre (vazio = desligado). Aqui é um interruptor
 * mais um seletor das etiquetas que a organização já tem: quem liga não precisa
 * saber a grafia exata, e a etiqueta escolhida é uma que já aparece nas listas e
 * nos filtros. O que se grava é a MESMA string do oficial (a ação normaliza:
 * aparada, minúscula, até 40), e desligar grava vazio.
 *
 * Etiqueta gravada que não está na lista (gravada pela API, ou apagada do
 * vocabulário depois) aparece no seletor como "(fora da lista)", para não sumir
 * da tela. A comparação usa a forma normalizada dos dois lados.
 *
 * Quem aplica a etiqueta é o banco, ao criar a ficha (migration 1086); o texto de
 * ajuda diz de onde vêm as fichas novas e que as antigas ficam como estão,
 * porque "liguei e meus contatos não mudaram" é a primeira dúvida.
 */
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { definirTagDeContatoNovo } from "@/app/actions/settings/definirTagDeContatoNovo";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { normalizarTag } from "@/lib/contacts/tag-normalizada";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { useMarcaDosAjustes } from "@/lib/redesign/ajustes";

const ERRO: Record<string, string> = {
  validation_failed: "A etiqueta passou do tamanho máximo.",
  unauthenticated: "Sua sessão expirou. Entre de novo.",
  forbidden_tenant: "Você não está em nenhuma organização ativa.",
  forbidden_role: "Só um gerente ou administrador pode mudar esta opção.",
  mfa_required: "Confirme o segundo fator para salvar esta mudança.",
  erro_ao_gravar: "Não consegui gravar agora. Tente de novo em instantes.",
};

/** As opções do seletor: as etiquetas existentes, normalizadas, sem repetição, em ordem alfabética. */
export function opcoesDeEtiqueta(existentes: readonly string[]): string[] {
  const unicas = new Set<string>();
  for (const crua of existentes) {
    const tag = normalizarTag(crua);
    if (tag) unicas.add(tag);
  }
  return [...unicas].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

export function TagDeContatoNovoForm({
  tag,
  etiquetas,
  etiquetasFalharam = false,
  idioma,
}: {
  tag: string | null;
  /** As etiquetas da organização (as mesmas linhas que o painel da tela lê). */
  etiquetas: readonly string[];
  /** A leitura das etiquetas falhou: o seletor diz isso, em vez de "crie uma etiqueta". */
  etiquetasFalharam?: boolean;
  idioma: Idioma;
}) {
  const rd = useMarcaDosAjustes();
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const gravada = tag ? normalizarTag(tag) : "";
  const [ligado, setLigado] = useState(gravada !== "");
  const [escolhida, setEscolhida] = useState(gravada);
  const [isPending, startTransition] = useTransition();

  const opcoes = useMemo(() => opcoesDeEtiqueta(etiquetas), [etiquetas]);
  const foraDaLista = escolhida !== "" && !opcoes.includes(escolhida);
  const semEtiquetas = opcoes.length === 0 && !foraDaLista;
  const faltaEscolher = ligado && escolhida === "";

  function salvar(evento: React.FormEvent) {
    evento.preventDefault();
    if (faltaEscolher) return;
    startTransition(async () => {
      const r = await definirTagDeContatoNovo({ tag: ligado ? escolhida : "" });
      if (r.ok) {
        // Espelha o que o servidor normalizou (aparada, minúscula).
        const salva = r.tag ?? "";
        setEscolhida(salva);
        setLigado(salva !== "");
        toast.success(salva ? t("Etiqueta de contato novo salva.") : t("Etiqueta de contato novo desligada."));
        router.refresh();
        return;
      }
      toast.error(t(ERRO[r.error] ?? "Não consegui salvar agora."));
    });
  }

  return (
    <Card data-rd-ajustes={rd("secao")} className="p-6">
      <form onSubmit={salvar} className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">{t("Etiqueta para contato novo")}</h3>
          <p className="max-w-2xl text-xs text-muted-foreground">
            {t(
              "Toda ficha nova recebe esta etiqueta ao nascer: de uma conversa nova no WhatsApp, Instagram ou Messenger, e da importação da agenda do celular ou do histórico de conversas. Contatos que já existem não são tocados.",
            )}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Switch
            id="etiqueta-de-contato-novo-ligada"
            checked={ligado}
            onCheckedChange={setLigado}
            disabled={isPending}
          />
          <Label htmlFor="etiqueta-de-contato-novo-ligada">
            {t("Marcar toda ficha nova com uma etiqueta")}
          </Label>
        </div>

        {ligado ? (
          etiquetasFalharam && semEtiquetas ? (
            <p className="text-sm text-destructive" role="alert">
              {t("Não foi possível carregar as etiquetas agora. Recarregue a página.")}
            </p>
          ) : semEtiquetas ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t("Crie uma etiqueta primeiro, no botão Nova etiqueta.")}
            </p>
          ) : (
            <div className="flex max-w-sm flex-col gap-2">
              <Label htmlFor="etiqueta-de-contato-novo">{t("Etiqueta")}</Label>
              <Select value={escolhida || undefined} onValueChange={setEscolhida} disabled={isPending}>
                <SelectTrigger id="etiqueta-de-contato-novo">
                  <SelectValue placeholder={t("Escolha uma etiqueta")} />
                </SelectTrigger>
                <SelectContent>
                  {foraDaLista ? (
                    <SelectItem value={escolhida}>
                      {escolhida} {t("(fora da lista)")}
                    </SelectItem>
                  ) : null}
                  {opcoes.map((opcao) => (
                    <SelectItem key={opcao} value={opcao}>
                      {opcao}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )
        ) : null}

        <div>
          <Button type="submit" disabled={isPending || faltaEscolher}>
            {isPending ? t("Salvando…") : t("Salvar")}
          </Button>
        </div>
      </form>
    </Card>
  );
}
