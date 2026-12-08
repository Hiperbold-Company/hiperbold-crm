/**
 * O CSV de contatos — PURO (sem banco): recebe as linhas já lidas e devolve o texto.
 *
 * Feito para abrir no Excel em português do Brasil sem ajuste:
 *  - UTF-8 COM BOM (sem ele o Excel lê como ANSI e estraga os acentos);
 *  - separador VÍRGULA, fim de linha CRLF, aspas duplas quando preciso (RFC 4180);
 *  - telefone formatado ("+55 35 99999-9999"): com espaço o Excel o trata como texto —
 *    sem isso um número de 13 dígitos vira "5,5E+12";
 *  - datas "dd/mm/aaaa hh:mm" no FUSO DA ORGANIZAÇÃO.
 *
 * CPF: sai na coluna "CPF" só quando a rota o decifrou (`ref.comCpf`, papel manager+, decisão do
 * dono do produto em 04/11/2026) — em claro, pelo mesmo caminho da ficha
 * (`cpfsDecifradosDosContatos`). Campo personalizado com chave de documento (cpf, cnpj, rg,
 * documento, passaporte — `lib/contacts/campos-sensiveis.ts`) continua descartado aqui: o CPF
 * oficial é o da coluna cifrada, não um texto solto num campo.
 *
 * Planilha interpreta como fórmula a célula que começa com `=`, `@`, tab ou CR (e `+`/`-`
 * seguidos de algo que não é número): o valor leva um `'` na frente. Telefone e número
 * (`+55 35 …`, `-12,5`) não levam — não são fórmula e a aspa estragaria o dado.
 */
import { tipoDeDocumento } from "@/lib/legal/tipos-de-documento";
import { chaveSensivelDeCampo } from "@/lib/contacts/campos-sensiveis";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { rotuloDaOrigem } from "@/lib/contacts/origens";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { COLUNAS_DA_EXPORTACAO, ehColunaDeCampo } from "@/lib/contacts/colunas-da-exportacao";
import { PREFIXO_DE_CAMPO } from "@/lib/contacts/colunas-da-lista";
import { ehChaveDeUtm, type ChaveDeUtm } from "@/lib/contacts/utm-dos-negocios";

export const BOM = "﻿";

export interface ContatoParaCsv {
  display_name?: string | null;
  name?: string | null;
  email: string | null;
  phone_number: string | null;
  tags: string[] | null;
  source: string | null;
  created_at: string | null;
  last_activity_at: string | null;
  custom_fields: Record<string, unknown> | null;
  /** CPF em claro (só dígitos), já decifrado pela rota. Só sai com `ReferenciasDoCsv.comCpf`. */
  cpf?: string | null;
  /** O tipo do documento (EUA, migration 1020), lido junto com o CPF e só para quem o vê. */
  document_type?: string | null;
  /** Negócios do contato: só funil e etapa interessam. */
  leads?: Array<{ pipeline_id: string; stage_id: string }> | null;
  /** Data de nascimento (`aaaa-mm-dd`). Só a exportação com colunas escolhidas a usa. */
  birthdate?: string | null;
  is_blocked?: boolean | null;
  is_personal?: boolean | null;
  /** UTMs calculados dos negócios (`utm-dos-negocios.ts`), já recortados pela rota. */
  utms?: Partial<Record<ChaveDeUtm, string>> | null;
}

export interface ReferenciasDoCsv {
  /** Fuso IANA da organização (datas). Ausente = UTC. */
  timezone?: string | null;
  funis: Map<string, string>;
  etapas: Map<string, string>;
  /** Rótulo amigável por chave de campo personalizado (cabeçalho da coluna). */
  rotulosDeCampo?: Map<string, string>;
  /** Inclui a coluna "CPF" (a rota decifrou e o ator pode ver CPF). */
  comCpf?: boolean;
  /**
   * País com seletor de tipo (EUA): a coluna vira "Documento" e ganha "Tipo de documento" ao lado,
   * com o rótulo do tipo. Brasil e Portugal seguem com "CPF", como antes.
   */
  comTipoDeDocumento?: boolean;
}

/** Máximo de colunas de campo personalizado: uma base bagunçada não pode gerar 500 colunas. */
const TETO_DE_COLUNAS_DE_CAMPO = 40;
const NUMERO_OU_TELEFONE = /^[+-]?[\d\s().,-]+$/;

