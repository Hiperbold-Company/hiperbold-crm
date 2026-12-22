/**
 * O ESTADO ÚNICO do formulário de campanha — o mesmo na criação e na edição.
 *
 * Antes, cada tela tinha os seus `useState` soltos e as duas divergiram: a edição
 * perdia os filtros de funil e etapa do público (e os apagava ao salvar), não
 * mostrava o ritmo e a criação não oferecia imagem. Com um objeto só e funções
 * puras, a divergência deixa de ter onde morar.
 *
 * ═══ Validação por grupo ═══
 *
 * Cada grupo tem a sua função, para um assistente em passos poder travar o
 * "Próximo" de cada um sem reimplementar a regra:
 *
 *   Tipo              → `problemasDePorOndeEnviar` (tipo, número, nome, base legal)
 *   Público           → `problemasDoPublico`
 *   Mensagem          → `problemasDaMensagem`
 *   Quando e ritmo    → `problemasDoRitmo`
 *   Revisar           → `problemasDaCampanha` (a soma; vazio = pode salvar)
 *
 * "Quem responder" não tem regra própria: tudo em branco é válido (vale o número).
 *
 * O que vem do servidor (o número aceita modelo? o modelo está completo?) entra
 * pelo `ContextoDaCampanha` — este módulo não busca nada.
 */
import { erroDaJanela } from "@/lib/campanhas/janela";
import type { CampanhaDetalhada } from "@/hooks/campanhas/useCampanhas";
import { legendaPassaDoTeto, textoQueViraLegenda } from "@/lib/campanhas/imagem";
import type { FonteDaCampanha } from "@/lib/campanhas/modelo";

import type { ImagemDaCampanhaValor } from "./ImagemDaCampanha";
import type { ValoresDoIntervalo } from "./IntervaloDaCampanha";
import type { EscolhaDoModelo } from "./ModeloDaCampanha";
import type { TipoDeCampanha } from "./TipoDaCampanha";
import type { Velocidade } from "./VelocidadeDaCampanha";

export interface IntervaloDoFormulario {
  valores: ValoresDoIntervalo;
  valido: boolean;
}

export interface CamposDaCampanha {
  /** O tipo que a pessoa escolheu; `null` = deduzido do número (ou dos números conectados). */
  tipoEscolhido: TipoDeCampanha | null;
  nome: string;
  canal: string;
  /** Números extras do rodízio (só no não oficial). */
  extras: string[];
  baseLegal: "consent" | "legitimate_interest";
  liaRef: string;

  /**
   * O filtro salvo, inteiro. O formulário só edita parte dele; o resto
   * (`com_todas_tags`, `responsaveis`, `origens`, `incluir_contatos`…) volta
   * intacto no PATCH — a tela não apaga o que não mostra.
   */
  filtroSalvo: Record<string, unknown>;
  comAlgumaTag: string;
  semTags: string;
  semInteracao: string;
  funilDoPublico: string;
  etapaDoPublico: string;
  limite: string;

  texto: string;
  modelo: EscolhaDoModelo | null;
  /** A imagem que já está no Storage (salva, ou subida na edição e ainda não ligada). */
  imagem: ImagemDaCampanhaValor | null;
  /** A imagem escolhida na CRIAÇÃO: fica na memória e sobe depois que a campanha existe. */
  arquivoDaImagem: File | null;
  /**
   * `split_messages` da campanha salva — só leitura nesta tela (D-251): com
   * balões, só o 1º vira legenda da imagem. Ausente = um balão só.
   */
  dividir?: boolean;

  funil: string;
  etapa: string;
  agente: string;

  intervalo: IntervaloDoFormulario;
  /**
   * A troca para o oficial limpou um intervalo que existia: o corpo manda
   * `intervalo_segundos: null` (o diálogo prometeu remover). Sem troca, o
   * oficial não manda o intervalo — e o fixo salvo fica.
   */
  limparIntervalo: boolean;
  velocidade: Velocidade;
  janelaInicio: string;
  janelaFim: string;
  tetoDiario: string;
  tetoHorario: string;

