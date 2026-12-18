"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

interface Opcao {
  id: string;
  nome: string;
}

export interface OpcoesDoCalendly {
  tipos: Opcao[];
  pessoas: Opcao[];
  etapas: Opcao[];
}

interface Escolhas {
  event_type_id: string;
  owner_user_id: string;
  etapa_ao_agendar_id: string | null;
  etapa_ao_cancelar_id: string | null;
}

interface Conectado extends Escolhas {
  email: string | null;
  importadas: number;
}

function Seletor({
  rotulo,
  ajuda,
  valor,
  opcoes,
  vazio,
  onChange,
  testId,
}: {
  rotulo: string;
  ajuda?: string;
  valor: string;
  opcoes: Opcao[];
  vazio: string;
  onChange: (v: string) => void;
  testId: string;
}) {
  return (
    <label className="block text-sm">
      <span className="font-medium">{rotulo}</span>
      {ajuda ? <span className="mt-0.5 block text-xs text-muted-foreground">{ajuda}</span> : null}
      <select
        data-testid={testId}
        className="mt-2 w-full rounded-md border bg-surface p-2"
        value={valor}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{vazio}</option>
        {opcoes.map((o) => (
          <option key={o.id} value={o.id}>
            {o.nome}
          </option>
        ))}
      </select>
    </label>
  );
}

function CamposDasEscolhas({
  escolhas,
  setEscolhas,
  opcoes,
}: {
  escolhas: Escolhas;
  setEscolhas: (e: Escolhas) => void;
  opcoes: OpcoesDoCalendly;
}) {
  const t = useT();
  return (
    <div className="space-y-4">
      <Seletor
        testId="calendly-tipo"
        rotulo={t("Tipo de reunião na Agenda")}
        ajuda={t("As reuniões do Calendly entram na Agenda com este tipo.")}
        valor={escolhas.event_type_id}
        opcoes={opcoes.tipos}
        vazio={t("Escolha um tipo")}
        onChange={(v) => setEscolhas({ ...escolhas, event_type_id: v })}
      />
      <Seletor
        testId="calendly-responsavel"
        rotulo={t("Responsável padrão")}
        ajuda={t("Quem atende quando a pessoa da reunião no Calendly não faz parte da equipe.")}
        valor={escolhas.owner_user_id}
        opcoes={opcoes.pessoas}
        vazio={t("Escolha uma pessoa")}
        onChange={(v) => setEscolhas({ ...escolhas, owner_user_id: v })}
      />
      <Seletor
        testId="calendly-etapa-agendar"
        rotulo={t("Etapa ao agendar (opcional)")}
        ajuda={t("O negócio aberto do cliente vai para esta etapa quando ele marca.")}
        valor={escolhas.etapa_ao_agendar_id ?? ""}
        opcoes={opcoes.etapas}
        vazio={t("Não mudar a etapa")}
        onChange={(v) => setEscolhas({ ...escolhas, etapa_ao_agendar_id: v || null })}
      />
      <Seletor
        testId="calendly-etapa-cancelar"
        rotulo={t("Etapa ao cancelar (opcional)")}
        ajuda={t("O negócio aberto do cliente vai para esta etapa quando ele cancela.")}
        valor={escolhas.etapa_ao_cancelar_id ?? ""}
        opcoes={opcoes.etapas}
        vazio={t("Não mudar a etapa")}
        onChange={(v) => setEscolhas({ ...escolhas, etapa_ao_cancelar_id: v || null })}
      />
    </div>
  );
}

