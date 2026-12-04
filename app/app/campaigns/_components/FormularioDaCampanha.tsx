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
import { PreviaDoModelo } from "@/components/channels/PreviaDoModelo";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useModelosDaCampanha, usePreviaDaAudiencia } from "@/hooks/campanhas/useCampanhas";
import { useAgentesPublicados, useEtapas, useFunis } from "@/hooks/campanhas/useDestinoDaCampanha";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useT } from "@/hooks/i18n/useT";
import { TETO_DA_LEGENDA } from "@/lib/campanhas/imagem";
import { DESCRICAO_DA_VARIAVEL, VARIAVEIS_DA_CAMPANHA } from "@/lib/campanhas/renderizador";
import { Warning } from "@/lib/ui/icons";

import {
  camposMudaram,
  filtroDosCampos,
  janelaInvalida,
  legendaComTeto,
  legendaDosCampos,
  perdasDaTroca,
  problemasDaCampanha,
  problemasDoPublico,
  trocarTipoNosCampos,
  type CamposDaCampanha,
} from "./camposDaCampanha";
import { ImagemDaCampanha } from "./ImagemDaCampanha";
import { IntervaloDaCampanha } from "./IntervaloDaCampanha";
import {
  ModeloDaCampanha,
  modeloTemCabecalhoDeImagem,
  previaDoModeloComImagem,
  variaveisIncompletas,
} from "./ModeloDaCampanha";
import { PreviaDaMensagemDaCampanha } from "./PreviaDaMensagemDaCampanha";
import { TipoDaCampanha, tipoDoProvider, type TipoDeCampanha } from "./TipoDaCampanha";
import { TrocaDeTipoDaCampanha } from "./TrocaDeTipoDaCampanha";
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

const SELECT = "h-9 w-full rounded-md border border-border bg-surface px-2 text-sm";

