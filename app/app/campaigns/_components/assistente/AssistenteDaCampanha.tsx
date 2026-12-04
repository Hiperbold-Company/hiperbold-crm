"use client";
/**
 * O ASSISTENTE de "Nova campanha" (e da edição do rascunho) em cinco passos,
 * numa gaveta à direita. Só existe com o redesign ligado; desligado, as telas
 * continuam no formulário de página (`FormularioDaCampanha`).
 *
 * Roda sobre o MESMO estado (`CamposDaCampanha`), os MESMOS campos
 * (`SecoesDaCampanha`) e as MESMAS regras (`validarPasso`) do formulário.
 *
 * ═══ Quando a campanha é gravada ═══
 *
 * Nada é gravado ao trocar de passo. Grava quem precisa da campanha existindo:
 * o "Enviar um teste para mim" (passo 3) e os botões do Revisar. A primeira
 * gravação é o POST (com a imagem subida e ligada depois); daí em diante o
 * assistente edita ESSE rascunho com PATCH — uma gravação em voo por vez, para
 * dois cliques não criarem duas campanhas.
 *
 * ═══ "Preparar e começar" ═══
 *
 * A ação `preparar` é síncrona: monta a lista e deixa a campanha `ready` na
 * mesma chamada. Por isso o botão encadeia salvar → preparar → iniciar (ou
 * agendar). Se a corrente quebrar depois de preparar, o "Tentar de novo" segue
 * do ponto em que parou, sem gravar nem preparar outra vez.
 */
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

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
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useFusoDaOrganizacao, usePapelNaOrganizacao } from "@/hooks/auth/AuthProvider";
import { useCriarCampanha, usePreviaDaAudiencia } from "@/hooks/campanhas/useCampanhas";
import { usePacingKnobs } from "@/hooks/channels/usePacingKnobs";
import { channelLabel } from "@/hooks/channels/useChannelSessions";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { useMarcaDaCampanha } from "@/lib/redesign/campanha";
import { cn } from "@/lib/utils";

import { BotaoTesteParaMim } from "../../[id]/_testeParaMim";
import {
  dataNoFuso,
  horaNoFuso,
  instanteDoAgendamento,
  validarPasso,
  type CampoDoPasso,
  type ErrosDoPasso,
  type PassoDoAssistente,
  type ProblemaDoPasso,
} from "../assistenteDaCampanha";
import {
  camposMudaram,
  corpoDaCampanha,
  dadosDaImagem,
  filtroDosCampos,
  perdasDaTroca,
  problemasDoPublico,
  trocarTipoNosCampos,
  type CamposDaCampanha,
} from "../camposDaCampanha";
import { ligarImagemNaCampanhaNova } from "../ligarImagemNaCampanhaNova";
import { CampoCanal, CampoNome, CamposDoConteudo, CamposDoRodizio, PreviaDoConteudo } from "../SecoesDaCampanha";
import { TipoDaCampanha, tipoDoProvider, type TipoDeCampanha } from "../TipoDaCampanha";
import { TrocaDeTipoDaCampanha } from "../TrocaDeTipoDaCampanha";
import { useCenarioDaCampanha } from "../useCenarioDaCampanha";
import { PassoPublico } from "./PassoPublico";
import { PassoQuando } from "./PassoQuando";
import { modoInicial, type ModoDoPublico } from "./publicoDoAssistente";
import { ResumoDoAssistente } from "./ResumoDoAssistente";

const PASSOS: PassoDoAssistente[] = [1, 2, 3, 4, 5];

/** Em que passo mora cada campo (para levar a pessoa ao primeiro erro). */
const PASSO_DO_CAMPO: Record<CampoDoPasso, PassoDoAssistente> = {
  tipo: 1,
  nome: 1,
  canal: 1,
  publico: 2,
  lia: 2,
  texto: 3,
  modelo: 3,
  intervalo: 4,
  janela: 4,
  quando_data: 4,
  quando_hora: 4,
};

/** A janela padrão do produto, enquanto a do número não chega. */
const JANELA_PADRAO = { inicio: 7, fim: 22 };

type Progresso = "nada" | "pronta";

