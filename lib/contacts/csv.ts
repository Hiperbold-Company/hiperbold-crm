import { MENSAGEM_SSN, pareceSsn, perfilDoPais, type DocumentoDoTitular } from "@/lib/legal/perfil-do-pais";
import {
  TIPOS_DE_DOCUMENTO,
  type TipoDeDocumento,
  type TipoDeDocumentoDoContato,
} from "@/lib/legal/tipos-de-documento";
import { normalizePhoneBR } from "@/lib/webhooks/inbound";
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import { decodificarBytesDeTexto, parseCsvComLinhas } from "@/lib/csv/texto";

export {
  CSV_MAX_BYTES,
  CSV_MAX_DATA_ROWS,
  decodificarBytesDeTexto,
  parseCsvComLinhas,
  type BytesDecodificados,
} from "@/lib/csv/texto";

/**
 * Parser de CSV para importação de contatos — RFC 4180, zero dependências.
 *
 * Por que não `papaparse`/`xlsx`: o repo não tinha NENhuma lib de planilha e a
 * importação é de CSV mesmo (XLSX exigiria SheetJS inteiro por um recurso que
 * todo Excel exporta como CSV). Parser próprio, pequeno e testado, evita
 * dependência transitiva nova numa instalação self-host.
 *
 * Escopo deliberado: só CSV. XLSX é recusado na borda (rota) com mensagem que
 * ensina a exportar como CSV — recusa abata melhor que meia-parse.
 */

/**
 * O mesmo, com a frase da tela de importação de planilha.
 *
 * A decisão não mora aqui: este é o CSV sobre a regra acima — a leitura que as
 * rotas de contatos, leads e produtos chamam. Ele continua sendo o nome público
 * que o #483 deixou; a regra é que passou a ter nome de gente.
 */
export function decodificarCsv(
  bytes: ArrayBuffer | Uint8Array,
): { texto: string } | { erro: string } {
  const decodificado = decodificarBytesDeTexto(bytes);
  if ("binario" in decodificado) {
    return {
      erro: "Este arquivo não parece ser um CSV de texto. No Excel use “Salvar como” → “CSV UTF-8 (delimitado por vírgulas)”.",
    };
  }
  return decodificado;
}

/**
 * Parseia CSV RFC 4180: campos entre aspas com vírgula/quebra dentro, aspas
 * escapadas como "", separadores CRLF, CR ou LF. BOM UTF-8 é removido.
 * Delimitador detectado na primeira linha (fora de aspas) entre vírgula,
 * ponto-e-vírgula e tabulação — Excel pt-BR exporta com ";".
 */
export function parseCsv(raw: string): string[][] {
  return parseCsvComLinhas(raw).map((linha) => linha.cells);
}

// ---------------------------------------------------------------------------
// Cabeçalho → campo canônico
// ---------------------------------------------------------------------------

/**
 * Aceita apelidos pt-BR/en/es porque a planilha é feita por humano: quem importa
 * tem "Telefone" (ou "Teléfono") no Excel, não "phone_number". Acento/caixa/
 * separador são normalizados ("Data de Nascimento" → data_de_nascimento,
 * "Fecha de nacimiento" → fecha_de_nacimiento). Os de espanhol cumprem o que a
 * tela de importação promete a quem a usa nesse idioma.
 */
const HEADER_ALIASES: Record<string, readonly string[]> = {
  name: ["name", "nome", "cliente", "nombre"],
  display_name: ["display_name", "apelido", "nome_de_exibicao", "apodo", "nombre_para_mostrar"],
  email: ["email", "e_mail", "correo", "correo_electronico"],
  phone_number: ["phone_number", "telefone", "whatsapp", "celular", "fone", "telefono", "movil"],
  cpf: ["cpf"],
  birthdate: [
    "birthdate",
    "nascimento",
    "data_de_nascimento",
    "aniversario",
    "nacimiento",
    "fecha_de_nacimiento",
    "cumpleanos",
  ],
  tags: ["tags", "etiquetas", "grupos"],
};

/**
 * A coluna do TIPO do documento — só reconhecida em país com seletor (EUA). No
 * Brasil e em Portugal ela não existe: uma coluna "tipo de documento" numa
 * planilha brasileira fica fora do mapa, como qualquer coluna desconhecida.
 */
const APELIDOS_DO_TIPO_DE_DOCUMENTO: readonly string[] = [
  "document_type",
  "tipo_de_documento",
  "tipo_do_documento",
  "tipo_documento",
  "id_type",
];