  /**
   * Quando a campanha começa. NÃO vai no corpo do POST/PATCH: agendar é a ação
   * `agendar` (`/api/v1/campaigns/:id/agendar`), que recebe o instante calculado
   * por `instanteDoAgendamento` (`assistenteDaCampanha.ts`). `data` é
   * `AAAA-MM-DD` e `hora` é `HH:MM`, as duas no fuso da organização.
   */
  quando: QuandoDaCampanha;
}

export interface QuandoDaCampanha {
  modo: "agora" | "agendado";
  data: string;
  hora: string;
}

export interface ContextoDaCampanha {
  /** O número escolhido manda modelo aprovado (decisão do servidor). */
  ehOficial: boolean;
  /** Modelo escolhido, encontrado na lista do número e com todas as variáveis com origem. */
  modeloPronto: boolean;
}

export const INTERVALO_VAZIO: IntervaloDoFormulario = {
  valores: { intervalo_segundos: null, intervalo_variacao_segundos: 0 },
  valido: true,
};

export const CAMPOS_INICIAIS: CamposDaCampanha = {
  tipoEscolhido: null,
  nome: "",
  canal: "",
  extras: [],
  baseLegal: "consent",
  liaRef: "",
  filtroSalvo: {},
  comAlgumaTag: "",
  semTags: "",
  semInteracao: "",
  funilDoPublico: "",
  etapaDoPublico: "",
  limite: "100",
  texto: "",
  modelo: null,
  imagem: null,
  arquivoDaImagem: null,
  funil: "",
  etapa: "",
  agente: "",
  intervalo: INTERVALO_VAZIO,
  limparIntervalo: false,
  velocidade: "gradual",
  janelaInicio: "",
  janelaFim: "",
  tetoDiario: "",
  tetoHorario: "",
  quando: { modo: "agora", data: "", hora: "" },
};

/** Os campos de uma campanha salva — a carga da edição. */
export function camposDaCampanhaSalva(c: CampanhaDetalhada): CamposDaCampanha {
  const f = (c.audience_filter ?? {}) as Record<string, unknown>;
  return {
    ...CAMPOS_INICIAIS,
    nome: c.name,
    canal: c.channel_session_id ?? "",
    extras: c.channel_session_ids ?? [],
    baseLegal: c.base_legal === "legitimate_interest" ? "legitimate_interest" : "consent",
    liaRef: c.lia_ref ?? "",
    filtroSalvo: f,
    comAlgumaTag: juntar(f.com_alguma_tag),
    semTags: juntar(f.sem_tags),
    semInteracao: f.sem_interacao_ha_dias == null ? "" : String(f.sem_interacao_ha_dias),
    funilDoPublico: primeiro(f.funis),
    etapaDoPublico: primeiro(f.etapas),
    limite: f.limite == null ? "100" : String(f.limite),
    texto: c.message_body ?? "",
    dividir: c.split_messages === true,
    modelo:
      c.provider_template_name && c.provider_template_language
        ? {
            name: c.provider_template_name,
            language: c.provider_template_language,
            variables: c.provider_template_variables ?? {},
          }
        : null,
    imagem: c.media_storage_path
      ? {
          storage_path: c.media_storage_path,
          mime: c.media_mime ?? "image/jpeg",
          filename: c.media_filename ?? "imagem",
          size_bytes: c.media_size_bytes ?? 0,
        }
      : null,
    funil: c.pipeline_id ?? "",
    etapa: c.stage_id ?? "",
    agente: c.agent_id ?? "",
    intervalo: {
      valores: {
        intervalo_segundos: c.intervalo_segundos ?? null,
        intervalo_variacao_segundos: c.intervalo_variacao_segundos ?? 0,
      },
      valido: true,
    },
    velocidade: c.velocidade === "rapida" ? "rapida" : "gradual",
    janelaInicio: textoDoNumero(c.janela_inicio_hora),
    janelaFim: textoDoNumero(c.janela_fim_hora),
    tetoDiario: textoDoNumero(c.teto_diario),
    tetoHorario: textoDoNumero(c.teto_horario),
  };
}

/**
 * O filtro de público que vai à prévia e ao corpo: o salvo, com o que o
 * formulário edita por cima. Funil e etapa: a tela escolhe um; enquanto o
 * escolhido é o primeiro dos salvos, os outros salvos ficam.
 */
