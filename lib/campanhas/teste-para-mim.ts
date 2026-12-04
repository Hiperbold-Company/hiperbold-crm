/**
 * "ENVIAR UM TESTE PARA MIM" — as portas e a máscara do destino.
 *
 * ## Por que não passa pelo `sendMessageHandler`
 *
 * O teste para um CONTATO usa a cadeia do atendimento (`beginServiceAtOrigin` +
 * `sendMessageHandler`), que abre conversa e grava a linha em `messages`. O
 * teste para MIM não pode: o destino é o WhatsApp de quem opera o CRM, e uma
 * conversa com o número da própria equipe é exatamente o que o corte da
 * ingestão existe para impedir (`lib/escalacao/numero-interno-de-aviso.ts`).
 * Por isso ele usa o TRANSPORTE DIRETO, como o "enviar aviso de teste"
 * (`lib/escalacao/aviso-de-teste.ts`): sem contato, sem conversa, sem linha.
 *
 * O que o transporte direto pula, a ação repõe à mão (`testarParaMimAcao`, em
 * `acoes.ts`): a prontidão do número (a mesma régua do envio — arquivado,
 * pausado, fora de `WORKING`), o ritmo do número (o teste gasta uma do teto do
 * dia, como o aviso de teste) e a divisão em balões.
 *
 * ## Portas
 *
 * As leituras e o transporte entram por `PortasDoTesteParaMim` para a regra ser
 * testável sem rede. A montagem de produção (`criarPortasDoTesteParaMim`) filtra
 * `organization_id` À MÃO em toda leitura — o client é o de service role.
 * Nenhum nome de provedor aqui: quem traduz o canal é `lib/channels/`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import type { CanalDoAviso, PacingDoAviso } from "@/lib/escalacao/aviso-ao-suporte";

import { recusouMarketing } from "./elegibilidade";
import { hashDoEndereco } from "./exclusoes";

export interface ImagemDoTeste {
  url: string;
  mime: string;
  filename: string | null;
}

export interface PortasDoTesteParaMim {
  /** `user_organizations.whatsapp_e164` de quem clicou, nesta organização (membro ativo). Lança se a leitura falhar. */
  whatsappDoUsuario(organizationId: string, userId: string): Promise<string | null>;
  /**
   * O número está vetado nesta organização? Lista de exclusão da operação
   * (`campaign_suppressions`) OU contato com o mesmo telefone bloqueado ou que
   * recusou marketing. Lança se a leitura falhar — quem chama recusa.
   */
  numeroVetado(organizationId: string, telefone: string): Promise<boolean>;
  /** A conexão da campanha, com estado, arquivamento e pausa. Lança se a leitura falhar. */
  carregaCanal(organizationId: string, channelSessionId: string): Promise<CanalDoAviso | null>;
  transporte: {
    configurado(organizationId: string, canal: CanalDoAviso): Promise<boolean>;
    /** `null` = não há endereço possível para este número nesta conexão. */
    resolveDestino(organizationId: string, canal: CanalDoAviso, telefone: string): Promise<string | null>;
    /** Lança em qualquer desfecho que não seja sucesso. */
    enviaTexto(
      organizationId: string,
      canal: CanalDoAviso,
      to: string,
      body: string,
      imagem: ImagemDoTeste | null,
    ): Promise<{ externalId: string | null }>;
    /** Lança em qualquer desfecho que não seja sucesso. */
    enviaModelo(
      organizationId: string,
      canal: CanalDoAviso,
      to: string,
      modelo: { name: string; language: string; values: Record<string, string> },
    ): Promise<{ externalId: string | null }>;
  };
  pacing: PacingDoAviso;
  /** A pausa entre balões (ms). */
  pausaEntreBaloes(): number;
}

/**
 * O número mascarado para a tela: `(11) 9••••-1234` no Brasil (celular), `(11)
 * ••••-1234` no fixo; fora do Brasil, só os quatro últimos: `••••1234`.
 *
 * A resposta da rota entra em log de proxy e fica numa aba aberta: o número
 * inteiro não volta, nem para quem é dono dele.
 */
export function mascararTelefoneDoTeste(e164: string): string {
  const d = e164.replace(/\D/g, "");
  if (d.startsWith("55") && (d.length === 13 || d.length === 12)) {
    const ddd = d.slice(2, 4);
    const fim = d.slice(-4);
    return d.length === 13 ? `(${ddd}) ${d[4]}••••-${fim}` : `(${ddd}) ••••-${fim}`;
  }
  return d.length <= 4 ? "••••" : `••••${d.slice(-4)}`;
}

/**
 * O nome que preenche `{{nome}}` no teste para mim: o nome do perfil
 * (`full_name` da conta); sem ele, a parte do e-mail antes do `@`; sem os dois,
 * `null` (vale o texto de reserva). `user_organizations` não guarda nome — o
 * vínculo só tem papel, WhatsApp e preferências.
 */
export function nomeDeQuemTesta(perfil: { full_name?: string | null; email?: string | null }): string | null {
  const nome = (perfil.full_name ?? "").trim();
  if (nome !== "") return nome;
  const local = (perfil.email ?? "").split("@")[0]?.trim() ?? "";
  return local !== "" ? local : null;
}

/**
 * A porta `numeroVetado` de produção: lista de exclusão da operação OU contato
 * desta organização com o mesmo telefone que está bloqueado ou recusou
 * marketing. Lança em erro de leitura — quem chama recusa o envio.
 */