/**
 * O que a CÉLULA do tipo pode dizer, já normalizado por `normalizaValorDoTipo`:
 * o código (`us_passport`), o rótulo da tela em qualquer forma, e os nomes que
 * quem monta a planilha escreve em inglês, português ou espanhol. "Passport"
 * sozinho NÃO está: seria o americano ou o estrangeiro, e adivinhar grava o
 * número sob a régua errada.
 */
const APELIDOS_DOS_VALORES_DO_TIPO: Record<TipoDeDocumentoDoContato, readonly string[]> = {
  us_drivers_license: ["drivers_license", "driver_s_license", "driver_license", "carteira_de_motorista", "licencia_de_conducir", "cnh_americana"],
  us_state_id: ["state_id", "identidade_estadual", "identificacion_estatal"],
  us_passport: ["us_passport", "u_s_passport", "passaporte_americano", "pasaporte_estadounidense"],
  us_green_card: ["green_card", "permanent_resident_card", "tarjeta_de_residencia_permanente"],
  us_itin: ["itin"],
  foreign_passport: ["foreign_passport", "passaporte_estrangeiro", "pasaporte_extranjero"],
  br_cpf: ["cpf", "cpf_brasil"],
};

function normalizaValorDoTipo(v: string): string {
  return v
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** O tipo que a célula nomeia, entre os tipos do PAÍS; `null` quando não casa nenhum. */
export function tipoDaCelula(
  celula: string,
  tipos: readonly TipoDeDocumento[],
): TipoDeDocumento | null {
  const v = normalizaValorDoTipo(celula);
  if (v === "") return null;
  for (const tipo of tipos) {
    const apelidos = [
      tipo.codigo,
      normalizaValorDoTipo(tipo.rotulo),
      ...(APELIDOS_DOS_VALORES_DO_TIPO[tipo.codigo] ?? []),
    ];
    if (apelidos.includes(v)) return TIPOS_DE_DOCUMENTO[tipo.codigo];
  }
  return null;
}

function normalizaHeader(h: string): string {
  return h
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Mapeia a linha de cabeçalho para os índices dos campos canônicos.
 * Retorna null com o motivo quando o cabeçalho não traz NENHUM identificador
 * (telefone/e-mail) — sem isso nada importável existe, e falhar aberto é
 * melhor que criar 300 contatos vazios.
 *
 * `documento` é o documento do TITULAR no país da organização
 * (`lib/legal/perfil-do-pais.ts`): quem importa no Brasil tem "CPF" no Excel, e
 * no país do perfil tem o nome local ("Bilhete de Identidade", "Documento"). A
 * coluna do banco continua `cpf` em todos os casos — o vocabulário de TELA
 * muda, o schema não. Ausente, vale o perfil brasileiro (o de antes).
 */
export function mapHeader(
  header: string[],
  t?: (text: string) => string,
  documento?: DocumentoDoTitular,
  /** Os tipos de documento do país (EUA); ausente = sem coluna de tipo, como sempre. */
  tiposDeDocumento?: readonly TipoDeDocumento[],
): { indices: Record<string, number>; motivo: string | null } {
  const _t = t || ((x) => x);
  const doc = documento ?? perfilDoPais(null).documento;
  const aliases: Record<string, readonly string[]> = {
    ...HEADER_ALIASES,
    cpf: [...(HEADER_ALIASES.cpf ?? []), ...doc.apelidosDoCabecalho],
    ...(tiposDeDocumento && tiposDeDocumento.length > 0
      ? { document_type: APELIDOS_DO_TIPO_DE_DOCUMENTO }
      : {}),
  };
  const indices: Record<string, number> = {};
  header.forEach((rawCell, idx) => {
    const cell = normalizaHeader(rawCell);
    for (const [campo, lista] of Object.entries(aliases)) {
      if (lista.includes(cell) && indices[campo] === undefined) {
        indices[campo] = idx;
        break;
      }
    }
  });
  const temIdentificador = indices.phone_number !== undefined || indices.email !== undefined;
  return {
    indices,
    motivo: temIdentificador ? null : _t("cabeçalho sem coluna de telefone nem e-mail"),
  };
}

// ---------------------------------------------------------------------------
// Normalização de valor por campo
// ---------------------------------------------------------------------------

export interface LinhaNormalizada {
  name?: string;
  display_name?: string;
  email?: string;
  phone_number?: string;
  cpf?: string;
  /** Só em país com seletor (EUA): o código do tipo que a célula nomeou. */
  document_type?: TipoDeDocumentoDoContato;
  birthdate?: string;
  tags?: string[];
}

/**
 * Telephone → E.164 **assumindo Brasil quando não há DDI**.
 *
 * A regra NÃO mora aqui: é `normalizePhoneBR` (`lib/webhooks/inbound.ts`), a
 * mesma que a ingestão de webhook usa desde sempre. Reusar em vez de reescrever
 * é o ponto — a versão anterior deste arquivo tinha uma TERCEIRA regra, e ela
 * produzia número quebrado: `"(11) 99999-8888"` virava `+11999998888`, em que o
 * `11` (que é DDD) ocupava o lugar do DDI. Um `+11` é os Estados Unidos, e o
 * resto do número não existe lá — mensagem para pessoa errada, ou para ninguém.
 *
 * O que a regra da casa faz: 10 ou 11 dígitos sem `+` são DDD + número e ganham
 * `+55`; 12 ou 13 dígitos precisam começar com `55`; quem já vem com `+` é
 * respeitado como está (internacional continua possível, é só escrever o DDI).
 *
 * Decisão do dono do produto, 2026-08-24: o público é brasileiro, então assumir
 * `+55` é a leitura certa de uma planilha sem DDI — e é o que a ingestão já fazia.
 */
export function normalizaTelefone(raw: string, pais?: string | null): string | null {
  if ((pais ?? "").trim().toUpperCase() === "US") return normalizaTelefoneUS(raw);
  return normalizePhoneBR(raw);
}

/**
 * Telefone numa organização dos ESTADOS UNIDOS: sem DDI, o país é o +1.
 *
 * A mesma leitura da regra brasileira, com o código do país da organização: 10
 * dígitos são área + número e ganham `+1`; 11 dígitos começando com `1` já
 * trazem o DDI sem o `+`; quem escreve o `+` declara o país e é respeitado
 * (cliente brasileiro em Orlando: `+55 11 99999-8888`). Fora disso, `null` — a
 * linha vai para os erros em vez de virar o número de outra pessoa.
 */
function normalizaTelefoneUS(raw: string): string | null {
  const t = raw.trim();
  if (t === "") return null;
  if (t.startsWith("+")) {
    const digitos = t.slice(1).replace(/[\s().-]/g, "");
    return /^\d{8,15}$/.test(digitos) ? `+${digitos}` : null;
  }
  if (/[^\d\s().-]/.test(t)) return null;
  const digitos = t.replace(/\D/g, "");
  if (digitos.length === 10) return `+1${digitos}`;
  if (digitos.length === 11 && digitos.startsWith("1")) return `+${digitos}`;
  return null;
}

/**
 * Data → ISO `YYYY-MM-DD`. Aceita ISO nativo e BR `DD/MM/YYYY` (o do Excel).
 *
 * A data é VALIDADA de verdade, não só casada por formato: `31/02/1990` tem a
 * forma certa e o dia não existe. Sem a conferência ele virava `1990-02-31` e
 * chegava ao Postgres, que recusa a linha inteira com erro cru — a planilha
 * falhava com uma mensagem de banco em vez de "dia inválido nesta linha", que é
 * o que a tela promete ao dizer "desfecho por linha".
 */
function ehDataReal(ano: number, mes: number, dia: number): boolean {
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

export function normalizaData(raw: string): string | null {
  const t = raw.trim();
  if (t === "") return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (iso) return ehDataReal(+iso[1]!, +iso[2]!, +iso[3]!) ? t : null;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
  if (br) {
    return ehDataReal(+br[3]!, +br[2]!, +br[1]!) ? `${br[3]}-${br[2]}-${br[1]}` : null;
  }
  return null;
}

/**
 * Converte UMA linha de dados (já mapeada pelo mapHeader) nos campos de contato.
 * Campos ausentes ficam undefined; valores inválidos geram erro nominal — a linha
 * é pulada, as demais seguem. `linha` é 1-based já contando o cabeçalho, para
 * bater com o que o usuário vê no editor.
 */
export function mapLinha(
  cells: string[],
  indices: Record<string, number>,
  t?: (text: string) => string,
  documento?: DocumentoDoTitular,
  /** O exemplo de telefone do PAÍS da organização; sem ele, a mensagem de erro
   *  ensinava o DDI brasileiro a quem importa uma planilha de Lisboa. */
  telefoneExemplo?: string,
  /** Os tipos de documento do país (EUA); ausente = o documento único de `documento`. */
  tiposDeDocumento?: readonly TipoDeDocumento[],
  /** O país da organização: decide o DDI assumido no telefone sem `+` (EUA = +1; o resto, a regra de sempre). */
  pais?: string | null,
): { contato: LinhaNormalizada; motivo: string | null } {
  const _t = t || ((x) => x);
  const doc = documento ?? perfilDoPais(null).documento;
  const exemploDeTelefone = telefoneExemplo ?? perfilDoPais(null).telefoneExemplo;
  const get = (campo: string): string => {
    const idx = indices[campo];
    return idx === undefined ? "" : (cells[idx] ?? "").trim();
  };

  const contato: LinhaNormalizada = {};

  const name = get("name");
  if (name !== "") contato.name = name.slice(0, 200);
  const displayName = get("display_name");
  if (displayName !== "") contato.display_name = displayName.slice(0, 200);

  const email = get("email");
  if (email !== "") {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { contato: {}, motivo: _t("e-mail inválido: ") + `"${email}"` };
    }
    contato.email = email;
  }

  const phoneRaw = get("phone_number");
  if (phoneRaw !== "") {
    const phone = normalizaTelefone(phoneRaw, pais);
    if (phone === null) {
      return {
        contato: {},
        motivo:
          _t("telefone inválido: ") +
          `"${phoneRaw}"` +
          _t(" (use o número com o código do país, por exemplo ") +
          `${exemploDeTelefone})`,
      };
    }
    contato.phone_number = phone;
  }

  if (contato.phone_number === undefined && contato.email === undefined) {
    return { contato: {}, motivo: _t("linha sem telefone nem e-mail") };
  }

  // O documento é normalizado pelo PERFIL do país, e não por `replace(/\D/g,"")`:
  // no Brasil a regra é manter os 11 dígitos (o mod-11 confere depois), mas o
  // documento de outro país pode ter LETRA no meio — o `\D` apagava a letra e
  // gravava um valor que não é o documento de ninguém (medido na issue #1033:
  // `003862011LA042` virava `003862011042`). O perfil sabe o que preservar.
  if (tiposDeDocumento && tiposDeDocumento.length > 0) {
    // País com seletor (EUA): o número só se lê com o tipo ao lado, e é o TIPO
    // que normaliza (passaporte guarda letra; ITIN, só dígitos). Tipo sem
    // número é ignorado — o documento é opcional, e a célula solta não grava nada.
    const bruto = get("cpf");
    if (bruto !== "") {
      const celulaDoTipo = get("document_type");
      if (celulaDoTipo === "") {
        return { contato: {}, motivo: _t("documento sem o tipo — preencha a coluna do tipo de documento") };
      }
      const tipo = tipoDaCelula(celulaDoTipo, tiposDeDocumento);
      if (tipo === null) {
        return { contato: {}, motivo: _t("tipo de documento não aceito: ") + `"${celulaDoTipo}"` };
      }
      // SSN na forma `123-45-6789` é recusado no BRUTO: a normalização do tipo tiraria os hífens.
      if (pareceSsn(bruto, tipo.codigo)) {
        return { contato: {}, motivo: _t(MENSAGEM_SSN) };
      }
      contato.cpf = tipo.normaliza(bruto);
      contato.document_type = tipo.codigo;
    }
  } else {
    const cpf = doc.normaliza(get("cpf"));
    if (cpf !== "") contato.cpf = cpf;
  }

  const birthdateRaw = get("birthdate");
  if (birthdateRaw !== "") {
    const birthdate = normalizaData(birthdateRaw);
    if (birthdate === null) {
      return {
        contato: {},
        motivo: `data de nascimento inválida: "${birthdateRaw}" (use AAAA-MM-DD ou DD/MM/AAAA)`,
      };
    }
    contato.birthdate = birthdate;
  }

  const tagsRaw = get("tags");
  if (tagsRaw !== "") {
    // Caixa baixa e sem repetição pela MESMA regra da ficha e da API, para o
    // filtro casar; o teto de 20 marcadores segue aqui (issue #1224).
    const tags = normalizarTags(tagsRaw.split(/[;|]/)).slice(0, 20);
    if (tags.length > 0) contato.tags = tags;
  }

  return { contato, motivo: null };
}
