"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { Card } from "@/components/ui/card";
import { StatusDaConexaoBadge } from "@/components/connections/CartaoDeConexao";
import { ReconectarPorSessao } from "@/components/connections/PareamentoPorSessao";
import { ReconectarConexao } from "@/components/connections/ReconectarConexao";
import { useT } from "@/hooks/i18n/useT";
import type { CartaoDaConexao } from "@/lib/channels/conexoes-em-cartoes";

/**
 * Os cartões de "Minha conexão": nome, número, status e, quando caiu, o Reconectar — o MESMO
 * componente da tela de Conexões (`ReconectarConexao` na conexão por instância,
 * `ReconectarPorSessao` na por sessão). Sem renomear, excluir nem configurar.
 *
 * `?reconectar=<id>` (a faixa de conexão caída do topo) abre o QR daquela conexão já ao montar.
 */
export function MinhaConexaoClient({
  conexoes,
  erro,
  podeReconectar,
}: {
  conexoes: CartaoDaConexao[];
  erro: boolean;
  podeReconectar: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname() ?? "/app/minha-conexao";
  const params = useSearchParams();
  const pedida = params?.get("reconectar") ?? null;

  const atualizar = () => router.refresh();
  const consumirPedido = () => router.replace(pathname);

  if (erro) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {t("Não foi possível carregar a sua conexão. Recarregue a página.")}
      </p>
    );
  }
  if (conexoes.length === 0) {
    return (
      <Card className="p-4 text-sm text-muted-foreground" data-testid="minha-conexao-vazia">
        {t("Nenhum número está com você. Peça ao administrador para escolher você como dona do número em Conexões.")}
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="minha-conexao-lista">
      {conexoes.map((c) => {
        const caiu = c.status !== "conectado";
        const abrir = pedida === c.id;
        return (
          <Card key={c.id} className="flex flex-col gap-3 p-4" data-testid="minha-conexao-cartao">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-medium">{c.nome ?? c.numero_ou_handle ?? t("Conexão sem nome")}</p>
                {c.numero_ou_handle ? <p className="text-sm text-muted-foreground">{c.numero_ou_handle}</p> : null}
              </div>
              <StatusDaConexaoBadge status={c.status} />
            </div>
            {!caiu || !podeReconectar ? null : c.pareamento === "instancia" ? (
              <ReconectarConexao
                conexaoId={c.id}
                abrirAoMontar={abrir}
                aoConectar={atualizar}
                aoAbrirSozinho={abrir ? consumirPedido : undefined}
              />
            ) : c.pareamento === "sessao" ? (
              <ReconectarPorSessao
                podeForcarNaEspera={false}
                conexaoId={c.id}
                abrirAoMontar={abrir}
                aoConectar={atualizar}
                aoAbrirSozinho={abrir ? consumirPedido : undefined}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("Esta conexão não se reconecta por QR Code. Fale com o administrador.")}
              </p>
            )}
          </Card>
        );
      })}
    </div>
  );
}
