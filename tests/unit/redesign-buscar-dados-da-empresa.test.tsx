import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * A tela do "Buscar dados da empresa" (enriquecimento de leads) no bloco
 * "Sobre a empresa": os estados, as ações e as marcas do redesign.
 * Plano: ~/temp/2026-12-04/enriquecimento-design/plano-da-tela.md.
 */
vi.mock("@/components/prospecting/AuditoriaDoSite", () => ({ AuditoriaDoSite: () => null }));

import { ProvedorDoRedesign } from "@/lib/redesign/contexto";
import { LeadEnrichment } from "@/components/inbox/LeadEnrichment";

type Props = React.ComponentProps<typeof LeadEnrichment>;

const status = (extra: Record<string, unknown> = {}) => ({
  pode_buscar: true,
  motivo_sem_busca: null,
  tem_chave_provedor: true,
  parcial: false,
  proxima_busca_em: null,
  limite_org_atingido: false,
  pode_atualizar: true,
  ...extra,
});

const dados = (extra: Record<string, unknown> = {}) => ({
  name: "Clínica Sorriso",
  category: "Odontologia",
  address: null,
  rating: null,
  reviews: null,
  website: "https://clinicasorriso.com.br",
  emails: [],
  socials: [],
  maps_url: null,
  site: null,
  descricao: "Clínica de odontologia estética. <a href='https://x.test'>clique</a>",
  setor: "Odontologia",
  cidade: "São Paulo",
  telefone: null,
  parcial: false,
  fonte: "site",
  coletado_em: "2026-12-04T12:00:00.000Z",
  collected_at: "2026-12-04T12:00:00.000Z",
  ...extra,
});

function montar(props: Partial<Props> = {}, ligado = false) {
  const tudo = {
    data: null,
    loading: false,
    error: false,
    onRetry: vi.fn(),
    status: status(),
    buscando: false,
    erroDaBusca: null,
    onBuscar: vi.fn(),
    onAtualizar: vi.fn(),
    podeConfigurarChave: false,
    ...props,
  } as Props;
  render(
    <ProvedorDoRedesign ligado={ligado}>
      <LeadEnrichment {...tudo} />
    </ProvedorDoRedesign>,
  );
  return tudo;
}

