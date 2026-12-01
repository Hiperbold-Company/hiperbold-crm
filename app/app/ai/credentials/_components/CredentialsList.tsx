"use client";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Plus } from "@/lib/ui/icons";
import {
  ehProvedorDeDecisao,
  ehProvedorSuportado,
  PROVEDORES,
  PROVEDORES_COM_CHAVE,
  type ProvedorComChave,
} from "@/lib/ai/pontos/provedores";
import { PROVEDORES_DE_SERVICO } from "@/lib/ai/pontos/provedores-de-servico";
import {
  credentialStatus,
  useCredentialsList,
  type CredentialRow,
  type ServiceProvider,
} from "@/hooks/ai/useCredentials";
import { credencialEmUsoPeloJev } from "@/lib/ai/decisao/credencial";
import type { OrigemDoJev } from "@/lib/ai/decisao/origem";
import { avisoAoExcluirAChaveDoJev } from "@/lib/ai/decisao/textos";
import { useT } from "@/hooks/i18n/useT";
import { useRedesign } from "@/lib/redesign/contexto";
import { corDoAvatar } from "@/components/inbox/redesign/marca";
import { CredentialCard } from "./CredentialCard";
import { ChaveDoPlanoCard } from "./ChaveDoPlanoCard";
import { ROTULO_DA_OPENROUTER_DA_EMPRESA } from "@/lib/ai/agents/opcoes-de-provedor";
import { AddCredentialDialog } from "./AddCredentialDialog";

interface Props {
  initialData: CredentialRow[];
  canWrite: boolean;
  usageMap: Record<string, number>;
  /** Nomes dos agentes e recursos que usam cada chave (só o que está em uso agora). */
  ondeUsadaMap?: Record<string, { agentes: string[]; recursos: string[] }> | null;
  /**
   * O Jev LIGADO: as tarefas dele e se há IA principal para medir sem ele
   * (`page.tsx`). Qual chave ele usa sai da lista viva, aqui — ver `doJev`.
   */
  jev?: { tarefas: readonly string[]; temIaPrincipal: boolean; origem?: OrigemDoJev } | null;
  /**
   * A instalação trouxe chave de IA no `.env` (a do provedor ou a do gateway)?
   * É o caso mais comum do kit, e essa chave não é linha desta lista.
   */
  instalacaoTemIa?: boolean;
  /**
   * O servidor tem `OPENROUTER_API_KEY`: mostra o cartão fixo da chave do plano no topo. É um fato do
   * servidor, não uma linha da lista, e a tela nunca recebe a chave.
   */
  chaveDoPlano?: boolean;
}

// Rótulo e ordem saem das listas — provedor novo aparece na tela sem que
// alguém precise lembrar de acrescentá-lo em três lugares. A UNIÃO, porque a
// chave do Jev (que só decide) também mora aqui.
//
// `PROVEDORES_DE_SERVICO` entra na MESMA ordem — a credencial do ElevenLabs é
// uma linha igual às outras aqui; sem isto o `grouped[c.provider]?.push(c)`
// abaixo encontraria `undefined`, o `?.` engoliria o push, e a credencial de
// voz desapareceria da tela calada — a MESMA classe de bug que este arquivo já
// teve com a OpenRouter, só que no eixo novo.
const PROVIDER_LABELS: Record<string, string> = {
  ...Object.fromEntries([
    ...PROVEDORES_COM_CHAVE.map((p) => [p.id, p.rotulo]),
    ...PROVEDORES_DE_SERVICO.map((p) => [p.id, p.rotulo]),
  ]),
  // A OpenRouter que a EMPRESA cadastrou não pode se confundir com a do plano (cartão fixo do topo).
  openrouter: ROTULO_DA_OPENROUTER_DA_EMPRESA,
};

const PROVIDER_ORDER: (ProvedorComChave | ServiceProvider)[] = [
  ...PROVEDORES_COM_CHAVE.map((p) => p.id),
  ...PROVEDORES_DE_SERVICO.map((p) => p.id),
];

