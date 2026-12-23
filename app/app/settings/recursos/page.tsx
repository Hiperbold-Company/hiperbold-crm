/**
 * Configurações › Sua empresa › Recursos opcionais.
 *
 * A TELA QUE FALTAVA (pedido do mantenedor, doc 73; desenho no doc 80): tudo o
 * que esta empresa pode ligar, num lugar só, com o estado e um botão que leva à
 * tela onde a chave mora. Antes, cada chave vivia perto do assunto dela, em pelo
 * menos nove telas, e ninguém sabia que existia.
 *
 * Recurso que tem tela própria é SÓ LEITURA aqui, de propósito: ligar daqui criaria
 * um segundo caminho de escrita para a mesma chave. Os que não têm (`ligaAqui`, no
 * catálogo) se ligam nesta tela, pelo interruptor, e só por um administrador.
 *
 * Gate = manager+. O admin vê tudo com "Ajustar"; o gerente vê a lista inteira,
 * mas só ganha o botão onde a tela de destino o aceita — link que morre em /403
 * ensina a não clicar. Atendente e leitor não veem: não decidem nada daqui.
 */
import { redirect } from "next/navigation";

import { CartaoDoRecurso } from "@/components/recursos-opcionais/CartaoDoRecurso";
import { CartaoDoPlanoExigido } from "@/components/recursos-opcionais/CartaoDoPlanoExigido";
import { LinhaDoRecurso } from "@/components/recursos-opcionais/LinhaDoRecurso";
import { planoDaOrganizacao } from "@/lib/billing/planos/plano-da-organizacao";
import { logger } from "@/lib/logger";
import { Info } from "@/lib/ui/icons";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { supportWriteError } from "@/lib/impersonate/support";
import { ROLE_RANK, type Role } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  MODULOS_DA_EMPRESA,
  RECURSOS_OPCIONAIS,
  ROTULO_DO_ESTADO,
  estadoDoRecurso,
  portaDoModuloNaEmpresa,
  type RecursoOpcional,
} from "@/lib/recursos-opcionais/catalogo";
import { fontesDaEmpresa } from "@/lib/recursos-opcionais/estado";
import { RECURSOS_DO_PLANO, selosDoPlanoExigido } from "@/lib/recursos-opcionais/plano-exigido";
import { createAdminClient } from "@/lib/supabase/admin";
import { marcaDosAjustes } from "@/lib/redesign/ajustes";
import { redesignNaRequisicao } from "@/lib/redesign/chave";
import { urlSemAcesso } from "@/lib/auth/url-do-403-servidor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Recursos opcionais" };

const PAPEL_QUE_DECIDE: Record<Exclude<RecursoOpcional["quemDecide"], "dono_do_servidor">, Role> = {
  admin: "admin",
  manager: "manager",
};

