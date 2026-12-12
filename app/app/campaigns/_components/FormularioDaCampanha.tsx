"use client";
/**
 * O formulário da campanha — UM só, para criar e para editar o rascunho.
 *
 * Ordem única das seções: Por onde enviar, Informações, Público, Mensagem
 * (texto + imagem + prévia), Quem responder, Ritmo desta campanha e os botões.
 * Quem usa decide só o que é dela: o título da página, o rótulo do botão e o
 * que "salvar" faz (POST ou PATCH). O estado e as regras moram em
 * `camposDaCampanha.ts`, com a validação separada por grupo.
 *
 * Alteração não salva: o navegador avisa ao fechar/recarregar a aba
 * (`beforeunload`), um clique em link interno pede confirmação e o Cancelar
 * também. A rota de upload continua
 * sem gravar na campanha — a imagem só fica quando a campanha é salva.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { usePreviaDaAudiencia } from "@/hooks/campanhas/useCampanhas";
import { useT } from "@/hooks/i18n/useT";
import { Warning } from "@/lib/ui/icons";

import {
  camposMudaram,
  filtroDosCampos,
  legendaComTeto,
  perdasDaTroca,
  problemasDaCampanha,
  problemasDoPublico,
  trocarTipoNosCampos,
  variaveisParaEnviar,
  type CamposDaCampanha,
} from "./camposDaCampanha";
import {
  CampoBaseLegal,
  CampoCanal,
  CampoIntervalo,
  CampoLimite,
  CampoNome,
  CamposDeEtapaDoPublico,
  CamposDeEtiquetas,
  CamposDeJanela,
  CamposDeQuemResponde,
  CamposDeTeto,
  CamposDoConteudo,
  CamposDoRodizio,
  PreviaDoConteudo,
} from "./SecoesDaCampanha";
import { TipoDaCampanha, tipoDoProvider, type TipoDeCampanha } from "./TipoDaCampanha";
import { TrocaDeTipoDaCampanha } from "./TrocaDeTipoDaCampanha";
import { useCenarioDaCampanha } from "./useCenarioDaCampanha";
import { VelocidadeDaCampanha } from "./VelocidadeDaCampanha";

/** O que a página recebe ao salvar, além dos campos: o que o servidor decidiu sobre o número. */
export interface ContextoAoSalvar {
  ehOficial: boolean;
  /** A campanha pode levar imagem (não oficial, ou modelo com cabeçalho de imagem). */
  podeTerImagem: boolean;
}

interface Props {
  inicial: CamposDaCampanha;
  /** `null` = criação: a imagem fica na memória até a campanha existir. */
  campanhaId: string | null;
  rotuloDeSalvar: string;
  /** A criação foi salva mas a imagem não: o aviso aparece na seção Mensagem. */
  erroDaImagem?: boolean;
  onSalvar: (campos: CamposDaCampanha, contexto: ContextoAoSalvar) => Promise<void>;
  onCancelar: () => void;
}