export function FormularioDaCampanha({
  inicial,
  campanhaId,
  rotuloDeSalvar,
  erroDaImagem = false,
  onSalvar,
  onCancelar,
}: Props) {
  const t = useT();
  const canais = useChannelSessions();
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

  const { canal, modelo } = campos;
  const doCanal = useModelosDaCampanha(canal);
  const funis = useFunis();
  const etapas = useEtapas(campos.funil || null);
  const etapasDoPublico = useEtapas(campos.funilDoPublico || null);
  const agentes = useAgentesPublicados();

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

  // ═══ O que o número aceita: texto livre (QR) ou modelo aprovado (oficial) ═══
  const ehOficial = doCanal.data?.modo === "template";
  const todosOsCanais = canais.data ?? [];
  const providerDoCanal = todosOsCanais.find((c) => c.id === canal)?.provider ?? null;
  const modeloEscolhido =
    modelo && doCanal.data
      ? (doCanal.data.modelos.find((m) => m.name === modelo.name && m.language === modelo.language) ?? null)
      : null;
  const modeloPronto =
    modelo !== null && modeloEscolhido !== null && variaveisIncompletas(modeloEscolhido, modelo.variables).length === 0;
  // No oficial a imagem é o cabeçalho do modelo: só com modelo de cabeçalho de imagem.
  const modeloComImagem = modeloEscolhido !== null && modeloTemCabecalhoDeImagem(modeloEscolhido);
  const podeTerImagem = !ehOficial || modeloComImagem;

  // ═══ Por onde enviar: o tipo filtra a lista de números ═══
  const contagem = {
    oficial: todosOsCanais.filter((c) => tipoDoProvider(c.provider) === "oficial").length,
    naoOficial: todosOsCanais.filter((c) => tipoDoProvider(c.provider) === "nao_oficial").length,
  };
  const comTipos = contagem.oficial + contagem.naoOficial > 0;
  const tipoDoCanal: TipoDeCampanha | null = canal
    ? doCanal.data
      ? ehOficial
        ? "oficial"
        : "nao_oficial"
      : tipoDoProvider(providerDoCanal)
    : null;
  const tipo: TipoDeCampanha =
    campos.tipoEscolhido ??
    tipoDoCanal ??
    (contagem.naoOficial === 0 && contagem.oficial > 0 ? "oficial" : "nao_oficial");
  const canaisDoTipo = comTipos
    ? todosOsCanais.filter((c) => tipoDoProvider(c.provider) === tipo || c.id === canal)
    : todosOsCanais;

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
  const problemas = problemasDaCampanha(campos, { ehOficial, modeloPronto });
  const podeSalvar = problemas.length === 0;
  // D-251: com imagem, o texto é legenda (até 1024): contador e aviso no campo.
  const comTetoDeLegenda = !ehOficial && legendaComTeto(campos);
  const legendaLonga = problemas.includes("legenda");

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
        <div className="space-y-2">
          <Label htmlFor="nome">{t("Nome da campanha")}</Label>
          <Input
            id="nome"
            value={campos.nome}
            onChange={(e) => mudar("nome", e.target.value)}
            placeholder={t("Ex.: Reativação de clientes parados")}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="canal">{t("Enviar pelo número")}</Label>
          <select
            id="canal"
            className={SELECT}
            value={canal}
            onChange={(e) =>
              // Cada número tem os próprios modelos: o escolhido no outro não vale aqui.
              setCampos((atual) => ({ ...atual, canal: e.target.value, modelo: null }))
            }
          >
            <option value="">{t("Escolha um número")}</option>
            {canaisDoTipo.map((c) => (
              <option key={c.id} value={c.id}>
                {channelLabel(c, t)}
              </option>
            ))}
          </select>
          {canais.data?.length === 0 && (
            <p className="text-sm text-warning-fg">
              {t("Nenhum número conectado. Conecte um em Conexões antes de criar a campanha.")}
            </p>
          )}
        </div>

        {ehOficial && todosOsCanais.length > 1 && (
          <p className="text-sm text-muted-foreground">
            {t(
              "Campanha com modelo aprovado sai por um número só: cada número tem os próprios modelos na plataforma.",
            )}
          </p>
        )}
        {!ehOficial && canaisDoTipo.length > 1 && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("Falar também por estes números")}</legend>
            <p className="text-sm text-muted-foreground">
              {t(
                "A campanha reveza entre os números marcados, escolhendo a cada envio o que tem mais folga no teto do dia. Quem já conversa com você por um deles recebe por esse mesmo, para não chegar de um número desconhecido.",
              )}
            </p>
            {canaisDoTipo
              .filter((c) => c.id !== canal)
              .map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={campos.extras.includes(c.id)}
                    onChange={(e) =>
                      mudar(
                        "extras",
                        e.target.checked ? [...campos.extras, c.id] : campos.extras.filter((id) => id !== c.id),
                      )
                    }
                  />
                  {channelLabel(c, t)}
                </label>
              ))}
            {campos.extras.length > 0 && (
              <p className="text-sm text-muted-foreground">
                {t(
                  "Atenção: o intervalo e os tetos da CAMPANHA somam todos os números. Para o rodízio aumentar o volume, deixe o ritmo da campanha em branco e cada número usa o dele.",
                )}
              </p>
            )}
          </fieldset>
        )}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("Base legal do envio")}</legend>
          <p className="text-sm text-muted-foreground">
            {t("Quem recebe pode perguntar por que recebeu, e a resposta precisa existir antes do envio.")}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="base-legal"
              value="consent"
              checked={campos.baseLegal === "consent"}
              onChange={() => mudar("baseLegal", "consent")}
            />
            {t("Consentimento — estas pessoas pediram para receber")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="base-legal"
              value="legitimate_interest"
              checked={campos.baseLegal === "legitimate_interest"}
              onChange={() => mudar("baseLegal", "legitimate_interest")}
            />
            {t("Interesse legítimo — com avaliação (LIA) registrada")}
          </label>
          {campos.baseLegal === "legitimate_interest" && (
            <div className="space-y-2">
              <Label htmlFor="lia">{t("Referência da avaliação (LIA)")}</Label>
              <Input
                id="lia"
                value={campos.liaRef}
                onChange={(e) => mudar("liaRef", e.target.value)}
                placeholder={t("Ex.: LIA-2026-01")}
              />
            </div>
          )}
        </fieldset>
      </Card>

      <Card className="space-y-4 p-4" data-testid="secao-publico">
        <h2 className="font-medium">{t("Público")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("Escolha pelo menos um critério — uma lista sem recorte ninguém confere antes de apertar.")}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="com-tags">{t("Com alguma destas etiquetas")}</Label>
            <Input
              id="com-tags"
              value={campos.comAlgumaTag}
              onChange={(e) => mudar("comAlgumaTag", e.target.value)}
              placeholder={t("separe por vírgula")}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="sem-tags">{t("Sem nenhuma destas etiquetas")}</Label>
            <Input
              id="sem-tags"
              value={campos.semTags}
              onChange={(e) => mudar("semTags", e.target.value)}
              placeholder={t("separe por vírgula")}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="silencio">{t("Sem falar com a gente há (dias)")}</Label>
            <Input
              id="silencio"
              type="number"
              min={1}
              value={campos.semInteracao}
              onChange={(e) => mudar("semInteracao", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pub-funil">{t("Com negócio no funil")}</Label>
            <select
              id="pub-funil"
              className={SELECT}
              value={campos.funilDoPublico}
              onChange={(e) =>
                setCampos((atual) => ({ ...atual, funilDoPublico: e.target.value, etapaDoPublico: "" }))
              }
            >
              <option value="">{t("Qualquer um")}</option>
              {(funis.data ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="pub-etapa">{t("Na etapa")}</Label>
            <select
              id="pub-etapa"
              className={SELECT}
              value={campos.etapaDoPublico}
              onChange={(e) => mudar("etapaDoPublico", e.target.value)}
              disabled={!campos.funilDoPublico}
            >
              <option value="">{t("Qualquer etapa")}</option>
              {(etapasDoPublico.data ?? []).map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="limite">{t("Máximo de contatos nesta campanha")}</Label>
            <Input
              id="limite"
              type="number"
              min={1}
              max={5000}
              value={campos.limite}
              onChange={(e) => mudar("limite", e.target.value)}
            />
          </div>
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
                        variables: modelo.variables,
                      },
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
        {ehOficial ? (
          <ModeloDaCampanha
            channelSessionId={canal}
            provider={providerDoCanal}
            valor={modelo}
            onChange={(novo) => mudar("modelo", novo)}
            mostrarPrevia={false}
          />
        ) : (
          <>
            <Textarea
              rows={6}
              value={campos.texto}
              onChange={(e) => mudar("texto", e.target.value)}
              placeholder={t("Escreva como você falaria com uma pessoa só.")}
              aria-label={t("Texto da mensagem")}
              aria-invalid={legendaLonga || undefined}
              aria-describedby={legendaLonga ? "legenda-erro" : undefined}
            />
            {comTetoDeLegenda && (
              <p
                className={`text-right text-xs ${legendaLonga ? "text-error-fg" : "text-muted-foreground"}`}
                data-testid="contador-da-legenda"
              >
                {t("{n} de {teto}")
                  .replace("{n}", String(legendaDosCampos(campos).trim().length))
                  .replace("{teto}", String(TETO_DA_LEGENDA))}
              </p>
            )}
            {legendaLonga && (
              <p id="legenda-erro" role="alert" className="text-sm text-error-fg">
                {t("Com imagem, o texto vira legenda e vai até 1024 caracteres.")}
              </p>
            )}
            <div className="space-y-1 text-sm text-muted-foreground">
              <p>{t("Você pode usar:")}</p>
              <ul className="space-y-1">
                {VARIAVEIS_DA_CAMPANHA.map((v) => (
                  <li key={v}>
                    <button
                      type="button"
                      className="rounded-md bg-surface-elevated px-1 font-mono text-xs"
                      onClick={() => setCampos((atual) => ({ ...atual, texto: `${atual.texto}{{${v}}}` }))}
                    >
                      {`{{${v}}}`}
                    </button>{" "}
                    — {t(DESCRICAO_DA_VARIAVEL[v])}
                  </li>
                ))}
              </ul>
              <p>{t('Para não depender do dado, ponha um texto de reserva: {{primeiro_nome|"aluno"}}.')}</p>
              <p>
                {t(
                  "Quem não tiver o dado que a mensagem usa fica de fora, com o motivo na lista — mensagem com buraco não sai.",
                )}
              </p>
            </div>
          </>
        )}
        {podeTerImagem && (
          <ImagemDaCampanha
            campanhaId={campanhaId}
            valor={campos.imagem}
            editavel
            onChange={(nova) => {
              setAvisoDaImagem(false);
              mudar("imagem", nova);
            }}
            arquivoLocal={campos.arquivoDaImagem}
            onArquivoLocal={(arquivo) => {
              setAvisoDaImagem(false);
              mudar("arquivoDaImagem", arquivo);
            }}
            onMiniatura={setUrlDaImagem}
            {...(ehOficial ? {} : { ajudaExtra: t("O texto da mensagem vai como legenda da imagem.") })}
          />
        )}
        {ehOficial ? (
          modeloEscolhido &&
          modelo && (
            <PreviaDaMensagemDaCampanha>
              <PreviaDoModelo
                previa={previaDoModeloComImagem(
                  modeloEscolhido,
                  modelo.variables,
                  t,
                  podeTerImagem ? urlDaImagem : null,
                )}
                tom="neutro"
              />
            </PreviaDaMensagemDaCampanha>
          )
        ) : (
          <PreviaDaMensagemDaCampanha texto={campos.texto} imagemUrl={podeTerImagem ? urlDaImagem : null} />
        )}
      </Card>

      <Card className="space-y-4 p-4" data-testid="secao-quem-responder">
        <h2 className="font-medium">{t("Quem responder")}</h2>
        <p className="text-sm text-muted-foreground">
          {t(
            "Em branco, tudo segue como hoje: o card nasce no funil do número e quem atende é o agente publicado nele.",
          )}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="funil">{t("Vira card no funil")}</Label>
            <select
              id="funil"
              className={SELECT}
              value={campos.funil}
              onChange={(e) => setCampos((atual) => ({ ...atual, funil: e.target.value, etapa: "" }))}
            >
              <option value="">{t("Funil do número (padrão)")}</option>
              {(funis.data ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="etapa">{t("Na etapa")}</Label>
            <select
              id="etapa"
              className={SELECT}
              value={campos.etapa}
              onChange={(e) => mudar("etapa", e.target.value)}
              disabled={!campos.funil}
            >
              <option value="">{t("Primeira etapa do funil")}</option>
              {(etapas.data ?? [])
                .filter((e) => !e.is_won && !e.is_lost)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
            </select>
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="agente">{t("Quem atende a resposta")}</Label>
          <select id="agente" className={SELECT} value={campos.agente} onChange={(e) => mudar("agente", e.target.value)}>
            <option value="">{t("Agente publicado no número (padrão)")}</option>
            {(agentes.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <p className="text-sm text-muted-foreground">
            {t(
              "Vale só para conversas que nascem desta campanha: quem já falava com você continua com quem o atendia. Quem aborda precisa saber dizer de onde veio o contato — essa resposta tem de estar no material do agente escolhido.",
            )}
          </p>
        </div>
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
              {/* `key`: trocar de tipo zera o intervalo, e o campo precisa recomeçar junto. */}
              <IntervaloDaCampanha
                key={tipo}
                intervaloSegundos={campos.intervalo.valores.intervalo_segundos}
                variacaoSegundos={campos.intervalo.valores.intervalo_variacao_segundos}
                onChange={(valores, valido) => mudar("intervalo", { valores, valido })}
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="teto">{t("Máximo por dia")}</Label>
            <Input
              id="teto"
              type="number"
              min={1}
              value={campos.tetoDiario}
              onChange={(e) => mudar("tetoDiario", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="teto-hora">{t("Máximo por hora")}</Label>
            <Input
              id="teto-hora"
              type="number"
              min={1}
              value={campos.tetoHorario}
              onChange={(e) => mudar("tetoHorario", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="janela-inicio">{t("Enviar só a partir das (hora)")}</Label>
            <Input
              id="janela-inicio"
              type="number"
              min={0}
              max={23}
              value={campos.janelaInicio}
              onChange={(e) => mudar("janelaInicio", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="janela-fim">{t("Parar de enviar às (hora)")}</Label>
            <Input
              id="janela-fim"
              type="number"
              min={1}
              max={24}
              value={campos.janelaFim}
              aria-invalid={janelaInvalida(campos) || undefined}
              aria-describedby={janelaInvalida(campos) ? "janela-erro" : undefined}
              onChange={(e) => mudar("janelaFim", e.target.value)}
            />
            {janelaInvalida(campos) && (
              <p id="janela-erro" role="alert" className="text-sm text-error-fg">
                {t("A janela precisa terminar depois de começar.")}
              </p>
            )}
          </div>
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