export function filtroDosCampos(c: CamposDaCampanha) {
  return {
    ...c.filtroSalvo,
    com_alguma_tag: listar(c.comAlgumaTag),
    sem_tags: listar(c.semTags),
    sem_interacao_ha_dias: c.semInteracao ? Number(c.semInteracao) : null,
    funis: escolhaComExtras(c.funilDoPublico, c.filtroSalvo.funis),
    etapas: escolhaComExtras(c.etapaDoPublico, c.filtroSalvo.etapas),
    limite: Number(c.limite) || 100,
  };
}

function escolhaComExtras(escolhido: string, salvos: unknown): string[] {
  if (!escolhido) return [];
  const lista = Array.isArray(salvos) ? salvos.filter((v): v is string => typeof v === "string") : [];
  return lista[0] === escolhido ? lista : [escolhido];
}

const temItens = (v: unknown) => Array.isArray(v) && v.length > 0;
const temValor = (v: unknown) => v !== null && v !== undefined && v !== "";

// ═══ Validação por grupo (o código diz o que falta; a tela escolhe o texto) ═══

export type ProblemaDaCampanha =
  | "nome"
  | "canal"
  | "lia"
  | "criterio"
  | "texto"
  /** D-251: com imagem, o texto é legenda e passou de 1024 caracteres. */
  | "legenda"
  | "modelo"
  | "intervalo"
  | "janela";

export function problemasDePorOndeEnviar(c: CamposDaCampanha): ProblemaDaCampanha[] {
  const p: ProblemaDaCampanha[] = [];
  if (c.nome.trim() === "") p.push("nome");
  if (c.canal === "") p.push("canal");
  if (c.baseLegal === "legitimate_interest" && c.liaRef.trim() === "") p.push("lia");
  return p;
}

export function problemasDoPublico(c: CamposDaCampanha): ProblemaDaCampanha[] {
  // A mesma régua do `refine` de `filtroDeAudienciaSchema` (o servidor recusa sem critério).
  const f = filtroDosCampos(c) as Record<string, unknown>;
  const temCriterio =
    ["com_todas_tags", "com_alguma_tag", "sem_tags", "funis", "etapas", "responsaveis", "situacoes_do_negocio", "origens", "incluir_contatos"].some(
      (k) => temItens(f[k]),
    ) ||
    ["sem_interacao_ha_dias", "com_interacao_ha_dias", "cadastrado_de", "cadastrado_ate"].some((k) => temValor(f[k]));
  return temCriterio ? [] : ["criterio"];
}

export function problemasDaMensagem(c: CamposDaCampanha, ctx: ContextoDaCampanha): ProblemaDaCampanha[] {
  if (ctx.ehOficial) return ctx.modeloPronto ? [] : ["modelo"];
  if (c.texto.trim() === "") return ["texto"];
  return legendaComTeto(c) && legendaPassaDoTeto(legendaDosCampos(c)) ? ["legenda"] : [];
}

/** O que vira legenda da imagem: o 1º balão quando a campanha divide, o texto inteiro quando não. */
export function legendaDosCampos(c: Pick<CamposDaCampanha, "texto" | "dividir">): string {
  return textoQueViraLegenda(c.texto, c.dividir === true);
}

/** Fora do oficial, com imagem (salva ou escolhida), o texto vai como legenda e tem teto. */
export function legendaComTeto(c: Pick<CamposDaCampanha, "imagem" | "arquivoDaImagem">): boolean {
  return c.imagem !== null || c.arquivoDaImagem !== null;
}

export function problemasDoRitmo(c: CamposDaCampanha, ctx: ContextoDaCampanha): ProblemaDaCampanha[] {
  const p: ProblemaDaCampanha[] = [];
  // No oficial não há intervalo; no não oficial o intervalo inválido trava.
  if (!ctx.ehOficial && !c.intervalo.valido) p.push("intervalo");
  if (janelaInvalida(c)) p.push("janela");
  return p;
}

/** Só uma das horas, ou o fim não depois do início (o servidor recusa igual). */
export function janelaInvalida(c: CamposDaCampanha): boolean {
  return erroDaJanela(c.janelaInicio, c.janelaFim) !== null;
}

