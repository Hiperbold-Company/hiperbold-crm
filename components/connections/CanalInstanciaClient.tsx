"use client";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiClient } from "@/lib/api/client";
import type { BloqueioDoBotao } from "@/lib/billing/planos/estado-do-bloqueio";
import { usePacingKnobs } from "@/hooks/channels/usePacingKnobs";
import { useT } from "@/hooks/i18n/useT";
import { useMarcaDosDialogos } from "@/lib/redesign/dialogos";
import { ApiError } from "@/lib/api/types";
import { ACEITE_NAO_REGISTRADO, ACEITE_OBRIGATORIO } from "@/lib/instalacao/aceite-do-risco-no-qr";
import { AceiteDoRisco, useAceiteDoRisco } from "./AceiteDoRisco";
import { AvisoDeLimiteDeConexoes } from "./AvisoDeLimiteDeConexoes";
import { ShieldCheck } from "@/lib/ui/icons";
import { AntiBanSheet } from "./AntiBanSheet";
import { ChannelAiAccess } from "./ChannelAiAccess";
import { ChannelCriaNegocio } from "./ChannelCriaNegocio";
import { EtiquetaDaConexao } from "./EtiquetaDaConexao";
import { rotuloDoCanalDaConversa } from "@/lib/channels/estado";
import { RenomearConexao } from "./RenomearConexao";
import { PareamentoQrClient } from "./PareamentoQrClient";
import { ReconectarConexao } from "./ReconectarConexao";

/**
 * Conectar números por INSTÂNCIA de uma API não oficial.
 *
 * ─── Por que a tela não escreve o nome do provedor ──────────────────────────
 *
 * O rótulo vem do servidor (`label`): o `lint:channels` proíbe nomear provider
 * fora de `lib/channels/`, e no dia em que houver outro provedor por instância
 * esta tela não muda. O que o usuário lê continua sendo a marca que contratou.
 *
 * ─── A volta é ligada sozinha, mas pode falhar ──────────────────────────────
 *
 * O CRM registra o webhook na instância, e o operador não cola nada do outro
 * lado. Quando o registro não acontece (endereço público não configurado,
 * servidor recusou), a tela diz isso em destaque: uma conexão que envia e não
 * recebe é o defeito que aparece horas depois como "o cliente respondeu e não
 * chegou".
 */

interface Conexao {
  id: string;
  display_name: string | null;
  /** Chave da cor da etiqueta no Chat (migration 1012); `null` = sem cor. */
  label_color?: string | null;
  phone_number: string | null;
  status: string | null;
  servidor: string | null;
  webhook_registrado: boolean;
}

interface Estado {
  label: string;
  conexoes: Conexao[];
}

interface Conectou {
  conexao: { id: string; display_name: string; phone_number: string | null; status: string };
  webhook: { registrado: boolean; aviso: string | null };
}

function rotuloDoStatus(status: string | null, t: (s: string) => string): string {
  switch (status) {
    case "WORKING":
      return t("Conectado");
    case "SCAN_QR_CODE":
      return t("Precisa parear o aparelho");
    case "STOPPED":
      return t("Pausado");
    case "FAILED":
      return t("Falhou");
    default:
      return status ?? "—";
  }
}

/**
 * Com o pareamento por QR Code disponível, o formulário de servidor e token deixa
 * de ser o caminho principal e vira opção avançada (dobrada). Sem ele, a tela é
 * a de sempre: o formulário aparece direto.
 */
function Avancado({ ativo, children }: { ativo: boolean; children: React.ReactNode }) {
  const t = useT();
  if (!ativo) return <>{children}</>;
  return (
    <details className="rounded-lg border p-3" data-testid="canal-instancia-avancado">
      <summary className="cursor-pointer text-sm font-medium">
        {t("Avançado: conectar uma instância que já está pareada")}
      </summary>
      <div className="mt-3 flex flex-col gap-4">{children}</div>
    </details>
  );
}

