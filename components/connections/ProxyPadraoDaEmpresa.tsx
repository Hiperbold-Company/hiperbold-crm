"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { useMarcaDosDialogos } from "@/lib/redesign/dialogos";

interface ProxyNaTela {
  endereco: string;
  scheme: string;
  servidor: string;
  usuario: string | null;
  tem_senha: boolean;
}

/**
 * PROXY PADRÃO DA EMPRESA (#4916, F4) — o que os números sem proxy próprio
 * usam. Vale para conexões novas e para a próxima reconexão de cada número:
 * salvar aqui NÃO reinicia sessão nenhuma, e o texto diz isso.
 *
 * A senha nunca é lida de volta: o campo nasce vazio e, quando já existe uma,
 * o lugar dela mostra só "senha guardada". Deixar o campo em branco ao salvar
 * mantém a senha que está gravada.
 */
export function ProxyPadraoDaEmpresa() {
  const t = useT();
  const rd = useMarcaDosDialogos();
  const qc = useQueryClient();
  const [endereco, setEndereco] = useState("");
  const [usuario, setUsuario] = useState("");
  const [senha, setSenha] = useState("");
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["channel-proxy-padrao"],
    queryFn: () => apiClient.get<{ data: { proxy: ProxyNaTela | null } }>("/api/v1/channel-sessions/proxy-padrao"),
    refetchOnWindowFocus: false,
  });
  const atual = query.data?.data.proxy ?? null;

  async function salvar() {
    setBusy(true);
    setErro(null);
    try {
      await apiClient.put("/api/v1/channel-sessions/proxy-padrao", {
        endereco,
        usuario: usuario || null,
        ...(senha ? { senha } : {}),
      });
      setEndereco("");
      setUsuario("");
      setSenha("");
      await query.refetch();
      qc.invalidateQueries({ queryKey: ["channel-proxy"] });
      toast.success(t("Proxy padrão da empresa salvo. Vale para conexões novas e na próxima reconexão de cada número."));
    } catch (e) {
      setErro(e instanceof Error ? e.message : t("Não foi possível salvar o proxy padrão."));
    } finally {
      setBusy(false);
    }
  }

  async function remover() {
    setBusy(true);
    setErro(null);
    try {
      await apiClient.put("/api/v1/channel-sessions/proxy-padrao", { remover: true });
      await query.refetch();
      qc.invalidateQueries({ queryKey: ["channel-proxy"] });
      toast.success(t("Proxy padrão removido. Os números sem proxy próprio voltam a sair pelo IP desta instalação."));
    } catch (e) {
      setErro(e instanceof Error ? e.message : t("Não foi possível remover o proxy padrão."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="rounded-lg border p-3" data-rd-dialogos={rd("avancado")}>
      <summary className="cursor-pointer text-sm font-medium">{t("Proxy padrão da empresa")}</summary>
      <p className="mt-2 text-xs text-muted-foreground" data-rd-dialogos={rd("secao-texto")}>
        {t("Usado pelos números que não têm proxy próprio. Sem ele, cada número conectado por QR sai pelo IP público desta instalação. Salvar aqui não reinicia nenhuma conexão: vale para números novos e na próxima reconexão de cada número.")}
      </p>
      <p className="mt-2 text-xs text-muted-foreground" data-rd-dialogos={rd("secao-texto")}>
        {atual
          ? `${t("Em uso:")} ${atual.endereco}${atual.usuario ? ` (${atual.usuario})` : ""}${atual.tem_senha ? ` · ${t("senha guardada")}` : ""}`
          : t("Nenhum proxy padrão configurado.")}
      </p>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5 sm:col-span-3" data-rd-dialogos={rd("campo")}>
          <Label htmlFor="proxy-padrao-endereco">{t("Endereço")}</Label>
          <Input
            id="proxy-padrao-endereco"
            value={endereco}
            onChange={(e) => setEndereco(e.target.value)}
            placeholder="http://198.51.100.10:3128"
            autoComplete="off"
          />
          <p className="mt-1 text-xs text-muted-foreground" data-rd-dialogos={rd("secao-texto")}>
            {t("Use host:porta, http://host:porta, https://host:porta ou socks5://host:porta.")}
          </p>
        </div>
        <div className="flex flex-col gap-1.5" data-rd-dialogos={rd("campo")}>
          <Label htmlFor="proxy-padrao-usuario">{t("Usuário (opcional)")}</Label>
          <Input id="proxy-padrao-usuario" value={usuario} onChange={(e) => setUsuario(e.target.value)} autoComplete="off" />
        </div>
        <div className="flex flex-col gap-1.5" data-rd-dialogos={rd("campo")}>
          <Label htmlFor="proxy-padrao-senha">{t("Senha (opcional)")}</Label>
          <Input
            id="proxy-padrao-senha"
            type="password"
            value={senha}
            onChange={(e) => setSenha(e.target.value)}
            placeholder={atual?.tem_senha ? t("senha guardada") : ""}
            autoComplete="new-password"
          />
        </div>
        <div className="flex items-end gap-2" data-rd-dialogos={rd("acoes")}>
          <Button size="sm" disabled={busy || !endereco.trim()} onClick={() => void salvar()}>
            {t("Salvar proxy padrão")}
          </Button>
          {atual && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void remover()}>
              {t("Remover")}
            </Button>
          )}
        </div>
      </div>
      {erro && <p role="alert" className="mt-2 text-xs text-destructive">{erro}</p>}
    </details>
  );
}