export function CredentialsList({
  initialData,
  canWrite,
  usageMap,
  ondeUsadaMap = {},
  jev = null,
  instalacaoTemIa = false,
  chaveDoPlano = false,
}: Props) {
  const t = useT();
  const redesign = useRedesign();
  const { data } = useCredentialsList({ initialData });
  const [addOpen, setAddOpen] = useState(false);
  const [provedorDoDialogo, setProvedorDoDialogo] = useState<ProvedorComChave>("anthropic");

  const credentials = data ?? [];

  // Construído a partir da lista única: escrito à mão, o dia em que um
  // provedor novo entra é o dia em que as credenciais dele somem da tela sem
  // ninguém ver (aconteceu com a OpenRouter).
  const grouped: Partial<Record<ProvedorComChave | ServiceProvider, CredentialRow[]>> = Object.fromEntries(
    PROVIDER_ORDER.map((p) => [p, [] as CredentialRow[]]),
  );
  for (const c of credentials) {
    grouped[c.provider]?.push(c);
  }

  // A chave que o Jev usa, pela mesma regra que a escolhe para a rede, sobre a
  // lista que a tela relê: trocar a chave tira a linha "Usada em" enquanto a
  // nova é testada (ela não sai para a rede) e a devolve quando passa.
  const doJev = jev ? credencialEmUsoPeloJev(credentials, jev.origem) : null;
  const avisoAoExcluirOJev =
    !doJev || !jev
      ? undefined
      : avisoAoExcluirAChaveDoJev({
          temOutraChave: credencialEmUsoPeloJev(credentials.filter((c) => c.id !== doJev.id), jev.origem) !== null,
          tarefas: jev.tarefas,
          temIaPrincipal: jev.temIaPrincipal,
        });

  // Só a chave do Jev não faz o atendimento funcionar: ele decide, não conversa.
  // Sem este aviso a tela sairia do estado vazio e pareceria pronta. Mas quem
  // atende com a chave que veio na instalação JÁ tem a IA principal: avisar ali
  // seria alarme falso sobre o que está funcionando.
  const soDecisao =
    !instalacaoTemIa &&
    credentials.some((c) => ehProvedorDeDecisao(c.provider)) &&
    // A chave de conversa RECUSADA não atende ninguém. A que ainda está em
    // teste conta: sem isso o aviso piscaria nos segundos depois de colar.
    !credentials.some(
      (c) => c.is_active && ehProvedorSuportado(c.provider) && credentialStatus(c) !== "invalid",
    );

  // Protótipo v49 (ChaveIAPropria.dc.html): um cartão por provedor, com a chave dele dentro.
  // Os três de sempre (Anthropic, OpenAI, Google) aparecem mesmo sem chave; os outros provedores só
  // quando já têm credencial — cadastrar qualquer um segue pelo botão "Adicionar credencial".
  if (redesign) {
    const sempreVisiveis: readonly string[] = PROVEDORES.filter((p) => "emDestaque" in p).map((p) => p.id);
    const visiveis = PROVIDER_ORDER.filter((p) => sempreVisiveis.includes(p) || (grouped[p] ?? []).length > 0);
    const abrirDialogo = (provedor: ProvedorComChave) => {
      setProvedorDoDialogo(provedor);
      setAddOpen(true);
    };
    return (
      <div className="flex flex-col gap-6" data-rd-ia="chaves">
        {chaveDoPlano && <ChaveDoPlanoCard />}
        {soDecisao && (
          <Card className="border-warning/30 bg-warning-bg p-4" data-testid="aviso-so-decisao">
            <p className="text-sm">{t("O Jev não conversa com o cliente — falta a chave da sua IA principal.")}</p>
          </Card>
        )}
        {canWrite && (
          <div className="flex sm:justify-end">
            <Button onClick={() => abrirDialogo("anthropic")} className="w-full sm:w-auto">
              <Plus size={14} aria-hidden className="mr-2" /> {t("Adicionar credencial")}
            </Button>
          </div>
        )}
        <ul className="grid grid-cols-1 gap-4 lg:grid-cols-3" data-rd-ia="provedores">
          {visiveis.map((p) => {
            const rows = grouped[p] ?? [];
            const meta = PROVEDORES_COM_CHAVE.find((x) => x.id === p);
            const rotulo = PROVIDER_LABELS[p] ?? p;
            return (
              <li key={p}>
                <Card className="flex h-full flex-col gap-3 p-4" data-rd-ia="provedor-cartao" data-testid={`provedor-${p}`}>
                  <div className="flex items-start gap-2.5">
                    <span data-rd-ia="avatar" data-rd-cor={corDoAvatar(p)} aria-hidden>
                      {rotulo.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-1">
                      <h2 className="text-base font-bold">{rotulo}</h2>
                      {meta ? <p className="text-xs text-muted-foreground">{t(meta.quandoUsar)}</p> : null}
                    </div>
                    <span data-rd-ia="etiqueta" data-estado={rows.length > 0 ? "ligado" : "neutro"}>
                      {rows.length > 0 ? t("Chave salva") : t("Sem chave")}
                    </span>
                  </div>
                  {rows.length > 0 ? (
                    <ul className="flex flex-col gap-3">
                      {rows.map((row) => (
                        <li key={row.id}>
                          <CredentialCard
                            credential={row}
                            canWrite={canWrite}
                            usageCount={usageMap[row.id] ?? 0}
                            ondeUsada={ondeUsadaMap?.[row.id]}
                            usadaEm={row.id === doJev?.id ? jev?.tarefas : undefined}
                            avisoAoExcluir={row.id === doJev?.id ? avisoAoExcluirOJev : undefined}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="mt-auto flex flex-col gap-2">
                      {meta ? (
                        <p className="text-xs text-muted-foreground">
                          {t("Pegue em")} {new URL(meta.ondePegarAChave).host}. {t("Começa com")} {meta.prefixoDaChave}
                        </p>
                      ) : null}
                      {canWrite && ehProvedorSuportado(p) ? (
                        <Button variant="outline" size="sm" onClick={() => abrirDialogo(p as ProvedorComChave)}>
                          {t("Adicionar chave")}
                        </Button>
                      ) : null}
                    </div>
                  )}
                </Card>
              </li>
            );
          })}
        </ul>
        <AddCredentialDialog key={provedorDoDialogo} open={addOpen} onOpenChange={setAddOpen} providerInicial={provedorDoDialogo} />
      </div>
    );
  }

  if (credentials.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        {chaveDoPlano && <ChaveDoPlanoCard />}
        <Card className="flex flex-col items-center gap-3 p-10 text-center">
          <h2 className="font-medium">{t("Nenhuma chave própria cadastrada")}</h2>
          <p className="max-w-md text-sm text-muted-foreground">
            {chaveDoPlano
              ? t(
                  "Você não precisa cadastrar nada: a chave do Hiperbold CRM já está incluída no seu plano. Cadastre uma chave própria só se quiser outro fornecedor de IA e pagar direto a ele.",
                )
              : t(
                  "Seus agentes só conseguem pensar depois que você cola aqui uma chave da Anthropic, da OpenAI ou do Google. A cobrança vai direto para a sua conta no provedor, e a chave fica guardada criptografada.",
                )}
          </p>
          {canWrite && (
            <Button className="mt-1" onClick={() => setAddOpen(true)}>
              <Plus size={14} aria-hidden className="mr-2" /> {t("Adicionar credencial")}
            </Button>
          )}
        </Card>
        <AddCredentialDialog open={addOpen} onOpenChange={setAddOpen} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {chaveDoPlano && <ChaveDoPlanoCard />}
      {soDecisao && (
        <Card className="border-warning/30 bg-warning-bg p-4" data-testid="aviso-so-decisao">
          <p className="text-sm">
            {t("O Jev não conversa com o cliente — falta a chave da sua IA principal.")}
          </p>
        </Card>
      )}
      <div className="flex sm:justify-end">
        {canWrite && (
          <Button onClick={() => setAddOpen(true)} className="w-full sm:w-auto">
            <Plus size={14} aria-hidden className="mr-2" /> {t("Adicionar credencial")}
          </Button>
        )}
      </div>
      {PROVIDER_ORDER.map((p) => {
        // `?? []` porque a lista de provedores pode crescer sem que exista
        // credencial daquele provedor — o agrupamento só tem chave para quem
        // tem linha.
        const rows = grouped[p] ?? [];
        if (rows.length === 0) return null;
        return (
          <section key={p} className="space-y-2">
            <h2 className="text-sm font-medium text-muted-foreground">
              {PROVIDER_LABELS[p]}
            </h2>
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {rows.map((row) => (
                <li key={row.id}>
                  <CredentialCard
                    credential={row}
                    canWrite={canWrite}
                    usageCount={usageMap[row.id] ?? 0}
                            ondeUsada={ondeUsadaMap?.[row.id]}
                    usadaEm={row.id === doJev?.id ? jev?.tarefas : undefined}
                    avisoAoExcluir={row.id === doJev?.id ? avisoAoExcluirOJev : undefined}
                  />
                </li>
              ))}
            </ul>
          </section>
        );
      })}

      <AddCredentialDialog open={addOpen} onOpenChange={setAddOpen} />
    </div>
  );
}
