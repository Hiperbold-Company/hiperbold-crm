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
 * Gravação em voo com campos velhos (o teste começou a gravar e a pessoa
 * seguiu digitando): ao terminar, se os campos mudaram, grava de novo antes de
 * preparar. Durante a corrente final, passos e campos ficam desabilitados.
 *
 * ═══ "Preparar e começar" ═══
 *
 * A ação `preparar` é síncrona: monta a lista e deixa a campanha `ready` na
 * mesma chamada. Por isso o botão encadeia salvar → preparar → iniciar (ou
 * agendar). Se a corrente quebrar depois de preparar, o "Tentar de novo" segue
 * do ponto em que parou, sem gravar nem preparar outra vez.
 *
 * ═══ Depois de preparada não há volta ao rascunho ═══
 *
 * O servidor não tem caminho de `ready` para `draft`. Então, preparada, o
 * conteúdo e o público (passos 1 a 3) ficam só leitura, com o aviso de cancelar
 * no detalhe e criar outra. O Quando segue editável: data e horário vão na ação
 * e o ritmo, que o PATCH aceita fora do rascunho, vai por PATCH (só os campos de
 * ritmo) antes de iniciar ou agendar.
 *
 * ═══ Resposta perdida ═══
 *
 * Erro de rede, prazo esgotado ou 409 no meio da corrente não dizem o que
 * aconteceu no servidor. A gaveta relê a campanha e segue do estado real:
 * `draft` → grava de novo; `ready` → inicia ou agenda; `scheduled`/`running` →
 * já deu certo. O POST de criação leva uma `Idempotency-Key` gerada uma vez por
 * gaveta e repetida (com o MESMO corpo) quando a resposta se perdeu: o retry
 * devolve a campanha já criada em vez de criar outra. Resposta que chegou (um
 * 422, por exemplo) troca a chave, porque o próximo corpo pode ser outro.
 */
import { useQueryClient } from "@tanstack/react-query";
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
import { usePreviaDaAudiencia } from "@/hooks/campanhas/useCampanhas";
import { usePacingKnobs } from "@/hooks/channels/usePacingKnobs";
import { channelLabel } from "@/hooks/channels/useChannelSessions";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { randomId } from "@/lib/random-id";
import { useMarcaDaCampanha } from "@/lib/redesign/campanha";
import { cn } from "@/lib/utils";

import { BotaoTesteParaMim, ErroDoTesteParaMim } from "../../[id]/_testeParaMim";
import {
  corpoDoRitmo,
  dataCurtaNoFuso,
  fusoValido,
  horaNoFuso,
  instanteDoAgendamento,
  menorTeto,
  validarPasso,
  validarRascunho,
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
  variaveisParaEnviar,
  type CamposDaCampanha,
} from "../camposDaCampanha";
import { ligarImagemNaCampanhaNova } from "../ligarImagemNaCampanhaNova";
import { CampoCanal, CampoNome, CamposDoConteudo, CamposDoRodizio, PreviaDoConteudo } from "../SecoesDaCampanha";
import { TipoDaCampanha, tipoDoProvider, type TipoDeCampanha } from "../TipoDaCampanha";
import { TrocaDeTipoDaCampanha } from "../TrocaDeTipoDaCampanha";
import { useCenarioDaCampanha } from "../useCenarioDaCampanha";
import { PassoPublico, type ContagemDoPublico } from "./PassoPublico";
import { PassoQuando, type OrigemDoFuso } from "./PassoQuando";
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

/** Quantas vezes a corrente relê a campanha depois de uma resposta perdida. */
const RELEITURAS = 2;

type Progresso = "nada" | "pronta";
type Fim = "rascunho" | "agendada" | "iniciada";

/** Erro com a frase pronta para a faixa do Revisar. */
class ErroDaCorrente extends Error {}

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

/** Status de borda (gateway, indisponível, prazo, prazo da Cloudflare): o servidor pode ter feito o efeito. */
const STATUS_INCERTOS = [409, 502, 503, 504, 524];

