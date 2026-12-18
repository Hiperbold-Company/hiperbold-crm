/**
 * ONDA 5 DO REDESIGN — CONFIGURAÇÕES no v49.
 *
 * Retratos da chave DESLIGADA, escritos ANTES da onda 5 contra o código de
 * sempre. Com a chave desligada, o HTML destes componentes tem de ser o mesmo,
 * byte a byte. Com ela ligada, os controles (rótulo, testid, disabled, href,
 * name) são o mesmo conjunto: a onda só muda a aparência.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render as renderBase, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ rotas: {} as Record<string, unknown> }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/app/settings",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: vi.fn(async (p: string) => ({ data: h.rotas[p.split("?")[0] ?? ""] ?? [] })),
    post: vi.fn(async () => ({ data: {} })),
    patch: vi.fn(async () => ({ data: {} })),
    delete: vi.fn(async () => ({})),
  },
}));
vi.mock("@/app/actions/settings/updateProfile", () => ({ updateProfile: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/app/actions/settings/updateTenant", () => ({ updateTenant: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/app/actions/auth/enrollMfa", () => ({ enrollMfa: vi.fn() }));
vi.mock("@/app/actions/auth/confirmMfaEnroll", () => ({ confirmMfaEnroll: vi.fn() }));
vi.mock("@/app/actions/auth/useRecoveryCode", () => ({ useRecoveryCode: vi.fn() }));
vi.mock("@/app/actions/settings/regenerateRecoveryCodes", () => ({ regenerateRecoveryCodes: vi.fn() }));
vi.mock("@/app/actions/settings/signOutEverywhere", () => ({ signOutEverywhere: vi.fn() }));
vi.mock("@/app/actions/settings/esquecerDispositivosConfiaveis", () => ({ esquecerDispositivosConfiaveis: vi.fn() }));
vi.mock("@/app/actions/auth/politicaDeMfa", () => ({ definirExigenciaDeMfa: vi.fn(), desativarMfaDaConta: vi.fn() }));
vi.mock("@/components/voice/PainelDeChamadaDeVoz", () => ({ PainelDeChamadaDeVoz: () => null }));

import { colunaDasConfiguracoes } from "@/components/shell/redesign/navegacao";
import { ProfileForm } from "@/app/app/settings/profile/_form";
import { SecurityClient } from "@/app/app/settings/security/_client";
import { PainelDeTags } from "@/app/app/settings/tags/_painel";
import { TenantForm } from "@/app/app/settings/tenant/_form";
import { TeamMembersClient } from "@/app/app/team/_components/TeamMembersClient";
import { NavHub } from "@/components/shell/NavHub";
import { ProvedorDeConfirmacao } from "@/components/ui/confirmar";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { GRUPO_NO_RODAPE, NAV_DESTINATIONS, searchable } from "@/lib/navigation/registry";
import {
  AREAS_DO_V49,
  FORA_DAS_CONFIGURACOES_NO_V2,
  GRUPOS_DAS_CONFIGURACOES,
  agruparNaColuna,
  areaDaTela,
  gruposDasConfiguracoes,
} from "@/lib/redesign/areas";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import type { TenantInput } from "@/lib/schemas/settings";
import type { LinhaDeVocabulario } from "@/lib/schemas/tags";

// Polyfills que o Radix Select exige e o jsdom não tem.
window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const ORGANIZACAO: TenantInput = {
  display_name: "Clínica Bem Estar",
  legal_name: "Clínica Bem Estar Ltda",
  cnpj: null,
  country: "BR",
  timezone: "America/Sao_Paulo",
  locale: "pt-BR",
  currency: "BRL",
  media_retention_days: 365,
  media_retention_enforced: true,
  dpo_email: null,
  privacy_policy_url: null,
};

const MEMBRO = {
  user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  role: "agent",
  invited_at: null,
  accepted_at: "2026-01-01T12:00:00Z",
  revoked_at: null,
  created_at: "2026-01-01T12:00:00Z",
  email: "ana@example.com",
  full_name: "Ana",
  last_sign_in_at: null,
};

const ETIQUETAS: LinhaDeVocabulario[] = [
  { tag: "cliente-vip", uso_em_contatos: 87, uso_em_leads: 3, uso_em_conversas: 2, em_regras: 1, cor: null, descricao: null, no_vocabulario: true },
  { tag: "lead-quente", uso_em_contatos: 64, uso_em_leads: 0, uso_em_conversas: 0, em_regras: 0, cor: null, descricao: null, no_vocabulario: false },
];

function Envoltorio({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <IdiomaProvider locale="pt-BR">
        <ProvedorDeConfirmacao>{children}</ProvedorDeConfirmacao>
      </IdiomaProvider>
    </QueryClientProvider>
  );
}

function render(ui: ReactNode) {
  return renderBase(<Envoltorio>{ui}</Envoltorio>);
}

interface Tela {
  nome: string;
  /** `ligado` só importa ao índice, que recebe a chave por prop (decidida no servidor). */
  ui: (ligado: boolean) => ReactNode;
  /** Texto que prova que a tela terminou de montar (a Equipe carrega pela API). */
  pronto: string;
  /**
   * EXCEÇÃO NOMEADA: controle que existe SÓ no novo visual, por decisão de
   * produto, e quantos dele a tela tem. Fora dele, ligado e desligado seguem
   * idênticos. Hoje só a chave "IA aplica sozinha" das etiquetas (C20, 1046), uma
   * por linha.
   */
  soNoLigado?: { padrao: RegExp; quantos: number };
  mudaNoLigado?: true;
}