export async function numeroVetadoNaOrganizacao(
  admin: SupabaseClient,
  organizationId: string,
  telefone: string,
): Promise<boolean> {
  // Nono dígito: o perfil pode ter o celular com 12 dígitos e o contato (ou a
  // exclusão) com 13, ou o contrário — é a mesma pessoa. Todas as grafias.
  const variantes = phoneLookupVariants(telefone);
  if (variantes.length === 0) return false;
  // ⚠️ `organization_id` À MÃO: service role bypassa a RLS.
  const exclusao = await admin
    .from("campaign_suppressions")
    .select("id")
    .eq("organization_id", organizationId)
    .in("recipient_address_hash", variantes.map(hashDoEndereco))
    .limit(1);
  if (exclusao.error) throw new Error(`teste para mim: lista de exclusão — ${exclusao.error.message}`);
  if ((exclusao.data ?? []).length > 0) return true;
  // `contacts.phone_number` é `+dígitos`, mas cadastro antigo pode ter só os
  // dígitos: as duas formas de cada variante. Lista, não `maybeSingle` — o
  // mesmo telefone pode estar em mais de um contato, e basta um vetado.
  const formas = variantes.flatMap((v) => [v, v.slice(1)]);
  const { data, error } = await admin
    .from("contacts")
    .select("is_blocked, consent")
    .eq("organization_id", organizationId)
    .in("phone_number", formas);
  if (error) throw new Error(`teste para mim: contatos do número — ${error.message}`);
  return ((data ?? []) as Array<{ is_blocked: boolean | null; consent: unknown }>).some(
    (l) => l.is_blocked === true || recusouMarketing(l.consent),
  );
}

/** A montagem de produção das portas. Imports tardios: o topo não arrasta os adapters. */
export async function criarPortasDoTesteParaMim(admin: SupabaseClient): Promise<PortasDoTesteParaMim> {
  const [
    canais,
    { createSupabaseAvisoDb },
    { carregaWhatsappsDosMembros },
    { criarPacingDoCanal },
    baloes,
    pacing,
  ] = await Promise.all([
    import("@/lib/channels"),
    import("@/lib/escalacao/aviso-ao-suporte"),
    import("@/lib/escalacao/membros-do-aviso"),
    import("@/lib/agent-engine/pacing/ledger-supabase"),
    import("./baloes"),
    import("@/lib/agent-engine/pacing/defaults"),
  ]);
  const { getAdapter, resolveSessionRef, CHANNEL_SESSION_REF_COLUMNS } = canais;
  const avisoDb = createSupabaseAvisoDb(admin);

  // Uma leitura por conexão, memoizada só enquanto este objeto vive (um por requisição).
  const refs = new Map<string, { provider: string; sessionRef: string } | null>();
  async function refDoCanal(organizationId: string, canalId: string) {
    const chave = `${organizationId}:${canalId}`;
    if (refs.has(chave)) return refs.get(chave) ?? null;
    // ⚠️ `organization_id` À MÃO: service role bypassa a RLS. A organização vem da sessão.
    const { data } = await admin
      .from("channel_sessions")
      .select(CHANNEL_SESSION_REF_COLUMNS)
      .eq("organization_id", organizationId)
      .eq("id", canalId)
      .maybeSingle();
    const linha = data as Parameters<typeof resolveSessionRef>[0] | null;
    const resolvido = linha ? { provider: linha.provider, sessionRef: resolveSessionRef(linha) } : null;
    refs.set(chave, resolvido);
    return resolvido;
  }

  return {
    async whatsappDoUsuario(organizationId, userId) {
      const mapa = await carregaWhatsappsDosMembros(admin, organizationId, [userId]);
      return mapa.get(userId) ?? null;
    },
    numeroVetado: (organizationId, telefone) => numeroVetadoNaOrganizacao(admin, organizationId, telefone),
    carregaCanal: (organizationId, channelSessionId) => avisoDb.carregaCanal(organizationId, channelSessionId),
    transporte: {
      async configurado(organizationId, canal) {
        const ref = await refDoCanal(organizationId, canal.id);
        if (!ref) return false;
        return getAdapter(ref.provider as never).isConfigured();
      },
      async resolveDestino(organizationId, canal, telefone) {
        const ref = await refDoCanal(organizationId, canal.id);
        if (!ref) return null;
        return getAdapter(ref.provider as never).resolveRecipient({
          isGroup: false,
          groupChatId: null,
          phoneNumber: telefone,
          waIdentity: null,
          waLid: null,
        });
      },
      async enviaTexto(organizationId, canal, to, body, imagem) {
        const ref = await refDoCanal(organizationId, canal.id);
        if (!ref) throw new Error("canal_sem_referencia_de_transporte");
        const adapter = getAdapter(ref.provider as never);
        if (imagem) {
          return adapter.send({
            organizationId,
            sessionRef: ref.sessionRef,
            to,
            kind: "image",
            body,
            media: { url: imagem.url, mime: imagem.mime, filename: imagem.filename, caption: body },
          });
        }
        return adapter.send({ organizationId, sessionRef: ref.sessionRef, to, kind: "text", body });
      },
      async enviaModelo(organizationId, canal, to, modelo) {
        const ref = await refDoCanal(organizationId, canal.id);
        if (!ref) throw new Error("canal_sem_referencia_de_transporte");
        const { enviarModeloDireto } = await import("@/lib/channels/modelo-direto");
        return enviarModeloDireto(admin, {
          organizationId,
          channelSessionId: canal.id,
          provider: ref.provider,
          sessionRef: ref.sessionRef,
          to,
          name: modelo.name,
          language: modelo.language,
          values: modelo.values,
        });
      },
    },
    pacing: await criarPacingDoCanal(admin),
    pausaEntreBaloes: () => baloes.pausaEntreBaloes(pacing.PACING_DEFAULTS),
  };
}