export function FormularioDaCampanha({
  inicial,
  campanhaId,
  rotuloDeSalvar,
  erroDaImagem = false,
  onSalvar,
  onCancelar,
}: Props) {
  const t = useT();
  const previa = usePreviaDaAudiencia();
  const [campos, setCampos] = useState<CamposDaCampanha>(inicial);
  const carga = useRef(inicial);
  const [salvando, setSalvando] = useState(false);
  // Trava síncrona contra o duplo clique: o estado só vale no próximo render.
  const enviando = useRef(false);
  const [avisoDaImagem, setAvisoDaImagem] = useState(erroDaImagem);
  const [trocaPara, setTrocaPara] = useState<TipoDeCampanha | null>(null);
  const [saindo, setSaindo] = useState(false);
  const [urlDaImagem, setUrlDaImagem] = useState<string | null>(null);

  const mudar = <K extends keyof CamposDaCampanha>(campo: K, valor: CamposDaCampanha[K]) =>
    setCampos((atual) => ({ ...atual, [campo]: valor }));

  const cenario = useCenarioDaCampanha(campos);
  const { canal, modelo } = campos;

  // ═══ Alteração não salva ═══
  const sujo = camposMudaram(campos, carga.current);
  useEffect(() => {
    if (!sujo || salvando) return;
    const avisar = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    // Navegação interna (links do app) não dispara `beforeunload`: o clique em
    // `<a href>` da mesma origem pede confirmação, na captura, antes do Link.
    const aoClicar = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement)) return;
      if ((link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const destino = new URL(link.href, window.location.href);
      if (destino.origin !== window.location.origin) return;
      const aqui = window.location;
      if (destino.pathname === aqui.pathname && destino.search === aqui.search) return;
      if (!window.confirm(t("Há alterações não salvas nesta campanha. Sair mesmo assim?"))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", avisar);
    document.addEventListener("click", aoClicar, true);
    return () => {
      window.removeEventListener("beforeunload", avisar);
      document.removeEventListener("click", aoClicar, true);
    };
  }, [sujo, salvando, t]);

  const { ehOficial, todosOsCanais, modeloPronto, podeTerImagem, contagem, comTipos, tipo } = cenario;

  function pedirTroca(novo: TipoDeCampanha) {
    if (novo === tipo) return;
    const perdas = perdasDaTroca(campos, novo);
    // Troca que limpa algo pede confirmação; sem nada a perder, troca direto.
    if (perdas.imagem || perdas.intervalo) setTrocaPara(novo);
    else trocarTipo(novo);
  }

  function trocarTipo(novo: TipoDeCampanha) {
    const doNovo = todosOsCanais.filter((c) => tipoDoProvider(c.provider) === novo).map((c) => c.id);
    setCampos((atual) => trocarTipoNosCampos(atual, novo, doNovo));
    setTrocaPara(null);
  }

  const filtro = useMemo(() => filtroDosCampos(campos), [campos]);
  const temCriterio = problemasDoPublico(campos).length === 0;
  const podeSalvar = problemasDaCampanha(campos, { ehOficial, modeloPronto }).length === 0;
  // D-251: com imagem, o texto é legenda (até 1024). O contador e o aviso moram em
  // `CamposDoConteudo`; aqui só a prévia, que aplica o mesmo teto da preparação.
  const comTetoDeLegenda = !ehOficial && legendaComTeto(campos);

  async function salvar() {
    if (enviando.current) return;
    enviando.current = true;
    setSalvando(true);
    setAvisoDaImagem(false);
    try {
      await onSalvar(campos, { ehOficial, podeTerImagem });
    } catch {
      // Só chega aqui o que falhou ANTES de existir campanha nova (o POST ou o
      // PATCH): o erro já virou aviso na tela e o formulário reabre. Depois do
      // POST a criação nunca lança — navega, com ou sem a imagem.
      enviando.current = false;
      setSalvando(false);
    }
  }

  function cancelar() {
    if (sujo) setSaindo(true);
    else onCancelar();
  }

  const perdas = trocaPara ? perdasDaTroca(campos, trocaPara) : { imagem: false, intervalo: null };

  return (
    <div className="space-y-4" data-testid="formulario-da-campanha">
      {comTipos && (
        <Card className="space-y-3 p-4" data-testid="secao-por-onde-enviar">
          <h2 className="font-medium">{t("Por onde enviar")}</h2>
          <TipoDaCampanha valor={tipo} contagem={contagem} onChange={pedirTroca} />
        </Card>
      )}

      <TrocaDeTipoDaCampanha
        para={trocaPara}
        perdas={perdas}
        onCancelar={() => setTrocaPara(null)}
        onConfirmar={() => trocarTipo(trocaPara ?? tipo)}
      />

      <Card className="space-y-4 p-4" data-testid="secao-informacoes">
        <h2 className="font-medium">{t("Informações")}</h2>
        <CampoNome campos={campos} setCampos={setCampos} />
        <CampoCanal campos={campos} setCampos={setCampos} cenario={cenario} />
        <CamposDoRodizio campos={campos} setCampos={setCampos} cenario={cenario} />
        <CampoBaseLegal campos={campos} setCampos={setCampos} />
      </Card>

      <Card className="space-y-4 p-4" data-testid="secao-publico">
        <h2 className="font-medium">{t("Público")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("Escolha pelo menos um critério — uma lista sem recorte ninguém confere antes de apertar.")}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <CamposDeEtiquetas campos={campos} setCampos={setCampos} />
          <CamposDeEtapaDoPublico campos={campos} setCampos={setCampos} />
          <CampoLimite campos={campos} setCampos={setCampos} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={!temCriterio || previa.isPending}
            onClick={() =>
              previa.mutate({
                audience_filter: filtro,
                message_body: ehOficial ? "" : campos.texto,
                ...(campanhaId ? { campaign_id: campanhaId } : {}),
                // D-251: com imagem, a prévia aplica o teto da legenda, como a preparação.
                ...(comTetoDeLegenda ? { com_imagem: true, dividir: campos.dividir === true } : {}),
                ...(ehOficial && modelo
                  ? {
                      modelo: {
                        channel_session_id: canal,
                        name: modelo.name,
                        language: modelo.language,
                        variables: variaveisParaEnviar(modelo.variables),
                      },
                      ...(campos.imagem !== null || campos.arquivoDaImagem !== null ? { imagem_a_seguir: true } : {}),
                    }
                  : {}),
              })
            }
          >
            {previa.isPending ? t("Contando…") : t("Ver quantas pessoas")}
          </Button>
          {previa.data && (
            <p className="text-sm">
              <strong>{previa.data.elegiveis}</strong> {t("podem receber")}
              {previa.data.excluidos > 0 ? ` · ${previa.data.excluidos} ${t("ficam de fora")}` : ""}
            </p>
          )}
        </div>
        {previa.data && previa.data.excluidos > 0 && (
          <ul className="space-y-1 text-sm text-muted-foreground">
            {Object.entries(previa.data.motivos).map(([motivo, quantos]) => (
              <li key={motivo}>
                {quantos} — {t(previa.data!.legenda[motivo] ?? motivo)}
              </li>
            ))}
          </ul>
        )}
        {previa.data?.truncado && (
          <p className="text-sm text-warning-fg">
            {t(
              "O recorte bateu o teto de 20.000 negócios desta prévia — a lista pode estar incompleta. Refine o filtro para ver o todo.",
            )}
          </p>
        )}
      </Card>

      <Card className="space-y-4 p-4" data-testid="secao-mensagem">
        <h2 className="font-medium">{t("Mensagem")}</h2>
        {avisoDaImagem && (
          <p role="alert" className="flex items-center gap-1 text-sm text-error-fg">
            <Warning size={16} aria-hidden />
            {t("A campanha foi criada, mas a imagem não foi salva. Escolha a imagem de novo e salve as alterações.")}
          </p>
        )}
        <CamposDoConteudo
          campos={campos}
          setCampos={setCampos}
          cenario={cenario}
          campanhaId={campanhaId}
          onMiniatura={setUrlDaImagem}
          onMexerNaImagem={() => setAvisoDaImagem(false)}
        />
        <PreviaDoConteudo campos={campos} cenario={cenario} urlDaImagem={urlDaImagem} />
      </Card>

      <Card className="space-y-4 p-4" data-testid="secao-quem-responder">
        <h2 className="font-medium">{t("Quem responder")}</h2>
        <p className="text-sm text-muted-foreground">
          {t(
            "Em branco, tudo segue como hoje: o card nasce no funil do número e quem atende é o agente publicado nele.",
          )}
        </p>
        <CamposDeQuemResponde campos={campos} setCampos={setCampos} />
      </Card>

      <Card className="space-y-4 p-4" data-testid="secao-ritmo">
        <h2 className="font-medium">{t("Ritmo desta campanha")}</h2>
        {canal && (
          <VelocidadeDaCampanha valor={campos.velocidade} onChange={(v) => mudar("velocidade", v)} ehOficial={ehOficial} />
        )}
        <p className="text-sm text-muted-foreground">
          {t(
            "Em branco, vale o ritmo do número (Conexões › Proteção de envio). O que você puser aqui só pode deixar mais devagar.",
          )}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          {!ehOficial && (
            <div className="sm:col-span-2">
              <CampoIntervalo campos={campos} setCampos={setCampos} cenario={cenario} />
            </div>
          )}
          <CamposDeTeto campos={campos} setCampos={setCampos} />
          <CamposDeJanela campos={campos} setCampos={setCampos} />
        </div>
      </Card>

      <div className="flex items-center justify-end gap-2" data-testid="acoes-da-campanha">
        <Button variant="outline" onClick={cancelar}>
          {t("Cancelar")}
        </Button>
        <Button disabled={!podeSalvar || salvando} onClick={() => void salvar()}>
          {salvando ? t("Salvando…") : rotuloDeSalvar}
        </Button>
      </div>

      <AlertDialog open={saindo} onOpenChange={(aberto) => !aberto && setSaindo(false)}>
        <AlertDialogContent className="w-[calc(100%-1rem)]">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Sair sem salvar?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("As alterações desta campanha ainda não foram salvas e serão perdidas.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel className="min-h-11 sm:min-h-0">{t("Continuar editando")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" className="min-h-11 sm:min-h-0" onClick={onCancelar}>
              {t("Sair sem salvar")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
