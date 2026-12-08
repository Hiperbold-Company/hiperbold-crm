"use client";
/**
 * Editar o rascunho (Spec 12 §6).
 *
 * ═══ Por que esta tela é obrigatória, e não um luxo ═══
 *
 * Sem ela, um erro de digitação no texto não tinha conserto: a API aceitava o
 * PATCH, mas nenhuma tela o oferecia, e duplicar não resolvia — a cópia também
 * não podia ser editada. O caminho real era recriar a campanha do zero, com o
 * público e o ritmo de novo. Medido em produção, no dia em que a feature subiu.
 *
 * ═══ O que esta tela NÃO faz ═══
 *
 * Não edita campanha que já foi preparada. Depois do snapshot, cada destinatário
 * carrega o texto congelado com que vai receber, e trocar a campanha ali faria a
 * tela mostrar uma coisa e a fila enviar outra. Para mexer no conteúdo é preciso
 * voltar ao rascunho — e isso só vale enquanto nada saiu. O RITMO é a exceção, e
 * ele se edita na própria tela de detalhe, com a campanha em pé.
 *
 * As seções são as MESMAS da criação (`FormularioDaCampanha`), inclusive o
 * ritmo e os filtros de funil e etapa do público.
 */
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useCampanha, useEditarCampanha } from "@/hooks/campanhas/useCampanhas";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";

import { AssistenteDaCampanha } from "../../_components/assistente/AssistenteDaCampanha";
import {
  camposDaCampanhaSalva,
  corpoDaCampanha,
  dadosDaImagem,
  type CamposDaCampanha,
} from "../../_components/camposDaCampanha";
import { FormularioDaCampanha, type ContextoAoSalvar } from "../../_components/FormularioDaCampanha";

export function EditarCampanha({ id, erroDaImagem = false }: { id: string; erroDaImagem?: boolean }) {
  const t = useT();
  const router = useRouter();
  const campanha = useCampanha(id);
  const editar = useEditarCampanha(id);
  const redesign = useRedesign();
  // O aviso da imagem que falhou na criação: guardado na primeira pintura, porque
  // tirar o `?erro_imagem` da URL (abaixo) refaz a página com o valor falso.
  const [erroDaImagemAoAbrir] = useState(erroDaImagem);
  useEffect(() => {
    if (erroDaImagemAoAbrir) router.replace(`/app/campaigns/${id}/edit`);
  }, [erroDaImagemAoAbrir, id, router]);

  if (campanha.isLoading) {
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const c = campanha.data;
  if (!c) {
    return (
      <div className="p-6">
        <Card className="p-6 text-center">
          <p className="text-sm text-error-fg">{t("Não foi possível carregar a campanha.")}</p>
        </Card>
      </div>
    );
  }

  if (c.status !== "draft") {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <h1 className="text-2xl font-semibold tracking-tight">{t("Editar campanha")}</h1>
        <Card className="space-y-3 p-4">
          <p className="text-sm">
            {t(
              "Esta campanha já foi preparada: cada pessoa da lista tem o texto que vai receber guardado. Para mudar o texto ou o público, volte a campanha para rascunho — isso descarta a lista montada.",
            )}
          </p>
          <p className="text-sm text-muted-foreground">
            {t("O ritmo você ajusta na própria tela da campanha, sem descartar nada.")}
          </p>
          <Button variant="outline" onClick={() => router.push(`/app/campaigns/${id}`)}>
            {t("Voltar para a campanha")}
          </Button>
        </Card>
      </div>
    );
  }

  const salva = c.media_storage_path ?? null;

  // Com o redesign ligado o rascunho se edita no assistente em passos, numa gaveta.
  if (redesign) {
    return (
      <AssistenteDaCampanha
        key={c.id}
        modo="editar"
        inicial={camposDaCampanhaSalva(c)}
        campanhaId={id}
        imagemSalva={salva}
        onFechar={() => router.push(`/app/campaigns/${id}`)}
      />
    );
  }

  async function salvar(campos: CamposDaCampanha, ctx: ContextoAoSalvar) {
    await editar.mutateAsync({
      ...corpoDaCampanha(campos, ctx),
      // Imagem: só o que mudou (a rota de upload não grava na campanha). Oficial sem
      // cabeçalho de imagem no modelo não leva imagem.
      ...dadosDaImagem(ctx.podeTerImagem ? campos.imagem : null, salva),
    });
    router.push(`/app/campaigns/${id}`);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Editar campanha")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Enquanto é rascunho, tudo muda. Depois de preparada, só o ritmo.")}
        </p>
      </header>
      {/* Uma carga só (o `key` e o estado inicial): depois disso quem manda é o que a
          pessoa digita — o `refetchInterval` do detalhe não apaga a edição em andamento. */}
      <FormularioDaCampanha
        key={c.id}
        inicial={camposDaCampanhaSalva(c)}
        campanhaId={id}
        rotuloDeSalvar={t("Salvar alterações")}
        erroDaImagem={erroDaImagemAoAbrir}
        onSalvar={salvar}
        onCancelar={() => router.push(`/app/campaigns/${id}`)}
      />
    </div>
  );
}
