import Link from "next/link";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { RequestsTable } from "./RequestsTable";
import { LinkDeAjudaDaTela } from "@/components/ajuda/LinkDeAjudaDaTela";
import { marcaDosAjustes } from "@/lib/redesign/ajustes";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function LgpdRequestsPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);

  if (!activeOrg) redirect("/app");

  // Permission: role >= admin OR platform_admin (lgpd:execute)
  const isAllowed =
    (user.is_platform_admin && !user.support) || ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;
  if (!isAllowed) redirect("/app");

  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);

  const redesign = await redesignNaRequisicao();
  const ra = marcaDosAjustes(redesign);

  // Só a leitura, para mostrar quem responde pelos dados; quem edita continua sendo
  // Organização. A RLS decide o que aparece (admin de plataforma sem vínculo não vê).
  const controlador = redesign
    ? (
        await (await createClient())
          .from("organizations")
          .select("legal_name, dpo_email, dpo_name")
          .eq("id", activeOrg.orgId)
          .maybeSingle()
      ).data
    : null;

  return (
    <div
      className="flex h-full flex-col gap-6 md:p-6"
      data-rd-ajustes={ra("pagina-cfg")}
      data-rd-faixa={redesign ? "tela" : undefined}
    >
      <header data-rd-faixa={redesign ? "cabecalho" : undefined} data-rd-ajustes={ra("cabecalho")}>
        <h1 className="text-2xl font-semibold tracking-tight">
          {redesign ? t("LGPD") : t("Solicitações LGPD")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {redesign
            ? t(
                "Como a sua empresa cuida dos dados das pessoas que falam com ela: quem responde, os pedidos que chegam e por quanto tempo guardar.",
              )
            : t("Anonimizações e solicitações de dados de titulares. Apenas admins.")}
        </p>
        <LinkDeAjudaDaTela />
      </header>
      {controlador ? (
        <section data-rd-ajustes="cartao-cfg" aria-labelledby="lgpd-quem-responde">
          <div>
            <h2 id="lgpd-quem-responde">{t("Quem responde pelos dados")}</h2>
            <p>{t("Estas informações aparecem nos relatórios e na página onde as pessoas fazem os pedidos.")}</p>
          </div>
          <div data-rd-ajustes="grade-cfg">
            <label>
              {t("Razão social da empresa")}
              <input type="text" readOnly value={controlador.legal_name ?? ""} />
              <span>{t("É o “controlador”: a empresa que decide o que fazer com os dados.")}</span>
            </label>
            <label>
              {t("Nome do encarregado")}
              <input type="text" readOnly value={controlador.dpo_name ?? ""} />
            </label>
            <label>
              {t("Encarregado (DPO): e-mail")}
              <input type="text" readOnly value={controlador.dpo_email ?? ""} />
              <span>{t("A pessoa que atende quem pergunta sobre os próprios dados.")}</span>
            </label>
          </div>
          <div data-rd-ajustes="acoes-cfg">
            <Link href="/app/settings/tenant" className="font-medium text-accent underline-offset-4 hover:underline">
              {t("Editar em Organização")}
            </Link>
          </div>
        </section>
      ) : null}
      <RequestsTable />
    </div>
  );
}