export function CanalInstanciaClient({
  bloqueio,
  podeEditarProtecao,
  pareamentoQr = false,
  reconectarId = null,
  aoReconectar,
  aoConsumirReconectar,
  somenteConectar = false,
  aoMudar,
  servidorProprio = true,
  aoPreferirOficial,
}: {
  /** "Prefiro a API oficial", no aviso de risco antes do QR Code. */
  aoPreferirOficial?: () => void;
  /**
   * Fase F3, tarefa 9: quando o bloqueio do plano vale e "conexões" está no
   * teto, o servidor já manda o motivo pronto: o cliente nunca decide isso
   * sozinho. `undefined` (telas que ainda não passam a prop, como o wizard de
   * onboarding) equivale a "não desabilita", nunca a "desabilita por engano".
   */
  bloqueio?: BloqueioDoBotao;
  /**
   * Proteção de envio (anti-ban) no cartão de cada conexão. É a ficha que morava
   * na lista de números por QR e ficou sem tela quando a aba saiu (be97dd61f).
   *
   * `undefined` = a tela não oferece a ficha (o wizard de onboarding não passa a
   * prop). `false` = oferece só para ler. `true` = oferece e edita. Quem decide é
   * o servidor da página, pelo MESMO piso da rota (`PUT /api/v1/ai/pacing` exige
   * `manager`): a tela nunca calcula papel sozinha nem libera mais que a rota.
   */
  podeEditarProtecao?: boolean;
  /**
   * A instalação tem o servidor de WhatsApp configurado: a opção principal passa a
   * ser ler um QR Code (o CRM cria a conexão). Decidido no servidor da página;
   * `false`/ausente mantém a tela como sempre foi.
   */
  pareamentoQr?: boolean;
  /**
   * A conexão que a faixa de "desconectado" mandou reconectar (`?reconectar=<id>`): o cartão dela
   * rola à vista e já abre o QR. Id que não está na lista é ignorado.
   */
  reconectarId?: string | null;
  /**
   * Depois de uma reconexão: a faixa vermelha do topo vem do layout de /app, que é servidor, e só um
   * `router.refresh()` a recalcula. Quem monta a tela dentro do roteador passa isto.
   */
  aoReconectar?: () => void;
  /** O cartão de `reconectarId` já abriu o QR sozinho: quem monta tira o parâmetro da URL. */
  aoConsumirReconectar?: () => void;
  /**
   * Só os caminhos de CONECTAR um número novo, sem a lista das conexões que já existem: é o
   * "Criar" da tela em cartões, onde cada conexão já tem o seu cartão e o seu Gerenciar.
   */
  somenteConectar?: boolean;
  /** Uma conexão foi criada ou mudou: quem monta refaz a lista dele (a grade de cartões). */
  aoMudar?: () => void;
  /**
   * Oferece o formulário de servidor e token (instância já pareada noutro servidor). Na tela em
   * cartões só o administrador da plataforma o vê: para o cliente, o caminho é ler o QR Code.
   * Padrão `true`: o onboarding segue como sempre foi.
   */
  servidorProprio?: boolean;
} = {}) {
  const t = useT();
  const rd = useMarcaDosDialogos();
  const qc = useQueryClient();
  const cartaoAlvo = useRef<HTMLDivElement | null>(null);
  const [estado, setEstado] = useState<Estado | null>(null);
  const [servidor, setServidor] = useState("");
  const [token, setToken] = useState("");
  const [nome, setNome] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  // A instância ainda sem número vai mostrar o QR no cartão: a rota diz quando o aceite do risco é preciso.
  const { exigido, reler } = useAceiteDoRisco({ aoAbrir: false });
  const [pedeAceite, setPedeAceite] = useState(false);
  const [aceiteFalhou, setAceiteFalhou] = useState(false);
  const [confirmandoRemocao, setConfirmandoRemocao] = useState<string | null>(null);
  const [antiBanId, setAntiBanId] = useState<string | null>(null);
  const oferecerProtecao = podeEditarProtecao !== undefined;

  const carregar = async () => {
    try {
      const r = await apiClient.get<{ data: Estado }>("/api/v1/channels/instancia");
      setEstado(r.data);
      aoMudar?.();
    } catch {
      // Falha de leitura não trava a tela: o formulário continua servindo.
      setEstado(null);
    }
  };

  useEffect(() => {
    void carregar();
  }, []);

  // Veio da faixa do topo: rola até o cartão da conexão caída assim que a lista chega.
  const alvoNaLista = !!reconectarId && !!estado?.conexoes.some((c) => c.id === reconectarId);
  useEffect(() => {
    if (alvoNaLista) cartaoAlvo.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [alvoNaLista]);

  const reconectou = async () => {
    await carregar();
    void qc.invalidateQueries({ queryKey: ["pacing-knobs"] });
    aoReconectar?.();
  };

  const conectar = async (aceitou = false) => {
    setSalvando(true);
    setAviso(null);
    setAceiteFalhou(false);
    try {
      const r = await apiClient.post<{ data: Conectou }>("/api/v1/channels/instancia", {
        servidor,
        token,
        nome: nome || null,
        ...(aceitou ? { aceite_do_risco: true } : {}),
      });
      setPedeAceite(false);
      // O token sai da memória da tela assim que é gravado: ele não volta num GET.
      setToken("");
      setNome("");
      if (r.data.webhook.registrado) {
        toast.success(t("Número conectado. As mensagens já entram no CRM."));
      } else {
        setAviso(r.data.webhook.aviso ?? t("A volta das mensagens não foi ligada."));
        toast.warning(t("Conectado, mas as mensagens ainda não entram. Veja o aviso."));
      }
      await carregar();
      // A ficha de proteção é indexada pela lista de conexões: sem isto, a
      // conexão recém-criada abriria o painel como "não encontrada".
      void qc.invalidateQueries({ queryKey: ["pacing-knobs"] });
    } catch (e) {
      if (e instanceof ApiError && e.code === ACEITE_NAO_REGISTRADO) {
        setAceiteFalhou(true);
        return;
      }
      if (e instanceof ApiError && e.code === ACEITE_OBRIGATORIO) {
        await reler();
        setPedeAceite(true);
      }
      toast.error(e instanceof Error ? t(e.message) : t("Não foi possível conectar."));
    } finally {
      setSalvando(false);
    }
  };

  const remover = async (id: string) => {
    // Dois cliques: remover desliga a entrada de mensagens deste número.
    if (confirmandoRemocao !== id) {
      setConfirmandoRemocao(id);
      return;
    }
    setConfirmandoRemocao(null);
    try {
      const r = await apiClient.delete<{ data?: { instancia_restou?: boolean } }>(
        `/api/v1/channels/instancia?id=${encodeURIComponent(id)}`,
      );
      if (r?.data?.instancia_restou) {
        toast.warning(t("Conexão removida, mas o WhatsApp não foi apagado no servidor. Avise quem cuida do servidor."));
      } else {
        toast.success(t("Conexão removida."));
      }
      await carregar();
      void qc.invalidateQueries({ queryKey: ["pacing-knobs"] });
    } catch (e) {
      toast.error(e instanceof Error ? t(e.message) : t("Não foi possível remover."));
    }
  };

  const rotulo = estado?.label ?? t("API não oficial");
  const conexoes = estado?.conexoes ?? [];
  // Só busca a ficha quando a tela a oferece e há conexão: o onboarding e a tela
  // vazia não pagam uma consulta que ninguém vai abrir.
  const pacingItems = usePacingKnobs(oferecerProtecao && !somenteConectar && conexoes.length > 0).data?.items ?? [];

  return (
    <div className="flex flex-col gap-4" data-testid="canal-instancia-root">
      {pareamentoQr && (
        <PareamentoQrClient
          bloqueio={bloqueio}
          aoConectar={() => void carregar()}
          aoPreferirOficial={aoPreferirOficial}
        />
      )}
      {!pareamentoQr && !servidorProprio ? (
        <p className="text-sm text-muted-foreground" data-testid="qr-indisponivel">
          {t("A conexão por QR Code ainda não está disponível nesta instalação. Fale com quem administra a instalação.")}
        </p>
      ) : null}
      {servidorProprio ? (
      <Avancado ativo={pareamentoQr}>
        <Card className="flex flex-col gap-4 p-4" data-rd-dialogos={rd("secao")}>
          <div>
            <h3 className="text-sm font-semibold" data-rd-dialogos={rd("secao-titulo")}>
              {t("Conectar por")} {rotulo}
            </h3>
            <p className="text-xs text-muted-foreground" data-rd-dialogos={rd("secao-texto")}>
              {t(
                "Um número de WhatsApp pareado numa instância do seu servidor. As mensagens entram e saem pelo CRM, e a entrega é ligada automaticamente.",
              )}
            </p>
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5" data-rd-dialogos={rd("campo")}>
              <Label htmlFor="instancia-servidor">{t("Servidor")}</Label>
              <Input
                id="instancia-servidor"
                value={servidor}
                onChange={(e) => setServidor(e.target.value)}
                placeholder="https://seu-servidor.exemplo.com"
                autoComplete="off"
              />
            </div>

            <div className="flex flex-col gap-1.5" data-rd-dialogos={rd("campo")}>
              <Label htmlFor="instancia-token">{t("Token da instância")}</Label>
              <Input
                id="instancia-token"
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={t("cole o token")}
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                {t("Guardado cifrado. Depois de gravar ele não é mostrado de novo.")}
              </p>
            </div>

            <div className="flex flex-col gap-1.5" data-rd-dialogos={rd("campo")}>
              <Label htmlFor="instancia-nome">{t("Apelido (opcional)")}</Label>
              <Input
                id="instancia-nome"
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                placeholder={t("ex.: Comercial")}
                autoComplete="off"
              />
            </div>

            {pedeAceite && exigido ? (
              <AceiteDoRisco
                texto={exigido.texto}
                ocupado={salvando}
                desabilitado={!servidor || !token || Boolean(bloqueio?.desabilitado)}
                falhou={aceiteFalhou}
                aoContinuar={() => void conectar(true)}
                aoPreferirOficial={aoPreferirOficial}
              />
            ) : (
              <div data-rd-dialogos={rd("acoes")}>
                <Button
                  onClick={() => void conectar()}
                  disabled={salvando || !servidor || !token || bloqueio?.desabilitado}
                  title={bloqueio?.desabilitado ? bloqueio.motivo ?? undefined : undefined}
                >
                  {salvando ? t("Verificando…") : t("Conectar")}
                </Button>
                {bloqueio?.desabilitado ? (
                  <AvisoDeLimiteDeConexoes motivo={bloqueio.motivo} />
                ) : (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {t("O servidor e o token são testados antes de gravar.")}
                  </p>
                )}
              </div>
            )}
          </div>
        </Card>
      </Avancado>
      ) : null}

      {aviso && (
        <Card className="flex flex-col gap-2 border-warning/40 bg-warning-bg p-4" data-rd-dialogos={rd("aviso")}>
          <h3 className="text-sm font-semibold">{t("Falta ligar a volta")}</h3>
          <p className="text-xs text-muted-foreground">{aviso}</p>
        </Card>
      )}

      {!somenteConectar && conexoes.map((c) => (
        <Card
          key={c.id}
          ref={c.id === reconectarId ? cartaoAlvo : undefined}
          className="flex flex-col gap-3 p-4"
          data-testid={`canal-instancia-cartao-${c.id}`}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-medium">{c.display_name ?? t("Número conectado")}</p>
              <p className="text-xs text-muted-foreground">
                {c.phone_number ?? t("sem número informado")} · {c.servidor ?? "—"}
              </p>
              {/* A mesma etiqueta que a lista do Chat mostra para este número. */}
              {rotuloDoCanalDaConversa(c, t) && (
                <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  {t("No Chat:")}
                  <EtiquetaDaConexao texto={rotuloDoCanalDaConversa(c, t) ?? ""} cor={c.label_color} />
                </div>
              )}
            </div>
            <Badge variant={c.status === "WORKING" ? "secondary" : "outline"}>{rotuloDoStatus(c.status, t)}</Badge>
          </div>

          {!c.webhook_registrado && (
            <p className="text-xs text-warning-fg">
              {t("A entrada de mensagens não está ligada. Reconecte com o mesmo token depois de configurar o endereço público do CRM.")}
            </p>
          )}

          {c.status !== "WORKING" && (
            <ReconectarConexao
              conexaoId={c.id}
              abrirAoMontar={c.id === reconectarId}
              aoConectar={() => void reconectou()}
              aoAbrirSozinho={c.id === reconectarId ? aoConsumirReconectar : undefined}
            />
          )}

          <ChannelAiAccess channelId={c.id} />
          <ChannelCriaNegocio channelId={c.id} />

          <div className="flex flex-wrap gap-2">
            {oferecerProtecao && (
              <Button variant="outline" size="sm" onClick={() => setAntiBanId(c.id)}>
                <ShieldCheck size={14} aria-hidden />
                {t("Proteção de envio")}
              </Button>
            )}
            <RenomearConexao
              channelId={c.id}
              currentName={c.display_name}
              comCor
              currentColor={c.label_color ?? null}
              onSaved={async () => {
                await carregar();
                // A etiqueta da lista do Chat vem da mesma linha: a próxima leitura já traz nome e cor.
                void qc.invalidateQueries({ queryKey: ["conversations"] });
              }}
            />
            <Button variant="outline" size="sm" onClick={() => void remover(c.id)}>
              {confirmandoRemocao === c.id ? t("Clique de novo para remover") : t("Remover conexão")}
            </Button>
          </div>
        </Card>
      ))}

      {/* Só monta quando alguém pediu para abrir: assim o AntiBanSheet distingue
          "painel fechado" de "a conexão pedida sumiu da lista". */}
      {oferecerProtecao && antiBanId !== null && (
        <AntiBanSheet
          item={pacingItems.find((i) => i.channel_session.id === antiBanId) ?? null}
          canWrite={podeEditarProtecao}
          onClose={() => setAntiBanId(null)}
        />
      )}
    </div>
  );
}
