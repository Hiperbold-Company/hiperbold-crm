import { criarBancoEmMemoria, type Linha } from "@/tests/helpers/banco-em-memoria";

/**
 * O banco de uma loja com o catálogo do WhatsApp, para os testes da rota e do cron: duas empresas,
 * cada uma com a sua conexão, em memória e com os filtros APLICADOS. Consulta que esquece o
 * `organization_id` ou a `origem` enxerga a linha errada, e o teste reprova.
 */
export const ORG = "22222222-2222-4222-8222-222222222222";
export const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
export const CONEXAO = "44444444-4444-4444-8444-444444444441";
export const SEGUNDA_CONEXAO = "44444444-4444-4444-8444-444444444442";
export const CONEXAO_DA_OUTRA = "44444444-4444-4444-8444-444444444443";
export const CONEXAO_DE_OUTRO_CANAL = "44444444-4444-4444-8444-444444444444";
export const TOKEN = "token-que-nunca-aparece";

const conexao = (id: string, organization_id: string, extra: Linha = {}): Linha => ({
  id,
  organization_id,
  provider: "uazapi",
  status: "WORKING",
  phone_number: "+5535900000000",
  uazapi_instance_id: `instancia-${id}`,
  uazapi_base_url: "https://servidor.example",
  uazapi_token_encrypted: "\\x00",
  archived_at: null,
  ...extra,
});

export function produtoGravado(id: string, extra: Linha = {}): Linha {
  return {
    id: `linha-${id}`,
    organization_id: ORG,
    codigo: id,
    id_externo: id,
    nome: `Produto ${id}`,
    descricao: null,
    preco_cents: 1000,
    fotos: null,
    fotos_origem: null,
    quantidade: 0,
    controla_estoque: false,
    ativo: true,
    origem: "whatsapp",
    ...extra,
  };
}

export function fonteGravada(extra: Linha = {}): Linha {
  const organization_id = (extra.organization_id as string | undefined) ?? ORG;
  return {
    id: `fonte-${organization_id}`,
    organization_id,
    channel_session_id: CONEXAO,
    numero_lido: "5535900000000",
    ativo: true,
    ultima_leitura_em: null,
    ultimo_resumo: null,
    falhas_seguidas: 0,
    ultimo_erro: null,
    // A junção com `organizations`, do jeito que o cron a lê e a filtra.
    organizations: { status: "active" },
    "organizations.status": "active",
    ...extra,
  };
}

export function produtoDoWhatsApp(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Produto ${id}`,
    price: "10000",
    currency: "BRL",
    status_info: { status: "APPROVED" },
    media: { images: [] },
    ...extra,
  };
}

export function lojaEmMemoria(tabelas: { produtos?: Linha[]; fontes?: Linha[]; avisos?: Linha[] } = {}) {
  const banco = criarBancoEmMemoria(
    {
      organizations: [
        { id: ORG, status: "active", currency: "BRL" },
        { id: OUTRA_ORG, status: "active", currency: "BRL" },
      ],
      channel_sessions: [
        conexao(CONEXAO, ORG),
        conexao(SEGUNDA_CONEXAO, ORG),
        conexao(CONEXAO_DA_OUTRA, OUTRA_ORG),
        conexao(CONEXAO_DE_OUTRO_CANAL, ORG, { provider: "waha" }),
      ],
      catalog_products: tabelas.produtos ?? [],
      catalog_whatsapp_sources: tabelas.fontes ?? [],
      agent_inbox_items: tabelas.avisos ?? [],
    },
    { rpc: { fn_decrypt_oauth: () => ({ data: TOKEN }) } },
  );
  const from = banco.from.bind(banco);
  banco.from = (nome) => {
    const consulta = from(nome);
    if (nome === "catalog_whatsapp_sources") {
      // `onConflict: organization_id`, que o banco em memória não imita.
      consulta.upsert = (linha) => {
        const nova = linha as Linha;
        const existe = banco.tabelas[nome]!.some((l) => l.organization_id === nova.organization_id);
        return existe
          ? consulta.update(nova).eq("organization_id", nova.organization_id)
          : consulta.insert(fonteGravada(nova));
      };
    }
    if (nome === "catalog_products") {
      // `onConflict: organization_id,codigo`, com as colunas que a linha trouxe.
      consulta.upsert = ((linhas: Linha[]) => {
        for (const nova of linhas) {
          const atual = banco.tabelas[nome]!.find(
            (l) => l.organization_id === nova.organization_id && l.codigo === nova.codigo,
          );
          if (atual) Object.assign(atual, nova);
          else banco.tabelas[nome]!.push({ id: `linha-${String(nova.codigo)}`, ...nova });
        }
        return Promise.resolve({ data: null, error: null });
      }) as never;
    }
    return consulta;
  };
  return banco;
}

/** O pool da trava: `ocupadas` são as chaves que outra rodada já segura. */
export function poolDaTrava(ocupadas: Set<string>) {
  return {
    connect: async () => ({
      query: async (sql: string, [chave]: [string]) => {
        if (sql.includes("unlock")) ocupadas.delete(chave);
        else if (ocupadas.has(chave)) return { rows: [{ locked: false }] };
        else ocupadas.add(chave);
        return { rows: [{ locked: true }] };
      },
      release: () => undefined,
    }),
  };
}