describe("LeadEnrichment — buscar dados da empresa", () => {
  it("⭐ vazio: frase e botão; clicar chama onBuscar", () => {
    const p = montar();
    const botao = screen.getByTestId("btn-buscar-dados-da-empresa");
    expect(botao.textContent).toContain("Buscar dados da empresa");
    fireEvent.click(botao);
    expect(p.onBuscar).toHaveBeenCalledTimes(1);
  });

  it("⭐ buscando: botão desabilitado, 'Buscando…' e região viva", () => {
    montar({ buscando: true });
    const botao = screen.getByTestId("btn-buscar-dados-da-empresa");
    expect(botao).toBeDisabled();
    expect(botao.textContent).toContain("Buscando");
    expect(screen.getByTestId("inbox-enrichment").getAttribute("aria-live")).toBe("polite");
    expect(screen.getByTestId("enriquecimento-buscando").textContent).toContain("Pode levar até 1 minuto");
  });

  it("⭐ sem como buscar: explica e oferece 'Preencher Empresa'", () => {
    const onPreencherEmpresa = vi.fn();
    montar({
      status: status({ pode_buscar: false, motivo_sem_busca: "sem_email_corporativo_nem_empresa" }),
      onPreencherEmpresa,
    });
    expect(screen.queryByTestId("btn-buscar-dados-da-empresa")).toBeNull();
    expect(screen.getByTestId("enriquecimento-aviso").textContent).toContain("Não há como buscar");
    fireEvent.click(screen.getByTestId("btn-preencher-empresa"));
    expect(onPreencherEmpresa).toHaveBeenCalledTimes(1);
  });

  it("sem chave e sem e-mail: fala da chave da Prospecção", () => {
    montar({
      status: status({ pode_buscar: false, motivo_sem_busca: "sem_chave_e_sem_email", tem_chave_provedor: false }),
    });
    expect(screen.getByTestId("enriquecimento-aviso").textContent).toContain("Prospecção");
  });

  it("⭐ resultado parcial (sem chave): gerente vê o link; atendente vê 'peça a um administrador'", () => {
    montar({ data: dados({ parcial: true }) as never, status: status({ parcial: true, tem_chave_provedor: false }), podeConfigurarChave: true });
    expect(screen.getByTestId("link-configurar-prospeccao")).toBeInTheDocument();
  });

  it("resultado parcial para atendente: sem link", () => {
    montar({ data: dados({ parcial: true }) as never, status: status({ parcial: true, tem_chave_provedor: false }) });
    expect(screen.queryByTestId("link-configurar-prospeccao")).toBeNull();
    expect(screen.getByTestId("enriquecimento-aviso").textContent).toContain("Peça a um administrador");
  });

  it("⭐ limite da empresa: aviso e nenhum botão", () => {
    montar({ status: status({ pode_buscar: false, limite_org_atingido: true }) });
    expect(screen.getByTestId("enriquecimento-aviso").textContent).toContain("limite de buscas de hoje");
    expect(screen.queryByTestId("btn-buscar-dados-da-empresa")).toBeNull();
  });

  it("⭐ limite por hora: frase própria, sem 'amanhã', e o botão segue ativo", () => {
    montar({ erroDaBusca: { codigo: "limite_hora" } });
    const texto = screen.getByTestId("enriquecimento-aviso").textContent ?? "";
    expect(texto).toContain("Muitas buscas na última hora. Tente de novo mais tarde.");
    expect(texto).not.toContain("limite de buscas de hoje");
    expect(screen.getByTestId("btn-buscar-dados-da-empresa")).toBeEnabled();
  });

  it("limite por hora com prazo: diz os minutos e o botão segue ativo", () => {
    montar({ erroDaBusca: { codigo: "limite_hora", retry_after_segundos: 754 } });
    const texto = screen.getByTestId("enriquecimento-aviso").textContent ?? "";
    expect(texto).toContain("Muitas buscas na última hora. Tente de novo em 13 min.");
    expect(texto).not.toContain("mais tarde");
    expect(screen.getByTestId("btn-buscar-dados-da-empresa")).toBeEnabled();
  });

  it("limite por hora com prazo ao atualizar: o resultado fica e o aviso diz os minutos", () => {
    montar({ data: dados() as never, erroDaBusca: { codigo: "limite_hora", retry_after_segundos: 120 } });
    const texto = screen.getByTestId("enriquecimento-aviso").textContent ?? "";
    expect(texto).toContain("Tente de novo em 2 min.");
  });

  it("limite por hora ao atualizar: o resultado fica e o aviso é o da hora", () => {
    montar({ data: dados() as never, erroDaBusca: { codigo: "limite_hora" } });
    const texto = screen.getByTestId("enriquecimento-aviso").textContent ?? "";
    expect(texto).toContain("Muitas buscas na última hora");
    expect(texto).not.toContain("Tente amanhã");
  });

  it("⭐ não encontrado: diz quando pode tentar de novo e o botão fica desabilitado até lá", () => {
    const depois = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    montar({ status: status({ pode_buscar: false, proxima_busca_em: depois }) });
    expect(screen.getByTestId("enriquecimento-aviso").textContent).toContain("Não encontramos dados da empresa");
    expect(screen.getByTestId("enriquecimento-aviso").textContent).toContain("Você pode tentar de novo em");
    expect(screen.getByTestId("btn-buscar-dados-da-empresa")).toBeDisabled();
    expect(screen.queryByText(/Busque setor, site/)).toBeNull();
  });

  it("não encontrado com a hora já vencida: o botão volta a funcionar", () => {
    const antes = new Date(Date.now() - 60_000).toISOString();
    const p = montar({ status: status({ pode_buscar: false, proxima_busca_em: antes }) });
    const botao = screen.getByTestId("btn-buscar-dados-da-empresa");
    expect(botao).not.toBeDisabled();
    fireEvent.click(botao);
    expect(p.onBuscar).toHaveBeenCalledTimes(1);
  });

  it("⭐ erro da busca: mensagem e 'Tentar novamente' chama onBuscar", () => {
    const p = montar({ erroDaBusca: { codigo: "falhou" } });
    expect(screen.getByTestId("enriquecimento-aviso").textContent).toContain("Não foi possível buscar agora");
    fireEvent.click(screen.getByTestId("btn-tentar-busca-de-novo"));
    expect(p.onBuscar).toHaveBeenCalledTimes(1);
  });

  it("erro ao carregar (o que já existia): mantém a mensagem e o retry, sem botão de buscar", () => {
    montar({ error: true });
    expect(screen.getByText("Não foi possível carregar o enriquecimento.")).toBeInTheDocument();
    expect(screen.queryByTestId("btn-buscar-dados-da-empresa")).toBeNull();
  });

  it("⭐ resultado: nome, fonte com data e 'Atualizar' chama onAtualizar", () => {
    const p = montar({ data: dados() as never });
    expect(screen.getByText("Clínica Sorriso")).toBeInTheDocument();
    const rodape = screen.getByTestId("enriquecimento-rodape");
    expect(rodape.textContent).toContain("site da empresa");
    fireEvent.click(screen.getByTestId("btn-atualizar-enriquecimento"));
    expect(p.onAtualizar).toHaveBeenCalledTimes(1);
  });

  it("resultado pela pesquisa: diz a fonte", () => {
    montar({ data: dados({ fonte: "busca" }) as never });
    expect(screen.getByTestId("enriquecimento-rodape").textContent).toContain("pesquisa de empresas");
  });

  it("⭐ limite do contato no resultado: sem Atualizar, com 'Nova busca a partir de'", () => {
    montar({ data: dados() as never, status: status({ pode_atualizar: false, proxima_busca_em: "2026-12-11T12:00:00.000Z" }) });
    expect(screen.queryByTestId("btn-atualizar-enriquecimento")).toBeNull();
    expect(screen.getByTestId("enriquecimento-rodape").textContent).toContain("Nova busca a partir de");
  });

  it("⭐ atualizando: os dados antigos continuam na tela", () => {
    montar({ data: dados() as never, buscando: true });
    expect(screen.getByText("Clínica Sorriso")).toBeInTheDocument();
    expect(screen.getByTestId("enriquecimento-rodape").textContent).toContain("Atualizando");
  });

  it("⭐ erro ao atualizar: os dados ficam e o erro aparece", () => {
    montar({ data: dados() as never, erroDaBusca: { codigo: "falhou" } });
    expect(screen.getByText("Clínica Sorriso")).toBeInTheDocument();
    expect(screen.getByTestId("enriquecimento-aviso").textContent).toContain("Não foi possível buscar agora");
  });

  it("⭐ a descrição do site é texto puro: um <a> vira texto", () => {
    const { container } = render(
      <ProvedorDoRedesign ligado={false}>
        <LeadEnrichment data={dados() as never} loading={false} error={false} onRetry={vi.fn()} />
      </ProvedorDoRedesign>,
    );
    const desc = screen.getByTestId("enriquecimento-descricao");
    expect(desc.querySelector("a")).toBeNull();
    expect(container.querySelector("a[href='https://x.test']")).toBeNull();
  });

  describe("marcas do redesign", () => {
    it("⭐ ligado: as peças empresa-* e o data-tom do aviso", () => {
      montar({ erroDaBusca: { codigo: "falhou" } }, true);
      const aviso = screen.getByTestId("enriquecimento-aviso");
      expect(aviso.getAttribute("data-rd-chat")).toBe("empresa-aviso");
      expect(aviso.getAttribute("data-tom")).toBe("erro");
      expect(screen.getByTestId("btn-tentar-busca-de-novo").getAttribute("data-rd-chat")).toBe("empresa-aviso-acao");
    });

    it("ligado, vazio: empresa-vazio e empresa-buscar", () => {
      montar({}, true);
      expect(screen.getByTestId("btn-buscar-dados-da-empresa").getAttribute("data-rd-chat")).toBe("empresa-buscar");
      expect(document.querySelector('[data-rd-chat="empresa-vazio"]')).not.toBeNull();
    });

    it("ligado, resultado: empresa-rodape, empresa-fonte e empresa-atualizar", () => {
      montar({ data: dados() as never }, true);
      expect(screen.getByTestId("enriquecimento-rodape").getAttribute("data-rd-chat")).toBe("empresa-rodape");
      expect(document.querySelector('[data-rd-chat="empresa-fonte"]')).not.toBeNull();
      expect(screen.getByTestId("btn-atualizar-enriquecimento").getAttribute("data-rd-chat")).toBe("empresa-atualizar");
    });

    it("tom alerta no limite", () => {
      montar({ status: status({ pode_buscar: false, limite_org_atingido: true }) }, true);
      expect(screen.getByTestId("enriquecimento-aviso").getAttribute("data-tom")).toBe("alerta");
    });

    it("tom info no resultado parcial", () => {
      montar({ data: dados({ parcial: true }) as never, status: status({ parcial: true, tem_chave_provedor: false }) }, true);
      expect(screen.getByTestId("enriquecimento-aviso").getAttribute("data-tom")).toBe("info");
    });

    it("tom neutro em 'sem como buscar'", () => {
      montar({ status: status({ pode_buscar: false, motivo_sem_busca: "sem_email_corporativo_nem_empresa" }) }, true);
      expect(screen.getByTestId("enriquecimento-aviso").getAttribute("data-tom")).toBe("neutro");
    });

    it("⭐ desligado: nenhum data-rd-chat nem data-tom dentro do bloco", () => {
      montar({ erroDaBusca: { codigo: "falhou" } }, false);
      const bloco = screen.getByTestId("inbox-enrichment");
      expect(bloco.querySelector("[data-rd-chat]")).toBeNull();
      expect(bloco.querySelector("[data-tom]")).toBeNull();
    });
  });
});

describe("globals.css", () => {
  it("⭐ o bloco 'redesign: buscar dados da empresa' fica antes da onda 5, todo sob a chave", () => {
    const css = fs.readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    const inicio = css.indexOf("/* redesign: buscar dados da empresa");
    expect(inicio).toBeGreaterThan(-1);
    const onda5 = css.indexOf("/* redesign: onda5 plataforma ─");
    expect(onda5).toBeGreaterThan(inicio);
    const bloco = css.slice(inicio, css.indexOf("/* redesign:", inicio + 10));
    const regras = bloco.match(/^[^\s/@}][^{]*\{/gm) ?? [];
    expect(regras.length).toBeGreaterThan(0);
    for (const r of regras) expect(r).toContain('[data-redesign="ligado"]');
  });
});