const TELAS: Tela[] = [
  {
    nome: "Perfil",
    ui: () => (
      <ProfileForm
        email="dona@empresa.com"
        initialFullName="Dona"
        initialAvatarUrl={null}
        initialLocale="pt-BR"
        initialTimezone="America/Sao_Paulo"
      />
    ),
    pronto: "Nome completo",
  },
  { nome: "Organização", ui: () => <TenantForm initial={ORGANIZACAO} />, pronto: "Nome de exibição" },
  {
    nome: "Segurança",
    ui: () => (
      <SecurityClient
        mfaEnrolled={false}
        obrigatorio={false}
        podeExigirDaEquipe
        papelMinimo="none"
        diasDeCarencia={0}
        dispositivos={[]}
      />
    ),
    pronto: "Verificação em duas etapas",
  },
  { nome: "Equipe", ui: () => <TeamMembersClient currentUserId="x" canManage />, pronto: "ana@example.com" },
  {
    nome: "Tags",
    ui: () => <PainelDeTags tags={ETIQUETAS} idioma="pt-BR" />,
    pronto: "cliente-vip",
    soNoLigado: { padrao: /^BUTTON \| {2}\| IA aplica sozinha: /, quantos: ETIQUETAS.length },
  },
  {
    nome: "Índice",
    ui: (ligado) => (
      <NavHub
        group="organizacao"
        isPlatformAdmin={false}
        role="admin"
        modulosLigados={[]}
        title="Configurações"
        subtitle="Sua conta, a empresa e as integrações"
        redesignConfiguracoes={ligado}
      />
    ),
    pronto: "Configurações",
    // O índice muda de propósito no v2 (as quatro seções): coberto no describe do NavHub.
    mudaNoLigado: true,
  },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-24T15:00:00Z"));
  h.rotas = { "/api/v1/team": [MEMBRO] };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  h.rotas = {};
});

describe("onda 5 — Configurações, retrato da chave DESLIGADA", () => {
  for (const tela of TELAS) {
    it(`${tela.nome}`, async () => {
      const { container } = render(<ProvedorDoRedesign ligado={false}>{tela.ui(false)}</ProvedorDoRedesign>);
      await screen.findAllByText(new RegExp(tela.pronto));
      // O id que o React gera (`radix-_r_8d_`) depende da ordem de montagem dos casos; fora dele, byte a byte.
      expect(container.innerHTML.replace(/_r_[a-z0-9]+_/g, "_r_")).toMatchSnapshot();
    });
  }
});

/* ── Chave LIGADA: nenhum controle muda ─────────────────────────────────── */

/** Botões, links e campos na ordem do DOM: rótulo, testid, disabled, href e name. */
function controles(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [role='tab'], [role='switch'], [role='combobox']"),
  ).map((el) =>
    [
      el.tagName,
      (el.textContent ?? "").replace(/\s+/g, " ").trim(),
      el.getAttribute("aria-label") ?? "",
      el.getAttribute("data-testid") ?? "",
      el.hasAttribute("disabled") ? "disabled" : "",
      el.getAttribute("href") ?? "",
      el.getAttribute("name") ?? "",
      // O id que o React gera (`radix-_r_8d_`) muda a cada montagem; o resto do id fica.
      (el.getAttribute("id") ?? "").replace(/_r_[a-z0-9]+_/g, "_r_"),
    ].join(" | "),
  );
}