export function celulaCsv(valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  let s = typeof valor === "string" ? valor : String(valor);
  if (/^[=@\t\r]/.test(s) || (/^[+-]/.test(s) && !NUMERO_OU_TELEFONE.test(s))) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function dataHora(iso: string | null, tz: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  // Montado à mão (dd/mm/aaaa hh:mm) sobre as PARTES numéricas: o arquivo é para o Excel
  // em português do Brasil, e a ordem dos campos não deve depender do idioma da interface.
  const opcoes: Intl.DateTimeFormatOptions = {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  };
  let partes: Intl.DateTimeFormatPart[];
  try {
    partes = new Intl.DateTimeFormat("en-US", { ...opcoes, timeZone: tz || "UTC" }).formatToParts(d);
  } catch {
    partes = new Intl.DateTimeFormat("en-US", { ...opcoes, timeZone: "UTC" }).formatToParts(d);
  }
  const v = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? "";
  return `${v("day")}/${v("month")}/${v("year")} ${v("hour")}:${v("minute")}`;
}

/** "+5535999999999" → "+55 35 99999-9999"; o que não for celular/fixo BR volta como está. */
export function telefoneParaPlanilha(raw: string | null | undefined): string {
  const canonico = phoneForDisplay(raw);
  const m = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(canonico);
  return m ? `+55 ${m[1]} ${m[2]}-${m[3]}` : canonico;
}

function textoDoValor(valor: unknown): string {
  if (valor === null || valor === undefined) return "";
  if (typeof valor === "string") return valor;
  if (typeof valor === "number" || typeof valor === "boolean") return String(valor);
  if (Array.isArray(valor)) return valor.map(textoDoValor).filter(Boolean).join("; ");
  return JSON.stringify(valor);
}

function funisEEtapasDe(c: ContatoParaCsv, ref: ReferenciasDoCsv): string[] {
  return [
    ...new Set(
      (c.leads ?? []).map((l) => {
        const funil = ref.funis.get(l.pipeline_id) ?? "";
        const etapa = ref.etapas.get(l.stage_id) ?? "";
        return [funil, etapa].filter(Boolean).join(" > ");
      }),
    ),
  ].filter(Boolean);
}

function nomesDistintos(ids: Array<string | undefined>, nomes: Map<string, string>): string {
  return [...new Set(ids.map((id) => (id ? (nomes.get(id) ?? "") : "")).filter(Boolean))].join("; ");
}

function dataDeNascimento(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

function statusDoContato(c: ContatoParaCsv): string {
  const selos = [c.is_blocked ? "Bloqueado" : "", c.is_personal ? "Pessoal" : ""].filter(Boolean);
  return selos.length > 0 ? selos.join("; ") : "Ativo";
}

/**
 * O CSV com as colunas ESCOLHIDAS, na ordem pedida ("Escolher colunas para exportar"). A rota já
 * validou a lista (`colunasDaExportacaoSchema`), já tirou o que o papel não pode levar (campo
 * restrito, UTM restrito, CPF abaixo de gerente) e já decifrou o CPF quando ele foi pedido.
 * Mesmo arquivo do `montarCsvDeContatos` (BOM, vírgula, CRLF, proteção contra fórmula), sem a
 * descoberta de campos por frequência nem o teto de 40: sai o que foi pedido.
 */
export function montarCsvComColunas(
  contatos: ContatoParaCsv[],
  colunas: readonly string[],
  ref: ReferenciasDoCsv,
): string {
  const cabecalhoDoSistema = new Map<string, string>(COLUNAS_DA_EXPORTACAO.map((c) => [c.id, c.cabecalho]));
  const cabecalho: string[] = [];
  for (const id of colunas) {
    if (id === "cpf") {
      if (!ref.comCpf) continue;
      cabecalho.push(...(ref.comTipoDeDocumento ? ["Documento", "Tipo de documento"] : ["CPF"]));
    } else if (ehColunaDeCampo(id)) {
      const chave = id.slice(PREFIXO_DE_CAMPO.length);
      cabecalho.push(ref.rotulosDeCampo?.get(chave) ?? chave);
    } else {
      cabecalho.push(cabecalhoDoSistema.get(id) ?? id);
    }
  }

  const celulasDe = (c: ContatoParaCsv, id: string): unknown[] => {
    if (ehColunaDeCampo(id)) {
      const chave = id.slice(PREFIXO_DE_CAMPO.length);
      // Defesa em profundidade: chave de documento nunca sai, mesmo que chegue até aqui.
      return [chaveSensivelDeCampo(chave) ? "" : textoDoValor((c.custom_fields ?? {})[chave])];
    }
    if (ehChaveDeUtm(id)) return [c.utms?.[id] ?? ""];
    switch (id) {
      case "nome":
        return [nomeDoContato(c) ?? ""];
      case "email":
        return [c.email ?? ""];
      case "telefone":
        return [telefoneParaPlanilha(c.phone_number)];
      case "cpf":
        if (!ref.comCpf) return [];
        return ref.comTipoDeDocumento
          ? [c.cpf ?? "", c.cpf ? (tipoDeDocumento(c.document_type)?.rotulo ?? "") : ""]
          : [c.cpf ?? ""];
      case "tags":
        return [(c.tags ?? []).join("; ")];
      case "origem":
        return [rotuloDaOrigem(c.source)];
      case "entrou_no_crm":
        return [dataHora(c.created_at, ref.timezone)];
      case "ultima_atividade":
        return [dataHora(c.last_activity_at, ref.timezone)];
      case "aniversario":
        return [dataDeNascimento(c.birthdate)];
      case "status":
        return [statusDoContato(c)];
      case "funis_e_etapas":
        return [funisEEtapasDe(c, ref).join("; ")];
      case "funis":
        return [nomesDistintos((c.leads ?? []).map((l) => l.pipeline_id), ref.funis)];
      case "etapas":
        return [nomesDistintos((c.leads ?? []).map((l) => l.stage_id), ref.etapas)];
      default:
        return [""];
    }
  };

  const linhas = contatos.map((c) =>
    colunas
      .flatMap((id) => celulasDe(c, id))
      .map(celulaCsv)
      .join(","),
  );
  return BOM + [cabecalho.map(celulaCsv).join(","), ...linhas].join("\r\n") + "\r\n";
}

export function montarCsvDeContatos(contatos: ContatoParaCsv[], ref: ReferenciasDoCsv): string {
  const frequencia = new Map<string, number>();
  for (const c of contatos) {
    for (const [chave, valor] of Object.entries(c.custom_fields ?? {})) {
      if (chaveSensivelDeCampo(chave) || textoDoValor(valor) === "") continue;
      frequencia.set(chave, (frequencia.get(chave) ?? 0) + 1);
    }
  }
  const chavesDeCampo = [...frequencia.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TETO_DE_COLUNAS_DE_CAMPO)
    .map(([chave]) => chave);

  const cabecalho = [
    "Nome",
    "E-mail",
    "Telefone",
    ...(ref.comCpf ? (ref.comTipoDeDocumento ? ["Documento", "Tipo de documento"] : ["CPF"]) : []),
    "Tags",
    "Origem",
    "Entrou no CRM",
    "Última atividade",
    "Funis e etapas",
    ...chavesDeCampo.map((chave) => ref.rotulosDeCampo?.get(chave) ?? chave),
  ];

  const linhas = contatos.map((c) => {
    const funisEEtapas = [
      ...new Set(
        (c.leads ?? []).map((l) => {
          const funil = ref.funis.get(l.pipeline_id) ?? "";
          const etapa = ref.etapas.get(l.stage_id) ?? "";
          return [funil, etapa].filter(Boolean).join(" > ");
        }),
      ),
    ].filter(Boolean);
    return [
      nomeDoContato(c) ?? "",
      c.email ?? "",
      telefoneParaPlanilha(c.phone_number),
      ...(ref.comCpf
        ? ref.comTipoDeDocumento
          ? [c.cpf ?? "", c.cpf ? (tipoDeDocumento(c.document_type)?.rotulo ?? "") : ""]
          : [c.cpf ?? ""]
        : []),
      (c.tags ?? []).join("; "),
      rotuloDaOrigem(c.source),
      dataHora(c.created_at, ref.timezone),
      dataHora(c.last_activity_at, ref.timezone),
      funisEEtapas.join("; "),
      ...chavesDeCampo.map((chave) => textoDoValor((c.custom_fields ?? {})[chave])),
    ]
      .map(celulaCsv)
      .join(",");
  });

  return BOM + [cabecalho.map(celulaCsv).join(","), ...linhas].join("\r\n") + "\r\n";
}
