import { mesmoNumero } from "@/lib/catalogo/whatsapp-catalogo";
import { resumoDaFonte, type ResumoDaFonte } from "@/lib/catalogo/fonte-do-feed";

/**
 * O que a tela de Produtos recebe do catálogo do WhatsApp (módulo `catalogo_do_whatsapp`). Montado
 * no servidor: servidor e token da conexão nunca entram aqui.
 */
export interface ConexaoNaTela {
  id: string;
  /** O nome que a empresa deu ao número, ou o próprio número. */
  nome: string;
  conectada: boolean;
}

export interface FonteDoWhatsAppNaTela {
  conexaoId: string;
  ativo: boolean;
  /** A conexão está em outro número que não o sincronizado: sincronizar pede conferir antes. */
  numeroMudou: boolean;
  /** Já formatada no idioma de quem lê; `null` = nunca leu. */
  ultimaLeitura: string | null;
  ultimaLeituraRelativa: string | null;
  resumo: (ResumoDaFonte & { adiados: number }) | null;
  falhasSeguidas: number;
  ultimoErro: string | null;
}

export function conexaoNaTela(linha: {
  id: string;
  display_name: string | null;
  phone_number: string | null;
  status: string | null;
}): ConexaoNaTela {
  // Número sem apelido já chega com o telefone no nome: o `Set` evita mostrá-lo duas vezes.
  const nome = [...new Set([linha.display_name?.trim(), linha.phone_number?.trim()])].filter(Boolean).join(" · ");
  return { id: linha.id, nome: nome || "WhatsApp", conectada: linha.status === "WORKING" };
}

export function fonteDoWhatsAppNaTela(
  linha: {
    channel_session_id: string;
    numero_lido: string;
    ativo: boolean;
    ultima_leitura_em: string | null;
    ultimo_resumo: unknown;
    falhas_seguidas: number;
    ultimo_erro: string | null;
  },
  /** O número que esta conexão tem HOJE; `null` quando ela saiu das Conexões ou não tem número. */
  numeroAtual: string | null,
  formatar: { data: (iso: string) => string; relativo: (iso: string) => string },
): FonteDoWhatsAppNaTela {
  const resumo = resumoDaFonte(linha.ultimo_resumo);
  const adiados = (linha.ultimo_resumo as { adiados?: unknown } | null)?.adiados;
  return {
    conexaoId: linha.channel_session_id,
    ativo: linha.ativo,
    numeroMudou: numeroAtual !== null && !mesmoNumero(linha.numero_lido, numeroAtual),
    ultimaLeitura: linha.ultima_leitura_em ? formatar.data(linha.ultima_leitura_em) : null,
    ultimaLeituraRelativa: linha.ultima_leitura_em ? formatar.relativo(linha.ultima_leitura_em) : null,
    resumo: resumo ? { ...resumo, adiados: typeof adiados === "number" && adiados > 0 ? adiados : 0 } : null,
    falhasSeguidas: linha.falhas_seguidas,
    ultimoErro: linha.ultimo_erro,
  };
}