describe("onda 5 — Configurações com a chave LIGADA", () => {
  for (const tela of TELAS.filter((x) => !x.mudaNoLigado)) {
    it(`${tela.nome}: mesmos botões, links e campos ligado e desligado`, async () => {
      const off = render(<ProvedorDoRedesign ligado={false}>{tela.ui(false)}</ProvedorDoRedesign>);
      await screen.findAllByText(new RegExp(tela.pronto));
      const desligado = controles(off.container);
      cleanup();
      const on = render(<ProvedorDoRedesign ligado>{tela.ui(true)}</ProvedorDoRedesign>);
      await screen.findAllByText(new RegExp(tela.pronto));
      expect(desligado.length).toBeGreaterThan(0);
      const ligado = controles(on.container);
      const excecao = tela.soNoLigado;
      if (excecao) {
        // A exceção existe do jeito declarado (nem a mais, nem a menos) e nunca no desligado.
        expect(ligado.filter((l) => excecao.padrao.test(l))).toHaveLength(excecao.quantos);
        expect(desligado.filter((l) => excecao.padrao.test(l))).toEqual([]);
      }
      expect(ligado.filter((l) => !excecao?.padrao.test(l))).toEqual(desligado);
    });
  }

  it("a barra de salvar continua uma só, com o mesmo botão, no Perfil e na Organização", async () => {
    for (const tela of TELAS.filter((x) => x.nome === "Perfil" || x.nome === "Organização")) {
      const { container } = render(<ProvedorDoRedesign ligado>{tela.ui(true)}</ProvedorDoRedesign>);
      await screen.findAllByText(new RegExp(tela.pronto));
      const barras = container.querySelectorAll('[data-rd-configuracoes="barra-de-salvar"]');
      expect(barras).toHaveLength(1);
      expect(barras[0]?.querySelectorAll('button[type="submit"]')).toHaveLength(1);
      cleanup();
    }
  });
});

/* ── Configurações no v2: Sua empresa / Conexões e IA / Comercial / Sua conta ── */

const TODOS = NAV_DESTINATIONS;
const DA_CONFIGURACAO = TODOS.filter((d) => d.group === GRUPO_NO_RODAPE);
const ADMIN = searchable(false, "admin", undefined, [], []);
const hrefsDe = (grupos: Array<{ itens: Array<{ href: string }> }>) => grupos.flatMap((g) => g.itens.map((i) => i.href));