/**
 * A chave da contagem do público (o corpo da prévia): o filtro e, no oficial, o
 * modelo. O texto só entra com imagem (a legenda tem teto) ou com variável
 * `{{...}}` (a prévia exclui quem não tem o dado). Contagem de outra chave é
 * contagem velha: o formulário e o assistente a descartam por aqui.
 */
export function chaveDaContagem(
  c: CamposDaCampanha,
  ctx: { ehOficial: boolean; podeTerImagem: boolean },
  campanhaId: string | null,
): string {
  const { ehOficial, podeTerImagem } = ctx;
  const temImagem = c.imagem !== null || c.arquivoDaImagem !== null;
  const comImagem = !ehOficial && podeTerImagem && temImagem;
  const comVariavel = !ehOficial && /\{\{[^}]*\}\}/.test(c.texto);
  return JSON.stringify({
    audience_filter: filtroDosCampos(c),
    message_body: comImagem || comVariavel ? c.texto : "",
    ...(campanhaId ? { campaign_id: campanhaId } : {}),
    // D-251: com imagem, a contagem aplica o teto da legenda, como a preparação.
    ...(comImagem ? { com_imagem: true, dividir: c.dividir === true } : {}),
    ...(ehOficial && c.modelo
      ? {
          modelo: {
            channel_session_id: c.canal,
            name: c.modelo.name,
            language: c.modelo.language,
            variables: variaveisParaEnviar(c.modelo.variables),
          },
          ...(temImagem ? { imagem_a_seguir: true } : {}),
        }
      : {}),
  });
}

export function problemasDaCampanha(c: CamposDaCampanha, ctx: ContextoDaCampanha): ProblemaDaCampanha[] {
  return [
    ...problemasDePorOndeEnviar(c),
    ...problemasDoPublico(c),
    ...problemasDaMensagem(c, ctx),
    ...problemasDoRitmo(c, ctx),
  ];
}

/**
 * O mapa de variáveis como vai ao servidor: sem o texto fixo VAZIO, que o
 * schema recusa e que a tela nunca deixaria valer (o cabeçalho de imagem
 * preenchido pela imagem da campanha fica assim quando a pessoa tinha
 * escolhido "Texto fixo" antes de subir a imagem).
 */
export function variaveisParaEnviar(v: Record<string, FonteDaCampanha>): Record<string, FonteDaCampanha> {
  return Object.fromEntries(Object.entries(v).filter(([, f]) => !(f.kind === "fixed" && f.value.trim() === "")));
}

/**
 * O corpo da campanha — o MESMO para o POST da criação e o PATCH da edição.
 * A imagem fica de fora: na criação ela sobe depois, na edição vai por
 * `dadosDaImagem` (só quando mudou).
 */
export function corpoDaCampanha(c: CamposDaCampanha, ctx: Pick<ContextoDaCampanha, "ehOficial">) {
  const { ehOficial } = ctx;
  return {
    name: c.nome.trim(),
    channel_session_id: c.canal,
    ...(ehOficial && c.modelo
      ? {
          message_mode: "template" as const,
          provider_template_name: c.modelo.name,
          provider_template_language: c.modelo.language,
          provider_template_variables: variaveisParaEnviar(c.modelo.variables),
          // Com imagem, o cabeçalho de imagem do modelo sai dela (a imagem sobe
          // depois do POST): o servidor confere de novo ao preparar.
          ...(c.imagem !== null || c.arquivoDaImagem !== null ? { imagem_a_seguir: true } : {}),
        }
      : { message_body: c.texto.trim() }),
    base_legal: c.baseLegal,
    lia_ref: c.liaRef.trim() || null,
    audience_filter: filtroDosCampos(c),
    // Intervalo só no número não oficial. No oficial vai só a variação zerada (no
    // modelo o servidor a recusa); `intervalo_segundos` fica de fora: a tela não o
    // mostra no oficial, e mandar `null` apagaria em silêncio um intervalo fixo
    // salvo. Na criação, ausente = nulo (a rota grava `?? null`).
    ...(ehOficial
      ? c.limparIntervalo
        ? { intervalo_segundos: null, intervalo_variacao_segundos: 0 }
        : { intervalo_variacao_segundos: 0 }
      : {
          intervalo_segundos: c.intervalo.valores.intervalo_segundos,
          intervalo_variacao_segundos: c.intervalo.valores.intervalo_variacao_segundos,
        }),
    // Rápida só no número oficial: por QR volta a gradual.
    velocidade: ehOficial && c.velocidade === "rapida" ? ("rapida" as const) : ("gradual" as const),
    janela_inicio_hora: c.janelaInicio ? Number(c.janelaInicio) : null,
    janela_fim_hora: c.janelaFim ? Number(c.janelaFim) : null,
    teto_diario: c.tetoDiario ? Number(c.tetoDiario) : null,
    teto_horario: c.tetoHorario ? Number(c.tetoHorario) : null,
    channel_session_ids: ehOficial ? [] : c.extras,
    pipeline_id: c.funil || null,
    stage_id: c.etapa || null,
    agent_id: c.agente || null,
  };
}

