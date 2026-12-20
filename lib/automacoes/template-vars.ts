/**
 * O contexto de `renderTemplate` numa automação: `{{contact.*}}`, `{{lead.*}}`,
 * `{{campo.<chave>}}`, `{{gatilho.*}}`, `{{resposta.<chave do nó>}}`,
 * `{{param.<chave>}}` (os dados que outra automação passou ao iniciar esta,
 * `vars.param`), `{{saida.<nome>}}` (o que um bloco "Requisição HTTP" guardou) e `{{sistema.agora|data|hora}}`.
 *
 * `contact` e `lead` são as linhas AO VIVO (fatos do passo); `gatilho` é a
 * projeção do evento guardada em `vars.gatilho` quando a execução nasceu.
 * O CPF nunca sai (regra do próprio `renderTemplate`).
 */
import { CAMPOS_RESTRITOS_NO_CONTEXTO } from "@/lib/automation/campos-do-render";
import { renderTemplate } from "@/lib/automation/template";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";

import type { FatosDaAutomacao } from "./fatos";

const TZ_PADRAO = "America/Sao_Paulo";

function parte(agora: Date, opcoes: Intl.DateTimeFormatOptions, tz: string, idioma: Idioma): string {
  return new Intl.DateTimeFormat(tagDeIdioma(idioma), { timeZone: tz, ...opcoes }).format(agora);
}

/**
 * `{{contact.name}}` é o nome que o CRM mostra: sem nome no cadastro, vale o do
 * perfil do WhatsApp (`nomeDoContato`). Só o TEXTO: as condições sobre o nome
 * continuam lendo a coluna (lead novo segue "sem nome" até alguém preencher).
 */
function contatoDoTemplate(fatos: FatosDaAutomacao | null) {
  const contato = fatos?.contato ?? null;
  if (!contato || contato.name?.trim()) return contato;
  return { ...contato, name: nomeDoContato(contato) };
}

export function contextoDoTemplate(
  fatos: FatosDaAutomacao | null,
  agora: Date,
  tz: string = TZ_PADRAO,
  /** Idioma da data em `{{sistema.data}}`: o da organização; sem ele, o padrão do produto. */
  idioma: Idioma = IDIOMA_PADRAO,
): Record<string, unknown> {
  const vars = fatos?.vars ?? {};
  return {
    // 1015: as chaves que o render deixa vazias (campo não público nunca vira texto).
    ...(fatos?.camposRestritos !== undefined ? { [CAMPOS_RESTRITOS_NO_CONTEXTO]: fatos.camposRestritos } : {}),
    contact: contatoDoTemplate(fatos),
    lead: fatos?.negocio ?? null,
    gatilho: (vars.gatilho as Record<string, unknown> | undefined) ?? {},
    // Respostas dos blocos de conversa: `{{resposta.<chave do nó>}}` (`lib/automacoes/conversa.ts`).
    resposta: (vars.resposta as Record<string, unknown> | undefined) ?? {},
    // Dados da automação que iniciou esta (ação "Iniciar outra automação").
    param: (vars.param as Record<string, unknown> | undefined) ?? {},
    // O que o bloco "Requisição HTTP" guardou da resposta: `{{saida.<nome>}}` (`efeitos/http.ts`).
    saida: (vars.saida as Record<string, unknown> | undefined) ?? {},
    sistema: {
      agora: agora.toISOString(),
      data: parte(agora, { day: "2-digit", month: "2-digit", year: "numeric" }, tz, idioma),
      hora: parte(agora, { hour: "2-digit", minute: "2-digit", hour12: false }, tz, idioma),
    },
  };
}

export function renderizar(
  texto: string,
  fatos: FatosDaAutomacao | null,
  agora: Date,
  /** Recebe cada VALOR já resolvido, nunca o texto que o autor escreveu. */
  formatarValor?: (valor: string) => string,
): string {
  return renderTemplate(texto, contextoDoTemplate(fatos, agora), formatarValor);
}