/** A resposta não diz o que aconteceu no servidor: rede, prazo esgotado, 409 ou erro de borda (502/503/504/524). */
function respostaIncerta(err: unknown): boolean {
  if (err instanceof ApiError) return STATUS_INCERTOS.includes(err.status);
  if (err instanceof ErroDoTesteParaMim || err instanceof ErroDaCorrente) return false;
  return err instanceof TypeError || (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError"));
}

/** O POST não tem resposta conhecida (rede, prazo, ou outra igual em curso): repetir com a MESMA chave. */
function postSemResposta(err: unknown): boolean {
  if (err instanceof ApiError) return err.code === "idempotency_in_progress" || (err.status !== 409 && respostaIncerta(err));
  return respostaIncerta(err);
}

export function AssistenteDaCampanha({ modo, inicial, campanhaId, imagemSalva = null, onFechar }: PropsDoAssistente) {
  const t = useT();
  const tag = useTagDeIdioma();
  const router = useRouter();
  const qc = useQueryClient();
  const rd = useMarcaDaCampanha();
  const fusoDaOrganizacao = useFusoDaOrganizacao();
  const ehAdmin = usePapelNaOrganizacao() === "admin";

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
  const [progresso, setProgressoNaTela] = useState<Progresso>("nada");
  const preparada = progresso === "pronta";

  // ═══ O rascunho gravado ═══
  const [rascunhoId, setRascunhoId] = useState<string | null>(campanhaId);
  // Os campos da última gravação (o diálogo de sair compara com eles).
  const [salvoComo, setSalvoComo] = useState<CamposDaCampanha>(inicial);
  const rascunho = useRef<{ id: string | null; imagemPath: string | null; arquivoLigado: File | null }>({
    id: campanhaId,
    imagemPath: imagemSalva,
    arquivoLigado: null,
  });
  const gravando = useRef<Promise<string> | null>(null);
  const ultimoGravado = useRef<CamposDaCampanha | null>(campanhaId ? inicial : null);
  const progressoRef = useRef<Progresso>("nada");
  const ritmoPreparado = useRef<string | null>(null);
  const concluindoRef = useRef(false);
  // O POST de criação: a chave desta gaveta, e o corpo cuja resposta se perdeu.
  const chaveDoPost = useRef<string>("");
  const postPendente = useRef<{ chave: string; corpo: Record<string, unknown> } | null>(null);
  // O "Tentar de novo" repete o que a pessoa pediu: salvar o rascunho ou começar.
  const ultimoPedido = useRef<boolean>(true);
  // Os campos do último render, para quem lê depois de um `await`.
  const camposRef = useRef(campos);
  useEffect(() => {
    camposRef.current = campos;
  }, [campos]);

  const corpoRef = useRef<HTMLDivElement>(null);
  const primeiraPintura = useRef(true);
  const passoRef = useRef(passo);
  const focoDeErroPendente = useRef(false);
  useEffect(() => {
    passoRef.current = passo;
  }, [passo]);

  // ═══ A contagem do público (a prévia de audiência, com espera de 400 ms) ═══
  const contagem = useContagemDoPublico(campos, cenario, rascunhoId);
  const { pessoas } = contagem;

  // ═══ O número: janela, tetos e fuso ═══
  const knobs = usePacingKnobs(campos.canal !== "");
  const doCanal = knobs.data?.items.find((i) => i.channel_session.id === campos.canal);
  const doNumero = doCanal?.effective;
  const janelaDoNumero = doNumero ? { inicio: doNumero.windowStartHour, fim: doNumero.windowEndHour } : JANELA_PADRAO;
  const tetosDoNumero = {
    diario: menorTeto(doCanal?.channel_session.daily_message_limit, doCanal?.warmup?.cap_today),
  };
  const fusoDoNumero = doNumero?.timezone;
  const origemDoFuso: OrigemDoFuso =
    fusoDoNumero && fusoValido(fusoDoNumero) === fusoDoNumero
      ? "numero"
      : fusoDaOrganizacao && fusoValido(fusoDaOrganizacao) === fusoDaOrganizacao
        ? "empresa"
        : "padrao";
  const fuso = fusoValido(origemDoFuso === "numero" ? fusoDoNumero : origemDoFuso === "empresa" ? fusoDaOrganizacao : null);

  const agora = new Date();
  const contextoEm = (instante: Date) => ({
    ehOficial: cenario.ehOficial,
    modeloPronto: cenario.modeloPronto,
    pessoas,
    agora: instante,
    fuso,
  });

  const nomes: Record<PassoDoAssistente, string> = {
    1: t("Tipo"),
    2: t("Público"),
    3: t("Mensagem"),
    4: t("Quando"),
    5: t("Revisar"),
  };

  /** Preparada, os passos 1–3 (conteúdo e público) não mudam; gravando, nada muda. */
  const passoTravado = (n: PassoDoAssistente) => concluindo || (preparada && n <= 3);

  // Foco no título ao trocar de passo; foco no primeiro campo errado ao validar.
  // O foco de erro só acontece quando há erro novo — trocar de passo depois
  // não o repete (senão roubaria o foco do título).
  useEffect(() => {
    if (primeiraPintura.current) {
      primeiraPintura.current = false;
      return;
    }
    if (focoDeErroPendente.current) return;
    corpoRef.current?.querySelector<HTMLElement>(`[data-passo="${passo}"] h3`)?.focus();
  }, [passo]);

  useEffect(() => {
    if (focoNoErro === 0) return;
    focoDeErroPendente.current = false;
    const corpo = corpoRef.current?.querySelector<HTMLElement>(`[data-passo="${passoRef.current}"]`);
    const alvo = corpo?.querySelector<HTMLElement>('[aria-invalid="true"], [data-erro-do-passo]');
    if (!alvo) return;
    // Erro dentro de um bloco recolhido: abre antes de focar.
    for (let el: HTMLElement | null = alvo; el; el = el.parentElement) {
      if (el instanceof HTMLDetailsElement) el.open = true;
    }
    alvo.focus();
    alvo.scrollIntoView?.({ block: "center" });
  }, [focoNoErro]);

  // ═══ Alteração não salva: fechar a aba ou sair por um link ═══
  const sujo = camposMudaram(campos, salvoComo);
  useEffect(() => {
    if (!sujo || concluindo) return;
    const avisar = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    // Navegação interna (links do app, como "Conexões" e "Conectar") não
    // dispara `beforeunload`: o clique em `<a href>` da mesma origem pede
    // confirmação, na captura, antes do Link. (Mesma guarda do formulário.)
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
  }, [sujo, concluindo, t]);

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
    focoDeErroPendente.current = true;
    if (destino !== passo) irPara(destino);
    setErros(e);
    setFocoNoErro((n) => n + 1);
  }

  // O passo 2 espera a contagem: sem ela, o zero não seria pego.
  const temCriterio = problemasDoPublico(campos).length === 0;
  const esperandoContagem = passo === 2 && !preparada && temCriterio && pessoas === null && !contagem.falhou;

  function continuar() {
    if (esperandoContagem || concluindo) return;
    const e = preparada && passo <= 3 ? {} : validarPasso(passo, campos, contextoEm(new Date()));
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
    if (novo === tipoMarcado || passoTravado(1)) return;
    const perdas = perdasDaTroca(campos, novo);
    if (perdas.imagem || perdas.intervalo) setTrocaPara(novo);
    else trocarTipo(novo);
  }
  function trocarTipo(novo: TipoDeCampanha) {
    const doNovo = cenario.todosOsCanais.filter((c) => tipoDoProvider(c.provider) === novo).map((c) => c.id);
    setCampos((atual) => trocarTipoNosCampos(atual, novo, doNovo));
    setTrocaPara(null);
  }

  // ═══ Servidor ═══
  function invalidar(id: string, acao = false) {
    void qc.invalidateQueries({ queryKey: ["campanha", id] });
    void qc.invalidateQueries({ queryKey: ["campanhas"] });
    if (acao) {
      void qc.invalidateQueries({ queryKey: ["campanha-metricas", id] });
      void qc.invalidateQueries({ queryKey: ["campanha-destinatarios", id] });
    }
  }

  async function criarNoServidor(corpo: Record<string, unknown>): Promise<string> {
    if (!chaveDoPost.current) chaveDoPost.current = randomId();
    const pendente = postPendente.current;
    const envio = pendente ?? { chave: chaveDoPost.current, corpo };
    try {
      const criada = await apiClient.post<{ data: { id: string } }>("/api/v1/campaigns", envio.corpo, {
        idempotencyKey: envio.chave,
      });
      postPendente.current = null;
      chaveDoPost.current = randomId();
      const id = criada.data.id;
      rascunho.current.id = id;
      setRascunhoId(id);
      void qc.invalidateQueries({ queryKey: ["campanhas"] });
      // A criação repetida levou o corpo de antes: o de agora vai por PATCH.
      if (pendente && JSON.stringify(pendente.corpo) !== JSON.stringify(corpo)) {
        await apiClient.patch(`/api/v1/campaigns/${id}`, corpo);
        invalidar(id);
      }
      return id;
    } catch (err) {
      if (postSemResposta(err)) {
        postPendente.current = envio;
      } else {
        // Resposta conhecida (ex.: 422): a próxima tentativa é outra operação.
        postPendente.current = null;
        chaveDoPost.current = randomId();
      }
      throw err;
    }
  }

  // ═══ Gravar o rascunho (uma gravação em voo por vez) ═══
  async function gravarRascunho(): Promise<string> {
    if (gravando.current) return gravando.current;
    const tarefa = (async () => {
      const c = camposRef.current;
      const ctx = { ehOficial: cenario.ehOficial, podeTerImagem: cenario.podeTerImagem };
      const corpo = corpoDaCampanha(c, ctx) as Record<string, unknown>;
      const arquivo = ctx.podeTerImagem ? c.arquivoDaImagem : null;
      const daImagemSalva = ctx.podeTerImagem ? c.imagem : null;
      let id = rascunho.current.id;
      if (!id) {
        id = await criarNoServidor(corpo);
      } else {
        await apiClient.patch(`/api/v1/campaigns/${id}`, {
          ...corpo,
          // A imagem só vai quando mudou; a escolhida agora (arquivo) sobe abaixo.
          ...(arquivo ? {} : dadosDaImagem(daImagemSalva, rascunho.current.imagemPath)),
        });
        invalidar(id);
        if (!arquivo) rascunho.current.imagemPath = daImagemSalva?.storage_path ?? null;
      }
      if (arquivo && arquivo !== rascunho.current.arquivoLigado) {
        const ligada = await ligarImagemNaCampanhaNova(id, arquivo);
        if (!ligada.ok) throw new ErroDoTesteParaMim(t("A campanha foi salva, mas a imagem não."));
        rascunho.current.arquivoLigado = arquivo;
        rascunho.current.imagemPath = ligada.imagem?.storage_path ?? null;
        invalidar(id);
      }
      ultimoGravado.current = c;
      setSalvoComo(c);
      return id;
    })();
    gravando.current = tarefa;
    try {
      return await tarefa;
    } finally {
      gravando.current = null;
    }
  }

  /** Grava, e grava de novo enquanto os campos mudaram desde o começo da gravação. */
  async function gravarAteEmDia(): Promise<string> {
    let id = await gravarRascunho();
    for (let i = 0; i < 3; i++) {
      const gravado = ultimoGravado.current;
      if (gravado && !camposMudaram(camposRef.current, gravado)) break;
      id = await gravarRascunho();
    }
    return id;
  }

  async function acao(id: string, nome: "preparar" | "iniciar" | "agendar", corpo: Record<string, unknown> = {}) {
    await apiClient.post(`/api/v1/campaigns/${id}/${nome}`, corpo);
    invalidar(id, true);
  }

  function setProgresso(p: Progresso) {
    progressoRef.current = p;
    setProgressoNaTela(p);
    ritmoPreparado.current = p === "pronta" ? JSON.stringify(corpoDoRitmo(camposRef.current, cenario.ehOficial)) : null;
  }

  // ═══ "Enviar um teste para mim" (passo 3) ═══
  async function campanhaParaOTeste(): Promise<string | null> {
    // Preparada, a campanha não muda mais por aqui: testa o que está salvo.
    if (progressoRef.current === "pronta" && rascunho.current.id) return rascunho.current.id;
    const ctx = contextoEm(new Date());
    const e = { ...validarPasso(1, campos, ctx), ...validarPasso(2, campos, ctx), ...validarPasso(3, campos, ctx) };
    if (Object.keys(e).length > 0) {
      mostrarErros(e);
      return null;
    }
    return await gravarAteEmDia();
  }

  // ═══ Revisar: salvar rascunho, ou preparar e começar/agendar ═══
  const agendado = campos.quando.modo === "agendado";

  /** A corrente, do ponto em que está: gravar → preparar → (ritmo) → iniciar/agendar. */
  async function corrente(comecar: boolean, instante: Date | null): Promise<{ id: string; fim: Fim }> {
    let id: string;
    if (progressoRef.current !== "pronta" || !rascunho.current.id) {
      id = await gravarAteEmDia();
      if (!comecar) return { id, fim: "rascunho" };
      await acao(id, "preparar");
      setProgresso("pronta");
    } else {
      if (!comecar) throw new ErroDaCorrente(textoDePreparada(t));
      id = rascunho.current.id;
      // O ritmo mudou depois de preparar: só ele vai por PATCH (o servidor aceita fora do rascunho).
      const ritmo = corpoDoRitmo(camposRef.current, cenario.ehOficial);
      if (JSON.stringify(ritmo) !== ritmoPreparado.current) {
        await apiClient.patch(`/api/v1/campaigns/${id}`, ritmo);
        invalidar(id);
        ritmoPreparado.current = JSON.stringify(ritmo);
        // Já gravado: o diálogo de sair e o beforeunload não acusam mudança que o servidor tem.
        setSalvoComo(camposRef.current);
      }
    }
    if (instante) await acao(id, "agendar", { scheduled_at: instante.toISOString() });
    else await acao(id, "iniciar");
    return { id, fim: instante ? "agendada" : "iniciada" };
  }

  /** A corrente, relendo a campanha quando uma resposta se perde. */
  async function correnteComReleitura(comecar: boolean, instante: Date | null): Promise<{ id: string; fim: Fim }> {
    for (let volta = 0; ; volta++) {
      try {
        return await corrente(comecar, instante);
      } catch (err) {
        if (volta >= RELEITURAS || !respostaIncerta(err)) throw err;
        const id = rascunho.current.id;
        // O POST ficou sem resposta: o próximo giro o repete com a mesma chave.
        if (!id) continue;
        let status: string | undefined;
        try {
          status = (await apiClient.get<{ data: { status: string } }>(`/api/v1/campaigns/${id}`)).data?.status;
        } catch {
          throw err;
        }
        invalidar(id, true);
        if (status === "draft") {
          setProgresso("nada");
          continue;
        }
        if (status === "ready") {
          if (progressoRef.current !== "pronta") setProgresso("pronta");
          if (!comecar) throw new ErroDaCorrente(textoDePreparada(t));
          continue;
        }
        if (status === "scheduled" || status === "running") {
          if (progressoRef.current !== "pronta") setProgresso("pronta");
          if (!comecar) throw new ErroDaCorrente(textoDePreparada(t));
          return { id, fim: status === "scheduled" ? "agendada" : "iniciada" };
        }
        throw err;
      }
    }
  }

  async function concluir(comecar: boolean) {
    if (concluindoRef.current) return;
    // O relógio do clique, não o do último render (a regra dos 15 minutos).
    const agoraDoClique = new Date();
    const ctx = contextoEm(agoraDoClique);
    const e = !comecar
      ? validarRascunho(campos, ctx)
      : preparada
        ? validarPasso(4, campos, ctx)
        : validarPasso(5, campos, ctx);
    if (Object.keys(e).length > 0) {
      mostrarErros(e);
      return;
    }
    const instante = comecar && agendado ? instanteDoAgendamento(campos.quando.data, campos.quando.hora, fuso) : null;
    ultimoPedido.current = comecar;
    concluindoRef.current = true;
    setConcluindo(true);
    setErroFinal(null);
    try {
      const { id, fim } = await correnteComReleitura(comecar, instante);
      if (fim === "rascunho") {
        toast.success(t("Rascunho salvo."));
      } else if (fim === "agendada") {
        toast.success(
          instante
            ? t("Campanha agendada para {data} às {hora}.")
                .replace("{data}", dataCurtaNoFuso(instante, fuso, tag, agoraDoClique))
                .replace("{hora}", horaNoFuso(instante, fuso) ?? "")
            : t("Campanha agendada."),
        );
      } else {
        toast.success(t("Campanha criada."));
      }
      router.push(`/app/campaigns/${id}`);
    } catch (err) {
      setErroFinal(mensagemDoErro(err, t));
      concluindoRef.current = false;
      setConcluindo(false);
    }
  }

  function irAoDetalhe() {
    const id = rascunho.current.id;
    if (id) router.push(`/app/campaigns/${id}`);
  }

  // ═══ Fechar ═══
  function pedirFechar() {
    if (concluindo) return;
    if (sujo) setSaindo(true);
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
  const avisoDePreparada = preparada && (
    <p role="note" className="rounded-lg bg-warning-bg px-3.5 py-3 text-sm text-warning-fg">
      {textoDePreparada(t)}
    </p>
  );
  const fieldset = "m-0 min-w-0 space-y-[18px] border-0 p-0";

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
                    <span className={cn("text-sm", atual ? "font-semibold text-foreground" : "text-muted-foreground")}>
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
                    <button
                      type="button"
                      className="block w-full text-left disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={passoTravado(n) || concluindo}
                      onClick={() => irPara(n)}
                    >
                      {conteudo}
                    </button>
                  ) : (
                    <span className="block">{conteudo}</span>
                  )}
                </li>
              );
            })}
          </ol>
          <p className="mt-2 text-sm font-semibold md:hidden" aria-hidden>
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
            {avisoDePreparada}
            <fieldset disabled={passoTravado(1)} className={fieldset}>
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
                            {nomesDosNumeros(tipo).map((nome, i) => (
                              // Dois números podem ter o mesmo nome: a posição desempata a chave.
                              <li key={`${i}-${nome}`}>{nome}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      <div>
                        <p className="text-xs font-bold text-muted-foreground uppercase">{t("Regras")}</p>
                        <ul className="list-disc pl-4 text-sm">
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
            </fieldset>
            <TrocaDeTipoDaCampanha
              para={trocaPara}
              perdas={perdas}
              onCancelar={() => setTrocaPara(null)}
              onConfirmar={() => trocarTipo(trocaPara ?? "nao_oficial")}
            />
          </section>

          <section data-passo="2" hidden={passo !== 2} className="space-y-[18px]">
            <CabecaDoPasso pergunta={t("Quem recebe?")} apoio={t("Escolha pelo menos um critério.")} />
            {avisoDePreparada}
            <fieldset disabled={passoTravado(2)} className={fieldset}>
              <PassoPublico
                campos={campos}
                setCampos={setCampos}
                modo={modoDoPublico}
                setModo={setModoDoPublico}
                contagem={contagem}
                erroDoPublico={erroDe("publico")}
                erroLia={erroDe("lia")}
                travado={passoTravado(2)}
              />
            </fieldset>
          </section>

          <section data-passo="3" hidden={passo !== 3} className="space-y-[18px]">
            <CabecaDoPasso
              pergunta={t("O que a mensagem diz?")}
              apoio={t("A prévia mostra como a pessoa vai ver.")}
            />
            {avisoDePreparada}
            <div className="grid gap-[18px] lg:grid-cols-[minmax(0,1fr)_280px]">
              <div className="min-w-0 space-y-4">
                <fieldset disabled={passoTravado(3)} className={fieldset}>
                  <CamposDoConteudo
                    campos={campos}
                    setCampos={setCampos}
                    cenario={cenario}
                    campanhaId={campanhaId}
                    onMiniatura={setUrlDaImagem}
                    imagemTravada={passoTravado(3)}
                    erroDoTexto={erroDe("texto")}
                    erroDoModelo={erroDe("modelo")}
                    ajudaDaImagem={
                      cenario.ehOficial ? t("A imagem vai no cabeçalho do modelo.") : t("O texto vai como legenda da imagem.")
                    }
                  />
                </fieldset>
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
            <fieldset disabled={passoTravado(4)} className={fieldset}>
              <PassoQuando
                campos={campos}
                setCampos={setCampos}
                cenario={cenario}
                janelaDoNumero={janelaDoNumero}
                tetosDoNumero={tetosDoNumero}
                pessoas={pessoas}
                fuso={fuso}
                origemDoFuso={origemDoFuso}
                agora={agora}
                erroData={erroDe("quando_data")}
                erroHora={erroDe("quando_hora")}
              />
            </fieldset>
          </section>

          <section data-passo="5" hidden={passo !== 5} className="space-y-[18px]">
            <CabecaDoPasso
              pergunta={t("Revisar")}
              apoio={t("Confira antes de começar. Depois que começa, você ainda pode pausar.")}
            />
            {avisoDePreparada}
            {erroFinal && (
              <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-error-500/10 px-3.5 py-3 text-sm text-error-fg">
                <span className="min-w-0 flex-1">{erroFinal}</span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={concluindo}
                  onClick={() => void concluir(preparada ? true : ultimoPedido.current)}
                >
                  {t("Tentar de novo")}
                </Button>
              </div>
            )}
            <ResumoDoAssistente
              campos={campos}
              cenario={cenario}
              modo={modoDoPublico}
              pessoas={pessoas}
              contagemFalhou={contagem.falhou}
              urlDaImagem={urlDaImagem}
              fuso={fuso}
              agora={agora}
              podeAlterar={(n) => !passoTravado(n)}
              onAlterar={irPara}
            />
          </section>
        </div>

        <div
          data-rd-campanha={rd("assistente-rodape")}
          className="flex items-center gap-2 border-t border-border px-4 py-3 sm:px-6 sm:py-3.5"
        >
          {passo === 1 ? (
            <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={pedirFechar} disabled={concluindo}>
              {t("Cancelar")}
            </Button>
          ) : (
            <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={voltar} disabled={concluindo}>
              {t("Voltar")}
            </Button>
          )}
          <div className="ml-auto flex flex-1 justify-end gap-2 sm:flex-none">
            {passo < 5 ? (
              <Button
                className="min-h-11 flex-1 sm:min-h-9 sm:flex-none"
                onClick={continuar}
                disabled={esperandoContagem || concluindo}
              >
                {esperandoContagem ? t("Contando…") : t("Continuar")}
              </Button>
            ) : (
              <>
                {preparada ? (
                  <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={concluindo} onClick={irAoDetalhe}>
                    {t("Ir ao detalhe")}
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    className="min-h-11 sm:min-h-9"
                    disabled={concluindo}
                    onClick={() => void concluir(false)}
                  >
                    {t("Salvar rascunho")}
                  </Button>
                )}
                <Button className="min-h-11 flex-1 sm:min-h-9 sm:flex-none" disabled={concluindo} onClick={() => void concluir(true)}>
                  {concluindo
                    ? t("Salvando…")
                    : preparada
                      ? agendado
                        ? t("Agendar")
                        : t("Começar agora")
                      : agendado
                        ? t("Preparar e agendar")
                        : t("Preparar e começar")}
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
                {modo === "editar" || rascunhoId
                  ? t("As mudanças desde o último salvamento serão perdidas.")
                  : t("O que você preencheu nesta campanha será perdido.")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="gap-2">
              <AlertDialogCancel className="min-h-11 sm:min-h-0">{t("Continuar editando")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" className="min-h-11 sm:min-h-0" onClick={onFechar}>
                {t("Sair sem salvar")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}

function textoDePreparada(t: (s: string) => string): string {
  return t("A campanha já foi preparada. Para mudar o conteúdo ou o público, cancele-a no detalhe e crie outra.");
}

function mensagemDoErro(err: unknown, t: (s: string) => string): string {
  if (err instanceof ErroDaCorrente || err instanceof ErroDoTesteParaMim) return err.message;
  if (err instanceof ApiError && err.message && err.message !== err.code && !/^HTTP \d+$/.test(err.message)) {
    return err.message;
  }
  if (respostaIncerta(err)) return t("Sem resposta do servidor. Confira a conexão e tente de novo.");
  return t("Não foi possível salvar a campanha.");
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
    case "legenda":
      return t("Com imagem, o texto vira legenda e vai até 1024 caracteres.");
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
 *
 * A chave da contagem é o filtro (e o modelo, no oficial). O texto só entra
 * quando há imagem — aí a legenda conta (o teto de 1.024 caracteres por
 * destinatário) — ou quando tem variável `{{...}}` (a prévia exclui quem não
 * tem o dado), e entra pela mesma espera de 400 ms. Falha não vira aviso
 * solto (toast): a tela mostra "Não foi possível contar agora." com "Tentar de
 * novo".
 */
function useContagemDoPublico(
  campos: CamposDaCampanha,
  cenario: ReturnType<typeof useCenarioDaCampanha>,
  campanhaId: string | null,
): ContagemDoPublico {
  const { mutate: contar } = usePreviaDaAudiencia({ silencioso: true });
  const temCriterio = problemasDoPublico(campos).length === 0;
  const { ehOficial, podeTerImagem } = cenario;
  const { modelo, canal, texto, imagem, arquivoDaImagem } = campos;
  const { filtroSalvo, comAlgumaTag, semTags, semInteracao, funilDoPublico, etapaDoPublico, limite } = campos;
  const filtro = useMemo(
    () => filtroDosCampos({ ...campos, filtroSalvo, comAlgumaTag, semTags, semInteracao, funilDoPublico, etapaDoPublico, limite }),
    // `filtroDosCampos` só lê estes campos: digitar a mensagem não refaz o filtro.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filtroSalvo, comAlgumaTag, semTags, semInteracao, funilDoPublico, etapaDoPublico, limite],
  );
  const comImagem = !ehOficial && podeTerImagem && (imagem !== null || arquivoDaImagem !== null);
  // A legenda conta com imagem; sem imagem o texto só pesa quando tem variável
  // `{{...}}` — a prévia exclui por `variavel_ausente`.
  const temImagem = imagem !== null || arquivoDaImagem !== null;
  const comVariavel = !ehOficial && /\{\{[^}]*\}\}/.test(texto);
  const textoQueConta = comImagem || comVariavel ? texto : "";
  const chave = useMemo(
    () =>
      JSON.stringify({
        audience_filter: filtro,
        message_body: textoQueConta,
        ...(campanhaId ? { campaign_id: campanhaId } : {}),
        // D-251: com imagem, a contagem aplica o teto da legenda, como a preparação.
        ...(comImagem ? { com_imagem: true, dividir: campos.dividir === true } : {}),
        ...(ehOficial && modelo
          ? {
              modelo: {
                channel_session_id: canal,
                name: modelo.name,
                language: modelo.language,
                variables: variaveisParaEnviar(modelo.variables),
              },
              ...(temImagem ? { imagem_a_seguir: true } : {}),
            }
          : {}),
      }),
    [filtro, textoQueConta, campanhaId, ehOficial, modelo, canal, comImagem, campos.dividir, temImagem],
  );
  const [tentativa, setTentativa] = useState(0);
  const [resultado, setResultado] = useState<{ chave: string; n: number } | null>(null);
  const [falhou, setFalhou] = useState<string | null>(null);
  const vez = useRef(0);
  const marca = `${tentativa}|${chave}`;

  useEffect(() => {
    if (!temCriterio) return;
    const minha = ++vez.current;
    const espera = setTimeout(() => {
      contar(JSON.parse(chave) as Parameters<typeof contar>[0], {
        onSuccess: (d) => {
          if (vez.current === minha) setResultado({ chave, n: d.elegiveis });
        },
        onError: () => {
          if (vez.current === minha) setFalhou(`${tentativa}|${chave}`);
        },
      });
    }, 400);
    return () => clearTimeout(espera);
  }, [chave, temCriterio, contar, tentativa]);

  const pessoas = temCriterio && resultado?.chave === chave ? resultado.n : null;
  const falhouAgora = temCriterio && pessoas === null && falhou === marca;
  return {
    pessoas,
    contando: temCriterio && pessoas === null && !falhouAgora,
    falhou: falhouAgora,
    recontar: () => setTentativa((n) => n + 1),
  };
}