export interface PropsDoAssistente {
  modo: "criar" | "editar";
  inicial: CamposDaCampanha;
  /** Edição: o id do rascunho. Criação: `null` até a primeira gravação. */
  campanhaId: string | null;
  /** Edição: a imagem já salva na campanha (o caminho no Storage). */
  imagemSalva?: string | null;
  /** Fechar sem concluir (Cancelar, X, Esc, clique fora — depois da confirmação). */
  onFechar: () => void;
}

export function AssistenteDaCampanha({ modo, inicial, campanhaId, imagemSalva = null, onFechar }: PropsDoAssistente) {
  const t = useT();
  const router = useRouter();
  const rd = useMarcaDaCampanha();
  const fuso = useFusoDaOrganizacao() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const ehAdmin = usePapelNaOrganizacao() === "admin";
  const criar = useCriarCampanha();

  const [campos, setCampos] = useState<CamposDaCampanha>(inicial);
  const cenario = useCenarioDaCampanha(campos);
  const [passo, setPasso] = useState<PassoDoAssistente>(1);
  const [alcancado, setAlcancado] = useState<PassoDoAssistente>(modo === "editar" ? 5 : 1);
  const [erros, setErros] = useState<ErrosDoPasso>({});
  const [focoNoErro, setFocoNoErro] = useState(0);
  const [anuncio, setAnuncio] = useState("");
  const [modoDoPublico, setModoDoPublico] = useState<ModoDoPublico>(() => modoInicial(inicial));
  const [urlDaImagem, setUrlDaImagem] = useState<string | null>(null);
  const [trocaPara, setTrocaPara] = useState<TipoDeCampanha | null>(null);
  const [saindo, setSaindo] = useState(false);
  const [concluindo, setConcluindo] = useState(false);
  const [erroFinal, setErroFinal] = useState<string | null>(null);

  // ═══ O rascunho gravado ═══
  const [rascunhoId, setRascunhoId] = useState<string | null>(campanhaId);
  const rascunho = useRef<{ id: string | null; imagemPath: string | null; arquivoLigado: File | null }>({
    id: campanhaId,
    imagemPath: imagemSalva,
    arquivoLigado: null,
  });
  const gravando = useRef<Promise<string> | null>(null);
  const progresso = useRef<Progresso>("nada");
  // O "Tentar de novo" repete o que a pessoa pediu: salvar o rascunho ou começar.
  const ultimoPedido = useRef<boolean>(true);

  const corpoRef = useRef<HTMLDivElement>(null);
  const primeiraPintura = useRef(true);

  // ═══ A contagem do público (a prévia de audiência, com espera de 400 ms) ═══
  const { pessoas, contando } = useContagemDoPublico(campos, cenario, rascunhoId);

  // ═══ A janela de envio do número ═══
  const knobs = usePacingKnobs(campos.canal !== "");
  const doNumero = knobs.data?.items.find((i) => i.channel_session.id === campos.canal)?.effective;
  const janelaDoNumero = doNumero ? { inicio: doNumero.windowStartHour, fim: doNumero.windowEndHour } : JANELA_PADRAO;

  const agora = new Date();
  const contexto = { ehOficial: cenario.ehOficial, modeloPronto: cenario.modeloPronto, pessoas, agora, fuso };

  const nomes: Record<PassoDoAssistente, string> = {
    1: t("Tipo"),
    2: t("Público"),
    3: t("Mensagem"),
    4: t("Quando"),
    5: t("Revisar"),
  };

  // Foco no título ao trocar de passo; foco no primeiro campo errado ao validar.
  useEffect(() => {
    if (primeiraPintura.current) {
      primeiraPintura.current = false;
      return;
    }
    corpoRef.current?.querySelector<HTMLElement>(`[data-passo="${passo}"] h3`)?.focus();
  }, [passo]);

  useEffect(() => {
    if (focoNoErro === 0) return;
    const corpo = corpoRef.current?.querySelector<HTMLElement>(`[data-passo="${passo}"]`);
    const alvo = corpo?.querySelector<HTMLElement>('[aria-invalid="true"], [data-erro-do-passo]');
    if (!alvo) return;
    // Erro dentro de um bloco recolhido: abre antes de focar.
    for (let el: HTMLElement | null = alvo; el; el = el.parentElement) {
      if (el instanceof HTMLDetailsElement) el.open = true;
    }
    alvo.focus();
    alvo.scrollIntoView?.({ block: "center" });
  }, [focoNoErro, passo]);

  function irPara(n: PassoDoAssistente) {
    setErros({});
    setPasso(n);
    setAlcancado((a) => (n > a ? n : a));
    setAnuncio(t("Passo {n} de 5: {nome}").replace("{n}", String(n)).replace("{nome}", nomes[n]));
  }

  function mostrarErros(e: ErrosDoPasso) {
    // Erros de outro passo (Revisar, ou o teste no passo 3): leva ao primeiro.
    const chaves = Object.keys(e) as CampoDoPasso[];
    const destino = Math.min(...chaves.map((c) => PASSO_DO_CAMPO[c])) as PassoDoAssistente;
    if (destino !== passo) irPara(destino);
    setErros(e);
    setFocoNoErro((n) => n + 1);
  }

  function continuar() {
    const e = validarPasso(passo, campos, contexto);
    if (Object.keys(e).length > 0) {
      mostrarErros(e);
      return;
    }
    if (passo < 5) irPara((passo + 1) as PassoDoAssistente);
  }

  function voltar() {
    if (passo > 1) irPara((passo - 1) as PassoDoAssistente);
  }

  // ═══ Tipo ═══
  const tipoMarcado = campos.tipoEscolhido ?? cenario.tipoDoCanal;
  function pedirTroca(novo: TipoDeCampanha) {
    if (novo === tipoMarcado) return;
    const perdas = perdasDaTroca(campos, novo);
    if (perdas.imagem || perdas.intervalo) setTrocaPara(novo);
    else trocarTipo(novo);
  }
  function trocarTipo(novo: TipoDeCampanha) {
    const doNovo = cenario.todosOsCanais.filter((c) => tipoDoProvider(c.provider) === novo).map((c) => c.id);
    setCampos((atual) => trocarTipoNosCampos(atual, novo, doNovo));
    setTrocaPara(null);
  }

  // ═══ Gravar o rascunho (uma gravação em voo por vez) ═══
  async function gravarRascunho(): Promise<string> {
    if (gravando.current) return gravando.current;
    const tarefa = (async () => {
      const ctx = { ehOficial: cenario.ehOficial, podeTerImagem: cenario.podeTerImagem };
      const corpo = corpoDaCampanha(campos, ctx);
      const arquivo = ctx.podeTerImagem ? campos.arquivoDaImagem : null;
      const daImagemSalva = ctx.podeTerImagem ? campos.imagem : null;
      let id = rascunho.current.id;
      if (!id) {
        const criada = await criar.mutateAsync(corpo);
        id = criada.id;
        rascunho.current.id = id;
        setRascunhoId(id);
      } else {
        await apiClient.patch(`/api/v1/campaigns/${id}`, {
          ...corpo,
          // A imagem só vai quando mudou; a escolhida agora (arquivo) sobe abaixo.
          ...(arquivo ? {} : dadosDaImagem(daImagemSalva, rascunho.current.imagemPath)),
        });
        if (!arquivo) rascunho.current.imagemPath = daImagemSalva?.storage_path ?? null;
      }
      if (arquivo && arquivo !== rascunho.current.arquivoLigado) {
        const ligada = await ligarImagemNaCampanhaNova(id, arquivo);
        if (!ligada.ok) throw new Error(t("A campanha foi salva, mas a imagem não. Tente de novo."));
        rascunho.current.arquivoLigado = arquivo;
        rascunho.current.imagemPath = ligada.imagem?.storage_path ?? null;
      }
      return id;
    })();
    gravando.current = tarefa;
    try {
      return await tarefa;
    } finally {
      gravando.current = null;
    }
  }

  async function acao(id: string, nome: "preparar" | "iniciar" | "agendar", corpo: Record<string, unknown> = {}) {
    await apiClient.post(`/api/v1/campaigns/${id}/${nome}`, corpo);
  }

  // ═══ "Enviar um teste para mim" (passo 3) ═══
  async function campanhaParaOTeste(): Promise<string | null> {
    const e = { ...validarPasso(1, campos, contexto), ...validarPasso(2, campos, contexto), ...validarPasso(3, campos, contexto) };
    if (Object.keys(e).length > 0) {
      mostrarErros(e);
      return null;
    }
    return await gravarRascunho();
  }

  // ═══ Revisar: salvar rascunho, ou preparar e começar/agendar ═══
  const agendado = campos.quando.modo === "agendado";

  async function concluir(comecar: boolean) {
    if (concluindo) return;
    const e = validarPasso(5, campos, contexto);
    if (Object.keys(e).length > 0) {
      mostrarErros(e);
      return;
    }
    const instante = agendado ? instanteDoAgendamento(campos.quando.data, campos.quando.hora, fuso) : null;
    ultimoPedido.current = comecar;
    setConcluindo(true);
    setErroFinal(null);
    try {
      let id = rascunho.current.id;
      if (progresso.current !== "pronta" || !id) id = await gravarRascunho();
      if (!comecar) {
        toast.success(t("Rascunho salvo."));
        router.push(`/app/campaigns/${id}`);
        return;
      }
      if (progresso.current !== "pronta") {
        await acao(id, "preparar");
        progresso.current = "pronta";
      }
      if (instante) {
        await acao(id, "agendar", { scheduled_at: instante.toISOString() });
        const data = dataNoFuso(instante, fuso) ?? "";
        const [, mes, dia] = data.split("-");
        toast.success(
          t("Campanha agendada para {data} às {hora}.")
            .replace("{data}", `${dia}/${mes}`)
            .replace("{hora}", horaNoFuso(instante, fuso) ?? ""),
        );
      } else {
        await acao(id, "iniciar");
        toast.success(t("Campanha criada."));
      }
      router.push(`/app/campaigns/${id}`);
    } catch (err) {
      setErroFinal(err instanceof Error && err.message ? err.message : t("Não foi possível salvar a campanha."));
      setConcluindo(false);
    }
  }

  // ═══ Fechar ═══
  const preenchido = camposMudaram(campos, inicial);
  function pedirFechar() {
    if (concluindo) return;
    if (preenchido) setSaindo(true);
    else onFechar();
  }

  const nomesDosNumeros = (tipo: TipoDeCampanha) =>
    cenario.todosOsCanais.filter((c) => tipoDoProvider(c.provider) === tipo).map((c) => channelLabel(c, t));
  const regras: Record<TipoDeCampanha, string[]> = {
    oficial: [t("Só modelos aprovados pela Meta"), t("Envio rápido, em lote"), t("Limite diário do número")],
    nao_oficial: [
      t("Texto livre e imagem"),
      t("Uma mensagem por vez, com intervalo"),
      t("Janela das {inicio}h às {fim}h")
        .replace("{inicio}", String(janelaDoNumero.inicio))
        .replace("{fim}", String(janelaDoNumero.fim)),
    ],
  };

  const erroDe = (campo: CampoDoPasso) => (erros[campo] ? textoDoErro(erros[campo], t) : null);
  const perdas = trocaPara ? perdasDaTroca(campos, trocaPara) : { imagem: false, intervalo: null };
  const semNumero = cenario.canais.data?.length === 0;

  return (
    <Sheet open onOpenChange={(aberto) => !aberto && pedirFechar()}>
      <SheetContent
        data-rd-campanha={rd("assistente")}
        className="flex h-full w-full max-w-none flex-col gap-0 p-0 sm:max-w-none lg:max-w-[720px]"
      >
        <div data-rd-campanha={rd("assistente-topo")} className="px-6 pt-5 pb-3.5">
          <SheetTitle className="text-xl font-bold">
            {modo === "editar" ? t("Editar campanha") : t("Nova campanha")}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {t("Isto cria um rascunho. Nada é enviado antes de você preparar a lista e iniciar.")}
          </SheetDescription>
        </div>

        <div className="border-b border-border px-6 pb-4">
          <ol data-rd-campanha={rd("passos")} aria-label={t("Passos da campanha")} className="flex gap-2.5">
            {PASSOS.map((n) => {
              const atual = n === passo;
              const feito = n !== passo && n <= alcancado;
              const conteudo = (
                <>
                  <span
                    aria-hidden
                    className={cn("block h-[3px] rounded-sm", n <= alcancado || atual ? "bg-accent-500" : "bg-border")}
                  />
                  <span className="mt-2 hidden items-center gap-2 text-left md:flex">
                    <span
                      aria-hidden
                      className={cn(
                        "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                        atual || feito ? "bg-accent-500 text-white" : "bg-surface-elevated text-muted-foreground",
                      )}
                    >
                      {n}
                    </span>
                    <span className={cn("text-[13px]", atual ? "font-semibold text-foreground" : "text-muted-foreground")}>
                      {nomes[n]}
                    </span>
                  </span>
                  <span className="sr-only md:hidden">{nomes[n]}</span>
                </>
              );
              return (
                <li
                  key={n}
                  data-rd-campanha={rd("passo")}
                  data-estado={atual ? "atual" : feito ? "feito" : "futuro"}
                  aria-current={atual ? "step" : undefined}
                  className="min-w-0 flex-1"
                >
                  {feito ? (
                    <button type="button" className="block w-full text-left" onClick={() => irPara(n)}>
                      {conteudo}
                    </button>
                  ) : (
                    <span className="block">{conteudo}</span>
                  )}
                </li>
              );
            })}
          </ol>
          <p className="mt-2 text-[13px] font-semibold md:hidden" aria-hidden>
            {t("Passo {n} de 5 · {nome}").replace("{n}", String(passo)).replace("{nome}", nomes[passo])}
          </p>
        </div>

        <p aria-live="polite" className="sr-only">
          {anuncio}
        </p>

        <div
          ref={corpoRef}
          data-rd-campanha={rd("assistente-corpo")}
          className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6"
        >
          {/* Os cinco passos ficam montados (os de fora, `hidden`): a imagem e o
              intervalo guardam estado próprio, e o Revisar precisa da miniatura. */}
          <section data-passo="1" hidden={passo !== 1} className="space-y-[18px]">
            <CabecaDoPasso
              pergunta={t("Por onde esta campanha vai sair?")}
              apoio={t("Cada caminho tem as próprias conexões e regras de envio.")}
            />
            {semNumero ? (
              <p className="text-sm text-warning-fg">
                {t("Nenhum número conectado. Conecte um em Conexões antes de criar a campanha.")}
              </p>
            ) : (
              <TipoDaCampanha
                valor={tipoMarcado}
                contagem={cenario.contagem}
                onChange={pedirTroca}
                detalhes={(tipo) => (
                  <div className="space-y-2 pt-1">
                    {nomesDosNumeros(tipo).length > 0 && (
                      <div>
                        <p className="text-xs font-bold text-muted-foreground uppercase">{t("Conexões")}</p>
                        <ul className="text-sm">
                          {nomesDosNumeros(tipo).map((nome) => (
                            <li key={nome}>{nome}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div>
                      <p className="text-xs font-bold text-muted-foreground uppercase">{t("Regras")}</p>
                      <ul className="list-disc pl-4 text-[13px]">
                        {regras[tipo].map((r) => (
                          <li key={r}>{r}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}
              />
            )}
            {erros.tipo && (
              <p id="tipo-erro" tabIndex={-1} data-erro-do-passo="" className="text-sm text-error-fg">
                {erroDe("tipo")}
              </p>
            )}
            <CampoNome
              campos={campos}
              setCampos={setCampos}
              erro={erroDe("nome")}
              placeholder={t("Ex.: Convite para a turma de janeiro")}
              ajuda={t("Só você e a equipe veem este nome.")}
            />
            {tipoMarcado !== null && (cenario.canaisDoTipo.length > 1 || (erros.canal && !erros.tipo)) && (
              <CampoCanal campos={campos} setCampos={setCampos} cenario={cenario} erro={erroDe("canal")} />
            )}
            {tipoMarcado !== null && <CamposDoRodizio campos={campos} setCampos={setCampos} cenario={cenario} />}
            <TrocaDeTipoDaCampanha
              para={trocaPara}
              perdas={perdas}
              onCancelar={() => setTrocaPara(null)}
              onConfirmar={() => trocarTipo(trocaPara ?? "nao_oficial")}
            />
          </section>

          <section data-passo="2" hidden={passo !== 2} className="space-y-[18px]">
            <CabecaDoPasso pergunta={t("Quem recebe?")} apoio={t("Escolha pelo menos um critério.")} />
            <PassoPublico
              campos={campos}
              setCampos={setCampos}
              modo={modoDoPublico}
              setModo={setModoDoPublico}
              pessoas={pessoas}
              contando={contando}
              erroDoPublico={erroDe("publico")}
              erroLia={erroDe("lia")}
            />
          </section>

          <section data-passo="3" hidden={passo !== 3} className="space-y-[18px]">
            <CabecaDoPasso
              pergunta={t("O que a mensagem diz?")}
              apoio={t("A prévia mostra como a pessoa vai ver.")}
            />
            <div className="grid gap-[18px] lg:grid-cols-[minmax(0,1fr)_280px]">
              <div className="min-w-0 space-y-4">
                <CamposDoConteudo
                  campos={campos}
                  setCampos={setCampos}
                  cenario={cenario}
                  campanhaId={campanhaId}
                  onMiniatura={setUrlDaImagem}
                  erroDoTexto={erroDe("texto")}
                  erroDoModelo={erroDe("modelo")}
                  ajudaDaImagem={
                    cenario.ehOficial ? t("A imagem vai no cabeçalho do modelo.") : t("O texto vai como legenda da imagem.")
                  }
                />
                <div data-rd-campanha={rd("teste")} className="space-y-1">
                  <BotaoTesteParaMim obterCampanhaId={campanhaParaOTeste} ehAdmin={ehAdmin} />
                  <p className="text-sm text-muted-foreground">
                    {t("Vai para o seu WhatsApp (o número do seu perfil), pelo número da campanha.")}
                  </p>
                </div>
              </div>
              <div className="lg:sticky lg:top-0 lg:self-start">
                <PreviaDoConteudo campos={campos} cenario={cenario} urlDaImagem={urlDaImagem} />
              </div>
            </div>
          </section>

          <section data-passo="4" hidden={passo !== 4} className="space-y-[18px]">
            <CabecaDoPasso pergunta={t("Quando enviar?")} />
            <PassoQuando
              campos={campos}
              setCampos={setCampos}
              cenario={cenario}
              janelaDoNumero={janelaDoNumero}
              pessoas={pessoas}
              fuso={fuso}
              agora={agora}
              erroData={erroDe("quando_data")}
              erroHora={erroDe("quando_hora")}
            />
          </section>

          <section data-passo="5" hidden={passo !== 5} className="space-y-[18px]">
            <CabecaDoPasso
              pergunta={t("Revisar")}
              apoio={t("Confira antes de começar. Depois que começa, você ainda pode pausar.")}
            />
            {erroFinal && (
              <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-error-500/10 px-3.5 py-3 text-sm text-error-fg">
                <span className="min-w-0 flex-1">{erroFinal}</span>
                <Button size="sm" variant="outline" onClick={() => void concluir(ultimoPedido.current)}>
                  {t("Tentar de novo")}
                </Button>
              </div>
            )}
            <ResumoDoAssistente
              campos={campos}
              cenario={cenario}
              modo={modoDoPublico}
              pessoas={pessoas}
              urlDaImagem={urlDaImagem}
              fuso={fuso}
              onAlterar={irPara}
            />
          </section>
        </div>

        <div
          data-rd-campanha={rd("assistente-rodape")}
          className="flex items-center gap-2 border-t border-border px-4 py-3 sm:px-6 sm:py-3.5"
        >
          {passo === 1 ? (
            <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={pedirFechar}>
              {t("Cancelar")}
            </Button>
          ) : (
            <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={voltar} disabled={concluindo}>
              {t("Voltar")}
            </Button>
          )}
          <div className="ml-auto flex flex-1 justify-end gap-2 sm:flex-none">
            {passo < 5 ? (
              <Button className="min-h-11 flex-1 sm:min-h-9 sm:flex-none" onClick={continuar}>
                {t("Continuar")}
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  className="min-h-11 sm:min-h-9"
                  disabled={concluindo}
                  onClick={() => void concluir(false)}
                >
                  {t("Salvar rascunho")}
                </Button>
                <Button className="min-h-11 flex-1 sm:min-h-9 sm:flex-none" disabled={concluindo} onClick={() => void concluir(true)}>
                  {concluindo ? t("Salvando…") : agendado ? t("Preparar e agendar") : t("Preparar e começar")}
                </Button>
              </>
            )}
          </div>
        </div>

        <AlertDialog open={saindo} onOpenChange={(aberto) => !aberto && setSaindo(false)}>
          <AlertDialogContent className="w-[calc(100%-1rem)]">
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Sair sem salvar?")}</AlertDialogTitle>
              <AlertDialogDescription>
                {rascunhoId
                  ? t("O rascunho fica salvo em Campanhas.")
                  : t("O que você preencheu nesta campanha será perdido.")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="gap-2">
              <AlertDialogCancel className="min-h-11 sm:min-h-0">{t("Continuar editando")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" className="min-h-11 sm:min-h-0" onClick={onFechar}>
                {t("Sair")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}

function CabecaDoPasso({ pergunta, apoio }: { pergunta: string; apoio?: string }) {
  const rd = useMarcaDaCampanha();
  return (
    <div data-rd-campanha={rd("passo-cabeca")} className="space-y-1">
      <h3
        tabIndex={-1}
        className="text-base font-bold outline-hidden"
      >
        {pergunta}
      </h3>
      {apoio && <p className="text-sm text-muted-foreground">{apoio}</p>}
    </div>
  );
}

function textoDoErro(p: ProblemaDoPasso, t: (s: string) => string): string {
  switch (p) {
    case "tipo":
      return t("Escolha por onde enviar.");
    case "nome":
      return t("Dê um nome à campanha.");
    case "canal":
      return t("Escolha o número que vai enviar.");
    case "criterio":
      return t("Escolha pelo menos um critério.");
    case "publico_zero":
      return t("Ninguém entra com esses critérios.");
    case "lia":
      return t("Informe a referência da avaliação (LIA).");
    case "texto":
      return t("Escreva a mensagem.");
    case "modelo":
      return t("Escolha um modelo aprovado e preencha as variáveis.");
    case "intervalo":
      return t("Confira o intervalo entre as mensagens.");
    case "janela":
      return t("A janela precisa terminar depois de começar.");
    case "quando_data":
      return t("Escolha uma data a partir de hoje.");
    case "quando_hora":
      return t("Escolha um horário daqui a pelo menos 15 minutos.");
  }
}

/**
 * Quantas pessoas o público alcança: a MESMA prévia de audiência do "Ver
 * quantas pessoas", chamada sozinha 400 ms depois da última mudança. Filtro
 * mudou = contagem nula até a resposta nova (uma resposta velha não vale).
 */
function useContagemDoPublico(
  campos: CamposDaCampanha,
  cenario: ReturnType<typeof useCenarioDaCampanha>,
  campanhaId: string | null,
): { pessoas: number | null; contando: boolean } {
  const { mutate: contar } = usePreviaDaAudiencia();
  const temCriterio = problemasDoPublico(campos).length === 0;
  const { ehOficial } = cenario;
  const { modelo, canal, texto } = campos;
  const filtro = useMemo(() => filtroDosCampos(campos), [campos]);
  const chave = JSON.stringify({
    audience_filter: filtro,
    message_body: ehOficial ? "" : texto,
    ...(campanhaId ? { campaign_id: campanhaId } : {}),
    ...(ehOficial && modelo
      ? { modelo: { channel_session_id: canal, name: modelo.name, language: modelo.language, variables: modelo.variables } }
      : {}),
  });
  const [resultado, setResultado] = useState<{ chave: string; n: number } | null>(null);
  const [falhou, setFalhou] = useState<string | null>(null);
  const vez = useRef(0);

  useEffect(() => {
    if (!temCriterio) return;
    const minha = ++vez.current;
    const espera = setTimeout(() => {
      contar(JSON.parse(chave) as Parameters<typeof contar>[0], {
        onSuccess: (d) => {
          if (vez.current === minha) setResultado({ chave, n: d.elegiveis });
        },
        onError: () => {
          if (vez.current === minha) setFalhou(chave);
        },
      });
    }, 400);
    return () => clearTimeout(espera);
  }, [chave, temCriterio, contar]);

  const pessoas = temCriterio && resultado?.chave === chave ? resultado.n : null;
  return { pessoas, contando: temCriterio && pessoas === null && falhou !== chave };
}