export function PainelDoCalendly({
  ligado,
  conectado,
  opcoes,
}: {
  ligado: boolean;
  conectado: Conectado | null;
  opcoes: OpcoesDoCalendly;
}) {
  const t = useT();
  const router = useRouter();
  const [pendente, iniciar] = useTransition();
  const [token, setToken] = useState("");
  const [escolhas, setEscolhas] = useState<Escolhas>({
    event_type_id: conectado?.event_type_id ?? opcoes.tipos[0]?.id ?? "",
    owner_user_id: conectado?.owner_user_id ?? "",
    etapa_ao_agendar_id: conectado?.etapa_ao_agendar_id ?? null,
    etapa_ao_cancelar_id: conectado?.etapa_ao_cancelar_id ?? null,
  });
  const escolhasProntas = !!escolhas.event_type_id && !!escolhas.owner_user_id;

  function agir(acao: () => Promise<unknown>, sucesso: string) {
    iniciar(async () => {
      try {
        await acao();
        toast.success(sucesso);
        router.refresh();
      } catch (erro) {
        showApiError(erro);
      }
    });
  }

  const ligarDesligar = (enabled: boolean) =>
    agir(
      () => apiClient.patch("/api/v1/integrations/calendly/recurso", { enabled }),
      enabled ? t("Calendly ligado nesta empresa.") : t("Calendly desligado nesta empresa."),
    );

  if (!ligado) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("O Calendly está desligado nesta empresa")}</CardTitle>
          <CardDescription>
            {t("Ligue para conectar a conta do Calendly. Desligar depois não apaga nada: os avisos só deixam de entrar.")}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button data-testid="calendly-ligar" disabled={pendente} onClick={() => ligarDesligar(true)}>
            {t("Ligar o Calendly")}
          </Button>
          {conectado ? (
            <p className="text-sm text-muted-foreground">{t("A conta continua conectada, à espera de ser ligada de novo.")}</p>
          ) : null}
        </CardContent>
      </Card>
    );
  }

  if (conectado) {
    return (
      <div className="space-y-6">
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                {t("Conectado")}
                <Badge variant="secondary">Calendly</Badge>
              </CardTitle>
              <CardDescription data-testid="calendly-conta">
                {conectado.email ?? "—"} · {t("Reuniões trazidas na conexão:")} {conectado.importadas}
              </CardDescription>
            </div>
            <Button
              variant="outline"
              data-testid="calendly-desconectar"
              disabled={pendente}
              onClick={() => agir(() => apiClient.delete("/api/v1/integrations/calendly"), t("Calendly desconectado."))}
            >
              {t("Desconectar")}
            </Button>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {t(
              "Reunião do Calendly se remarca e se cancela no Calendly. Na Agenda dá para registrar se o cliente compareceu ou faltou.",
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("Ajustes")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <CamposDasEscolhas escolhas={escolhas} setEscolhas={setEscolhas} opcoes={opcoes} />
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={pendente || !escolhasProntas}
                onClick={() => agir(() => apiClient.patch("/api/v1/integrations/calendly", escolhas), t("Ajustes salvos."))}
              >
                {t("Salvar ajustes")}
              </Button>
              <Button variant="outline" disabled={pendente} onClick={() => ligarDesligar(false)}>
                {t("Desligar o Calendly nesta empresa")}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Conectar o Calendly")}</CardTitle>
        <CardDescription>{t("Leva um minuto. Você vai precisar de um token pessoal do Calendly.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          <li>{t("Entre no Calendly com a conta que recebe as reuniões.")}</li>
          <li>{t("Abra Integrações › API e webhooks › Tokens de acesso pessoal.")}</li>
          <li>{t("Crie um token, copie e cole abaixo. Ele só aparece uma vez lá.")}</li>
        </ol>
        <label className="block text-sm">
          <span className="font-medium">{t("Token pessoal do Calendly")}</span>
          <input
            data-testid="calendly-token"
            type="password"
            autoComplete="off"
            className="mt-2 w-full rounded-md border bg-surface p-2"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
        {opcoes.tipos.length === 0 ? (
          <p role="alert" className="text-sm">
            {t("Crie antes um tipo de reunião na Agenda (Configurações › Tipos de agendamento).")}
          </p>
        ) : null}
        <CamposDasEscolhas escolhas={escolhas} setEscolhas={setEscolhas} opcoes={opcoes} />
        <div className="flex flex-wrap gap-2">
          <Button
            data-testid="calendly-conectar"
            disabled={pendente || token.trim().length < 20 || !escolhasProntas}
            onClick={() =>
              agir(
                () => apiClient.post("/api/v1/integrations/calendly", { token: token.trim(), ...escolhas }),
                t("Calendly conectado. As próximas reuniões já estão na Agenda."),
              )
            }
          >
            {pendente ? t("Conectando…") : t("Conectar")}
          </Button>
          <Button variant="outline" disabled={pendente} onClick={() => ligarDesligar(false)}>
            {t("Desligar o Calendly nesta empresa")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