/** Os quatro campos da imagem juntos (ou os quatro nulos, para tirar), só se mudaram. */
export function dadosDaImagem(imagem: ImagemDaCampanhaValor | null, salva: string | null) {
  if ((imagem?.storage_path ?? null) === salva) return {};
  return imagem
    ? {
        media_storage_path: imagem.storage_path,
        media_mime: imagem.mime,
        media_filename: imagem.filename,
        media_size_bytes: imagem.size_bytes,
      }
    : { media_storage_path: null, media_mime: null, media_filename: null, media_size_bytes: null };
}

/** O que a troca de tipo vai limpar — se houver algo, a tela pede confirmação. */
export function perdasDaTroca(c: CamposDaCampanha, novo: TipoDeCampanha) {
  const { intervalo_segundos, intervalo_variacao_segundos } = c.intervalo.valores;
  return {
    imagem: c.imagem !== null || c.arquivoDaImagem !== null,
    intervalo:
      novo === "oficial" && intervalo_segundos !== null && intervalo_variacao_segundos > 0
        ? { de: minutos(intervalo_segundos), ate: minutos(intervalo_segundos + intervalo_variacao_segundos) }
        : null,
  };
}

/**
 * Trocar de tipo: número, modelo, extras, imagem e intervalo do outro tipo não
 * valem aqui. Um número só do tipo novo já fica escolhido.
 */
export function trocarTipoNosCampos(
  c: CamposDaCampanha,
  novo: TipoDeCampanha,
  numerosDoNovo: string[],
): CamposDaCampanha {
  return {
    ...c,
    tipoEscolhido: novo,
    canal: numerosDoNovo.length === 1 ? numerosDoNovo[0]! : "",
    modelo: null,
    extras: [],
    imagem: null,
    arquivoDaImagem: null,
    intervalo: INTERVALO_VAZIO,
    // Sai do não oficial com intervalo: no oficial ele precisa ir nulo ao salvar.
    limparIntervalo:
      c.limparIntervalo || (novo === "oficial" && c.intervalo.valores.intervalo_segundos !== null),
  };
}

/** Os campos mudaram desde a carga? (o arquivo compara por nome, tamanho e data) */
export function camposMudaram(a: CamposDaCampanha, b: CamposDaCampanha): boolean {
  return serializar(a) !== serializar(b);
}

function serializar(c: CamposDaCampanha): string {
  const { arquivoDaImagem, ...resto } = c;
  return JSON.stringify({
    ...resto,
    arquivoDaImagem: arquivoDaImagem
      ? `${arquivoDaImagem.name}:${arquivoDaImagem.size}:${arquivoDaImagem.lastModified}`
      : null,
  });
}

function listar(bruto: string): string[] {
  return bruto
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function juntar(valor: unknown): string {
  return Array.isArray(valor) ? valor.filter((v) => typeof v === "string").join(", ") : "";
}

function primeiro(valor: unknown): string {
  return Array.isArray(valor) && typeof valor[0] === "string" ? valor[0] : "";
}

function textoDoNumero(valor: number | null | undefined): string {
  return valor === null || valor === undefined ? "" : String(valor);
}

/** Segundos em minutos, para a frase do diálogo ("2" ou "2,5"). */
function minutos(segundos: number): string {
  return String(Math.round((segundos / 60) * 100) / 100).replace(".", ",");
}