describe("gruposDasConfiguracoes — as quatro seções do v2 (decisão de 08/12/2026)", () => {
  it("com tudo declarado visível, as quatro seções na ordem pedida", () => {
    const grupos = gruposDasConfiguracoes(TODOS);
    expect(grupos.map((g) => g.rotulo)).toEqual(["Sua empresa", "Conexões e IA", "Comercial", "Sua conta"]);
    expect(grupos[0]?.itens.map((i) => i.href)).toEqual([
      "/app/settings/plano",
      "/app/settings/tenant",
      "/app/team",
      "/app/lgpd/requests",
      "/app/settings/recursos",
      "/app/settings/aplicativo",
      "/app/settings/marca",
      "/app/settings/materiais",
    ]);
    expect(grupos[1]?.itens.slice(0, 7).map((i) => i.href)).toEqual([
      "/app/connections",
      "/app/settings/api-tokens",
      "/app/settings/servidor-mcp-externo",
      "/app/ai/credentials",
      "/app/settings/automacoes",
      "/app/webhooks",
      "/app/integracao-dados",
    ]);
    expect(grupos[2]?.itens.slice(0, 9).map((i) => i.href)).toEqual([
      "/app/settings/atendimento",
      "/app/settings/tenant/proposals/modelos",
      "/app/settings/tenant/proposals",
      "/app/agenda/avisos",
      "/app/settings/metas",
      "/app/settings/tags",
      "/app/settings/campos-personalizados",
      "/app/settings/motivos-de-perda",
      "/app/settings/cadencias",
    ]);
    expect(grupos[3]?.itens.map((i) => i.href)).toEqual([
      "/app/settings/profile",
      "/app/settings/security",
      "/app/settings/notifications",
      // Declarada em Sua conta; só aparece para quem é responsável por uma conexão.
      "/app/minha-conexao",
    ]);
  });

  it("para um admin sem módulos, o que a pessoa vê (funções ocultas e módulos fora)", () => {
    const grupos = gruposDasConfiguracoes(ADMIN);
    const hrefs = hrefsDe(grupos);
    // Módulo desligado: Marca, Dados externos, propostas e cadências não aparecem.
    for (const h of [
      "/app/settings/marca",
      "/app/integracao-dados",
      "/app/settings/tenant/proposals",
      "/app/settings/tenant/proposals/modelos",
      "/app/settings/cadencias",
    ]) {
      expect(hrefs).not.toContain(h);
    }
    // Funções ocultas seguem fora.
    for (const h of ["/app/settings/meta-ads", "/app/settings/voip-trunk", "/app/extensions"]) {
      expect(hrefs).not.toContain(h);
    }
    // Conversões saiu das funções ocultas (17/12/2026): volta a aparecer.
    expect(hrefs).toContain("/app/settings/conversoes");
    // Calendly ganhou porta em Conexões e IA (18/12/2026), logo depois de Conversões.
    const conexoes = grupos.find((g) => g.rotulo === "Conexões e IA")?.itens.map((i) => i.href) ?? [];
    expect(conexoes.indexOf("/app/integrations/calendly")).toBe(conexoes.indexOf("/app/settings/conversoes") + 1);
    expect(hrefs).toContain("/app/connections");
    expect(hrefs).toContain("/app/webhooks");
  });

  it("Modelos de proposta pede a capacidade; Regras das propostas, só o módulo", () => {
    const sem = hrefsDe(gruposDasConfiguracoes(searchable(false, "admin", undefined, ["propostas"], [])));
    expect(sem).toContain("/app/settings/tenant/proposals");
    expect(sem).not.toContain("/app/settings/tenant/proposals/modelos");
    const com = hrefsDe(gruposDasConfiguracoes(searchable(false, "admin", undefined, ["propostas"], ["propostas"])));
    expect(com).toContain("/app/settings/tenant/proposals/modelos");
  });

  it("saem do v2: Ajuda, a seção Atendimento e a seção IA do hub antigo", () => {
    const hrefs = hrefsDe(gruposDasConfiguracoes(TODOS));
    for (const h of [
      "/app/ajuda",
      "/app/agenda",
      "/app/templates",
      "/app/automacoes",
      "/app/tasks",
      "/app/products",
      "/app/settings/tenant/agenda",
      "/app/ai/followups",
      "/app/ai/routers",
      "/app/ai/jev",
      "/app/radar",
    ]) {
      expect(hrefs).not.toContain(h);
    }
  });

  it("cerca: nenhuma porta do hub antigo fica sem lugar no v2", () => {
    // Tudo o que o hub antigo mostra (com tudo visível) está declarado nas seções do v2,
    // é aba de uma área do v2 ou está em FORA_DAS_CONFIGURACOES_NO_V2 com motivo.
    const declarado = new Set(GRUPOS_DAS_CONFIGURACOES.flatMap((g) => g.abas));
    const deArea = new Set(AREAS_DO_V49.flatMap((a) => a.abas));
    const doHubAntigo = TODOS.filter((d) => d.group === GRUPO_NO_RODAPE || d.configuracoes).map((d) => d.href);
    for (const h of doHubAntigo) {
      const temLugar = declarado.has(h) || deArea.has(h) || h in FORA_DAS_CONFIGURACOES_NO_V2;
      expect(temLugar, h).toBe(true);
    }
    for (const [h, motivo] of Object.entries(FORA_DAS_CONFIGURACOES_NO_V2)) {
      expect(motivo.length, h).toBeGreaterThan(10);
      expect(declarado.has(h), h).toBe(false);
    }
  });

  it("cerca: todo href das seções existe no catálogo e aparece uma vez só", () => {
    const doCatalogo = new Set(TODOS.map((d) => d.href));
    const hrefs = GRUPOS_DAS_CONFIGURACOES.flatMap((g) => g.abas);
    for (const h of hrefs) expect(doCatalogo.has(h), h).toBe(true);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("destino que a lista não declara nunca aparece (não há resto)", () => {
    expect(gruposDasConfiguracoes([{ href: "/app/settings/profile" }, { href: "/app/settings/z-nova" }])).toEqual([
      { rotulo: "Sua conta", itens: [{ href: "/app/settings/profile" }] },
    ]);
    expect(gruposDasConfiguracoes([])).toEqual([]);
  });

  it("a ordem não depende da ordem de entrada", () => {
    expect(hrefsDe(gruposDasConfiguracoes([...TODOS].reverse()))).toEqual(hrefsDe(gruposDasConfiguracoes(TODOS)));
  });

  it("agruparNaColuna descarta o que nenhum grupo declara", () => {
    expect(agruparNaColuna([{ rotulo: "A", abas: ["/x"] }], [{ href: "/y" }])).toEqual([]);
  });

  it("o papel decide: o atendente vê só Sua empresa (App no celular) e Sua conta; seção vazia some", () => {
    const grupos = gruposDasConfiguracoes(searchable(false, "agent", undefined, [], []));
    const hrefs = hrefsDe(grupos);
    expect(hrefs).toContain("/app/settings/profile");
    for (const h of ["/app/settings/tenant", "/app/lgpd/requests", "/app/settings/api-tokens", "/app/connections"]) {
      expect(hrefs).not.toContain(h);
    }
    for (const g of grupos) expect(g.itens.length, g.rotulo).toBeGreaterThan(0);
    expect(grupos.map((g) => g.rotulo)).not.toContain("Conexões e IA");
  });
});

describe("gruposDasConfiguracoes — matriz de papel nas seções novas", () => {
  const rotulos = (papel: "manager" | "viewer") =>
    gruposDasConfiguracoes(searchable(false, papel, undefined, [], [])).flatMap((g) => g.itens.map((i) => i.label));

  it("gerente vê Conexões, Webhooks, Meta de vendas, Tags, Recursos opcionais e Meu plano", () => {
    const vistos = rotulos("manager");
    for (const r of ["Conexões", "Webhooks e regras", "Meta de vendas", "Tags", "Recursos opcionais", "Meu plano e consumo de IA"]) {
      expect(vistos, r).toContain(r);
    }
  });

  it("gerente não vê Organização, LGPD, Chaves, Sistema externo, Campos, Motivos de perda nem Aviso de agendamento", () => {
    const vistos = rotulos("manager");
    for (const r of [
      "Organização",
      "LGPD",
      "Chaves de integração",
      "Sistema externo da IA",
      "Campos Personalizados",
      "Motivos de perda",
      "Aviso de agendamento",
    ]) {
      expect(vistos, r).not.toContain(r);
    }
  });

  it("leitor: só Sua empresa e Sua conta, sem nada de Conexões e IA nem de Comercial", () => {
    const grupos = gruposDasConfiguracoes(searchable(false, "viewer", undefined, [], []));
    expect(grupos.map((g) => g.rotulo)).toEqual(["Sua empresa", "Sua conta"]);
    expect(grupos[0]?.itens.map((i) => i.label)).not.toContain("Meu plano e consumo de IA");
    expect(grupos[1]?.itens.map((i) => i.label)).toEqual(["Perfil", "Segurança", "Notificações"]);
  });
});

describe("NavHub — o índice no v2 é a mesma lista da coluna; o antigo não muda", () => {
  const secoes = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("section h2")).map((h) => h.textContent);

  it("ligado: as quatro seções, nos mesmos itens da coluna", () => {
    const { container } = render(
      <ProvedorDoRedesign ligado>
        <NavHub group="organizacao" isPlatformAdmin={false} role="admin" modulosLigados={[]} capacidadesLigadas={[]} title="Configurações" subtitle="" redesignConfiguracoes />
      </ProvedorDoRedesign>,
    );
    expect(secoes(container)).toEqual(["Sua empresa", "Conexões e IA", "Comercial", "Sua conta"]);
    const links = Array.from(container.querySelectorAll("section a[href]")).map((a) => a.getAttribute("href"));
    expect(links).toEqual(hrefsDe(gruposDasConfiguracoes(searchable(false, "admin", undefined, [], []))));
    expect(screen.getByText("Webhooks e regras")).toBeTruthy();
  });

  it("ligado: sem a capacidade propostas, o índice esconde Modelos de proposta e mostra Regras das propostas", () => {
    const monta = (capacidades: Array<"propostas">) =>
      render(
        <ProvedorDoRedesign ligado>
          <NavHub group="organizacao" isPlatformAdmin={false} role="admin" modulosLigados={["propostas"]} capacidadesLigadas={capacidades} title="Configurações" subtitle="" redesignConfiguracoes />
        </ProvedorDoRedesign>,
      );
    monta([]);
    expect(screen.queryByText("Modelos de proposta")).toBeNull();
    expect(screen.getByText("Regras das propostas")).toBeTruthy();
    cleanup();
    monta(["propostas"]);
    expect(screen.getByText("Modelos de proposta")).toBeTruthy();
  });

  it("desligado: as seções do catálogo, como antes", () => {
    const { container } = render(
      <ProvedorDoRedesign ligado={false}>
        <NavHub group="organizacao" isPlatformAdmin={false} role="admin" modulosLigados={[]} title="Configurações" subtitle="" />
      </ProvedorDoRedesign>,
    );
    expect(secoes(container)).toEqual(["Sua empresa", "Sua conta", "Dados e acesso", "Ajuda", "Atendimento", "IA", "Canais"]);
  });
});

describe("colunaDasConfiguracoes — quando a coluna aparece e a trilha", () => {
  const visiveis = ADMIN;
  function coluna(pathname: string) {
    const area = areaDaTela(pathname, visiveis);
    const atual = visiveis
      .filter((d) => pathname === d.href || pathname.startsWith(`${d.href}/`))
      .sort((x, y) => y.href.length - x.href.length)[0];
    return colunaDasConfiguracoes(pathname, visiveis, area, atual);
  }

  it("no índice /app/settings: coluna sem grupo aceso, com os mesmos itens do índice", () => {
    const c = coluna("/app/settings");
    expect(c.grupos.map((g) => g.rotulo)).toEqual(["Sua empresa", "Conexões e IA", "Comercial", "Sua conta"]);
    expect(c.grupoDaTela).toBeUndefined();
  });

  it("a trilha segue a seção nova de cada tela", () => {
    expect(coluna("/app/team").grupoDaTela).toBe("Sua empresa");
    expect(coluna("/app/settings/aplicativo").grupoDaTela).toBe("Sua empresa");
    expect(coluna("/app/settings/api-tokens").grupoDaTela).toBe("Conexões e IA");
    expect(coluna("/app/settings/atendimento").grupoDaTela).toBe("Comercial");
    expect(coluna("/app/settings/profile").grupoDaTela).toBe("Sua conta");
  });

  it("Configurar cadências, com o módulo, fica em Comercial", () => {
    const comCadencias = searchable(false, "admin", undefined, ["cadencias"], []);
    const destino = comCadencias.find((d) => d.href === "/app/settings/cadencias");
    expect(colunaDasConfiguracoes("/app/settings/cadencias", comCadencias, null, destino).grupoDaTela).toBe("Comercial");
  });

  it("tela de Configurações que o catálogo não lista (billing) também tem a coluna", () => {
    expect(coluna("/app/settings/billing").grupos.length).toBeGreaterThan(0);
  });

  it("tela de uma área do v49 que não é de Configurações não tem a coluna (Etapas do funil, Tipos, Nuvemshop)", () => {
    expect(coluna("/app/settings/tenant/pipelines").grupos).toEqual([]);
    expect(coluna("/app/settings/tenant/agenda").grupos).toEqual([]);
    expect(coluna("/app/integrations/nuvemshop").grupos).toEqual([]);
  });

  it("Conexões e Webhooks (área fora do menu) mantêm a coluna, com a trilha em Conexões e IA", () => {
    expect(coluna("/app/connections").grupoDaTela).toBe("Conexões e IA");
    expect(coluna("/app/webhooks").grupoDaTela).toBe("Conexões e IA");
  });

  it("Aviso de agendamento: só com a origem em Configurações", () => {
    const area = areaDaTela("/app/agenda/avisos", visiveis);
    const atual = visiveis.find((d) => d.href === "/app/agenda/avisos");
    expect(colunaDasConfiguracoes("/app/agenda/avisos", visiveis, area, atual).grupos).toEqual([]);
    expect(colunaDasConfiguracoes("/app/agenda/avisos", visiveis, area, atual, "/app/agenda/avisos").grupoDaTela).toBe("Comercial");
    expect(colunaDasConfiguracoes("/app/agenda/avisos", visiveis, area, atual, "/app/team").grupos).toEqual([]);
  });

  it("fora de Configurações não há coluna", () => {
    expect(coluna("/app/contacts").grupos).toEqual([]);
  });
});
