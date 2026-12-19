/**
 * Cargo e empresa de quem está no card do funil.
 *
 * Não são colunas: `contacts` não tem `job_title` nem `company`. O dado mora em
 * `custom_fields` sob a chave `cargo` / `empresa` — a captação (formulário,
 * Lead Ads, importação) grava assim e `encaixarCamposNoFunil` leva o rótulo
 * digitado ("Empresa", "Cargo / Posição") para essas chaves. Vem do CONTATO
 * quando ele tem; se não tem, vale o que o formulário gravou no NEGÓCIO, que é
 * onde a CBEXS os recebe. Só texto: número ou objeto solto não vira "cargo".
 *
 * Quando o funil declara o campo como do CONTATO (`escopo: "contato"`, passado em
 * `chavesDoContato`), o recuo para o negócio NÃO acontece: o dado é da pessoa, a
 * captação o grava na ficha dela, e um valor antigo esquecido no card mostraria
 * na tela algo que a edição do contato não alcança.
 */
import { normalizarChaveDeCampo } from "@/lib/campos/recorte-por-papel";

export interface CargoEEmpresa {
  cargo: string | null;
  empresa: string | null;
}

const CHAVES_DE_CARGO = ["cargo", "job_title"];
const CHAVES_DE_EMPRESA = ["empresa", "company", "company_name"];

/** A mesma normalização do recorte por papel: o que este leitor acha, o recorte também alcança. */
const normalizar = normalizarChaveDeCampo;

function ler(campos: Record<string, unknown> | null | undefined, chaves: string[]): string | null {
  if (!campos) return null;
  for (const [chave, valor] of Object.entries(campos)) {
    if (!chaves.includes(normalizar(chave))) continue;
    if (typeof valor !== "string") continue;
    const texto = valor.trim();
    if (texto) return texto;
  }
  return null;
}

function ehDoContato(chaves: string[], chavesDoContato: ReadonlySet<string> | undefined): boolean {
  if (!chavesDoContato || chavesDoContato.size === 0) return false;
  for (const chave of chavesDoContato) if (chaves.includes(normalizar(chave))) return true;
  return false;
}

export function cargoEEmpresa(
  doContato: Record<string, unknown> | null | undefined,
  doNegocio?: Record<string, unknown> | null,
  chavesDoContato?: ReadonlySet<string>,
): CargoEEmpresa {
  const recuo = (chaves: string[]) => (ehDoContato(chaves, chavesDoContato) ? null : ler(doNegocio, chaves));
  return {
    cargo: ler(doContato, CHAVES_DE_CARGO) ?? recuo(CHAVES_DE_CARGO),
    empresa: ler(doContato, CHAVES_DE_EMPRESA) ?? recuo(CHAVES_DE_EMPRESA),
  };
}