export default async function RecursosOpcionaisPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  const dono = user.is_platform_admin && !user.support;
  if (!dono && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) redirect(await urlSemAcesso());

  const idioma = user.idioma;
  // Admin client: `platform_config` não tem policy. O id da organização vem da sessão.
  const fontes = await fontesDaEmpresa(createAdminClient(), activeOrg.orgId);
  const podeAbrir = (r: RecursoOpcional): boolean =>
    dono ||
    (r.quemDecide !== "dono_do_servidor" && ROLE_RANK[activeOrg.role] >= ROLE_RANK[PAPEL_QUE_DECIDE[r.quemDecide]]);

  // A mesma régua da action `definirFuncaoOpcional`; aqui é só não oferecer o que ela recusa.
  const podeLigarAqui = podeAdministrarEmpresa(user, activeOrg) && !supportWriteError(user.support);

  const redesign = await redesignNaRequisicao();
  const ra = marcaDosAjustes(redesign);
  const Linha = redesign ? CartaoDoRecurso : LinhaDoRecurso;
  // O aviso do plano só diz o plano atual: o catálogo não sabe que recurso exige que plano.
  const planoDaEmpresa = redesign ? await planoDaOrganizacao(createAdminClient(), activeOrg.orgId, logger) : null;
  const nomeDoPlano = planoDaEmpresa?.plano?.name ?? null;
  // C14: as três funções que dependem do plano ganham o selo "plano exigido". Nunca derruba a tela.
  const selos = planoDaEmpresa
    ? await selosDoPlanoExigido(createAdminClient(), planoDaEmpresa.limites, planoDaEmpresa.leituraFalhou, logger)
    : null;

  const modulos = MODULOS_DA_EMPRESA;
  const daEmpresa = RECURSOS_OPCIONAIS.filter((r) => r.nivel === "organizacao");
  const deCadaAgente = RECURSOS_OPCIONAIS.filter((r) => r.nivel === "agente");

  /** Recurso que depende de módulo desligado no servidor: a empresa sabe que existe e a quem pedir. */
  const semModulo = (r: RecursoOpcional): boolean =>
    !!r.modulo && fontes.modulos !== null && !fontes.modulos.includes(r.modulo);

  const linha = (r: RecursoOpcional) => {
    const estado = estadoDoRecurso(r, fontes);
    const rotulo = semModulo(r)
      ? traduzir("Desligado por quem administra o servidor", idioma)
      : traduzir(ROTULO_DO_ESTADO[estado], idioma);
    return (
      <Linha
        key={r.id}
        recurso={r}
        estado={estado}
        rotuloDoEstado={rotulo}
        ajustar={!semModulo(r) && r.href && podeAbrir(r) ? r.href : null}
        podeLigarAqui={podeLigarAqui}
        idioma={idioma}
      />
    );
  };

  return (
    <div
      className="flex h-full flex-col gap-8 overflow-y-auto p-6"
      data-rd-ajustes={ra("pagina-cfg")}
      data-rd-faixa={redesign ? "tela" : undefined}
    >
      <header
        data-rd-ajustes={ra("cabecalho")}
        data-rd-faixa={redesign ? "cabecalho" : undefined}
        className="space-y-1"
      >
        <h1 className="text-2xl font-semibold tracking-tight">{traduzir("Recursos opcionais", idioma)}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {redesign
            ? traduzir(
                "Ligue só o que a sua empresa usa. O que ficar desligado some do menu, e os dados continuam guardados.",
                idioma,
              )
            : traduzir(
                "Tudo o que se liga e desliga, num lugar só. Os que têm interruptor se ligam aqui; nos outros, o botão Ajustar leva à tela de cada um.",
                idioma,
              )}
        </p>
      </header>

      {nomeDoPlano ? (
        <p data-rd-ajustes="aviso-info" role="note">
          <Info size={16} aria-hidden />
          {traduzir("Seu plano atual é o {plano}.", idioma).replace("{plano}", nomeDoPlano)}
        </p>
      ) : null}

      <section className="space-y-3" aria-labelledby="recursos-modulos">
        <div className="space-y-1">
          <h2 id="recursos-modulos" className="text-lg font-semibold">
            {traduzir("Módulos desta instalação", idioma)}
          </h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            {traduzir(
              "Quem administra o servidor decide se eles existem aqui. Desligado, peça a essa pessoa.",
              idioma,
            )}
          </p>
        </div>
        <ul className="space-y-3" data-rd-ajustes={ra("grade-cfg")}>
          {modulos.map((r) => {
            const estado = estadoDoRecurso(r, fontes);
            const porta = r.modulo ? portaDoModuloNaEmpresa(r.modulo) : null;
            return (
              <Linha
                key={r.id}
                recurso={r}
                estado={estado}
                rotuloDoEstado={
                  estado === "ligado"
                    ? traduzir("Disponível nesta instalação", idioma)
                    : estado === "desligado"
                      ? traduzir("Desligado por quem administra o servidor", idioma)
                      : traduzir(ROTULO_DO_ESTADO[estado], idioma)
                }
                ajustar={
                  estado === "ligado" && porta && (dono || ROLE_RANK[activeOrg.role] >= ROLE_RANK[porta.minRole ?? "viewer"])
                    ? porta.href
                    : null
                }
                idioma={idioma}
              />
            );
          })}
        </ul>
      </section>

      <section className="space-y-3" aria-labelledby="recursos-empresa">
        <h2 id="recursos-empresa" className="text-lg font-semibold">
          {traduzir("Da sua empresa", idioma)}
        </h2>
        <ul className="space-y-3" data-rd-ajustes={ra("grade-cfg")}>{daEmpresa.map(linha)}</ul>
      </section>

      {selos ? (
        <section className="space-y-3" aria-labelledby="recursos-plano">
          <div className="space-y-1">
            <h2 id="recursos-plano" className="text-lg font-semibold">
              {traduzir("Depende do plano", idioma)}
            </h2>
            <p className="max-w-2xl text-sm text-muted-foreground">
              {traduzir("Funções que o plano contratado inclui ou não. Não se ligam aqui: o plano decide.", idioma)}
            </p>
          </div>
          <ul className="space-y-3" data-rd-ajustes={ra("grade-cfg")}>
            {RECURSOS_DO_PLANO.map((item) => (
              <CartaoDoPlanoExigido key={item.recurso} item={item} selo={selos[item.recurso]} idioma={idioma} />
            ))}
          </ul>
        </section>
      ) : null}

      <section className="space-y-3" aria-labelledby="recursos-agente">
        <div className="space-y-1">
          <h2 id="recursos-agente" className="text-lg font-semibold">
            {traduzir("Em cada agente", idioma)}
          </h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            {traduzir("Estes se ligam em cada agente, em Agente de IA › Agentes.", idioma)}
          </p>
        </div>
        <ul className="space-y-3" data-rd-ajustes={ra("grade-cfg")}>{deCadaAgente.map(linha)}</ul>
      </section>
    </div>
  );
}
