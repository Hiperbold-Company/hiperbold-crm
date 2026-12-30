import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({ post: vi.fn(), del: vi.fn(), refresh: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: estado.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: estado.success, error: vi.fn(), info: estado.info } }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: estado.post, delete: estado.del } }));

import { CatalogoDoWhatsApp, MAXIMO_DE_VOLTAS } from "@/app/app/products/_catalogo-do-whatsapp";
import { ProvedorDeConfirmacao } from "@/components/ui/confirmar";
import type { ConexaoNaTela, FonteDoWhatsAppNaTela } from "@/lib/catalogo/fonte-do-whatsapp";
import { ProvedorDoRedesign } from "@/lib/redesign/contexto";

const A: ConexaoNaTela = { id: "a", nome: "Loja · +5535900000000", conectada: true };
const B: ConexaoNaTela = { id: "b", nome: "Filial", conectada: false };
const LIGADA: FonteDoWhatsAppNaTela = {
  conexaoId: "a",
  ativo: true,
  numeroMudou: false,
  ultimaLeitura: "30/12/2026 10:00",
  ultimaLeituraRelativa: "há 1 hora",
  resumo: { criados: 3, atualizados: 2, desativados: 1, erros: 0, adiados: 4 },
  falhasSeguidas: 0,
  ultimoErro: null,
};

function montar(props: Partial<Parameters<typeof CatalogoDoWhatsApp>[0]> = {}, redesign = false) {
  return render(
    <ProvedorDoRedesign ligado={redesign}>
      <ProvedorDeConfirmacao>
        <CatalogoDoWhatsApp fonte={null} conexoes={[A]} podeEditar {...props} />
      </ProvedorDeConfirmacao>
    </ProvedorDoRedesign>,
  );
}
const el = (id: string) => screen.getByTestId(id);
const conferir = () => el("conferir-catalogo-do-whatsapp") as HTMLButtonElement;
const sincronizar = () => el("sincronizar-catalogo-do-whatsapp") as HTMLButtonElement;
const numero = () => el("numero-do-catalogo-do-whatsapp") as HTMLSelectElement;
const previa = (extra = {}) => ({
  data: { numero: "5535900000000", resumo: { criar: 2, atualizar: 0, desativar: 0, inalterados: 0, erros: 0 }, recusa: null, troca_de_numero: false, erros: [], ...extra },
});
const volta = (criados: number, adiados: number) => ({
  data: { resumo: { criados, atualizados: 0, desativados: 0, erros: 0, adiados }, erros: [] },
});

beforeEach(() => vi.resetAllMocks());

describe("catálogo do WhatsApp na tela de Produtos", () => {
  it("um número só já vem escolhido; ligar passa antes pelo Conferir", async () => {
    estado.post.mockResolvedValueOnce(previa());
    montar();
    expect(numero().value).toBe("a");
    expect(sincronizar().disabled).toBe(true);
    fireEvent.click(conferir());
    await waitFor(() => expect(sincronizar().disabled).toBe(false));
    expect(estado.post.mock.calls[0]![1]).toEqual({ channel_session_id: "a", dry_run: true });
    expect(el("previa-do-catalogo-do-whatsapp").textContent).toContain("2 novos");
  });

  it("com dois números, a pessoa escolhe; trocar o número pede conferir de novo", async () => {
    montar({ conexoes: [A, B] });
    expect(numero().value).toBe("");
    expect(conferir().disabled).toBe(true);
    fireEvent.change(numero(), { target: { value: "b" } });
    expect(conferir().disabled).toBe(false);
  });

  it("número já ligado sincroniza direto; outro número não", () => {
    montar({ fonte: LIGADA, conexoes: [A, B] });
    expect(sincronizar().disabled).toBe(false);
    fireEvent.change(numero(), { target: { value: "b" } });
    expect(sincronizar().disabled).toBe(true);
  });

  it("a mesma conexão em outro número avisa, pede conferir e manda o número conferido", async () => {
    estado.post.mockResolvedValueOnce(previa()).mockResolvedValueOnce(volta(2, 0));
    montar({ fonte: { ...LIGADA, numeroMudou: true } });
    expect(el("numero-mudou-do-catalogo-do-whatsapp")).toBeTruthy();
    expect(sincronizar().disabled).toBe(true);
    fireEvent.click(conferir());
    await waitFor(() => expect(sincronizar().disabled).toBe(false));
    fireEvent.click(sincronizar());
    await waitFor(() => expect(estado.success).toHaveBeenCalled());
    expect(estado.post.mock.calls[1]![1]).toMatchObject({ dry_run: false, numero_conferido: "5535900000000" });
  });

  it("diz que tirar de linha é ocultar no WhatsApp", () => {
    montar();
    expect(el("catalogo-do-whatsapp").textContent).toContain("oculte-o no WhatsApp");
  });

  it("leitura recusada mostra o motivo e não deixa sincronizar", async () => {
    estado.post.mockResolvedValueOnce(previa({ recusa: "motivo da recusa", erros: [{ nome: "Bolsa", motivo: "preço" }] }));
    montar({ fonte: LIGADA });
    fireEvent.click(conferir());
    await waitFor(() => expect(el("recusa-do-catalogo-do-whatsapp").textContent).toContain("motivo da recusa"));
    expect(sincronizar().disabled).toBe(true);
    expect(el("erros-dos-produtos-do-whatsapp").textContent).toContain("Bolsa");
  });

  it("repete enquanto sobrar produto e houver progresso", async () => {
    estado.post.mockResolvedValueOnce(volta(10, 5)).mockResolvedValueOnce(volta(5, 0));
    montar({ fonte: LIGADA });
    fireEvent.click(sincronizar());
    await waitFor(() => expect(estado.success).toHaveBeenCalled());
    expect(estado.post.mock.calls.map((c) => (c[1] as { continuacao: boolean }).continuacao)).toEqual([false, true]);
    expect(estado.refresh).toHaveBeenCalledOnce();
  });

  it("para sem progresso e no limite de voltas, dizendo quantos faltam", async () => {
    estado.post.mockResolvedValue(volta(0, 7));
    const tela = montar({ fonte: LIGADA });
    fireEvent.click(sincronizar());
    await waitFor(() => expect(estado.info.mock.calls[0]![0]).toContain("7"));
    expect(estado.post).toHaveBeenCalledTimes(1);
    tela.unmount();
    estado.post.mockResolvedValue(volta(1, 7));
    montar({ fonte: LIGADA });
    fireEvent.click(sincronizar());
    await waitFor(() => expect(estado.info).toHaveBeenCalledTimes(2));
    expect(estado.post).toHaveBeenCalledTimes(1 + MAXIMO_DE_VOLTAS);
  });

  it("erro da rota aparece na seção", async () => {
    estado.post.mockRejectedValueOnce(new Error("este número está desconectado"));
    montar();
    fireEvent.click(conferir());
    await waitFor(() => expect(el("erro-do-catalogo-do-whatsapp").textContent).toContain("desconectado"));
  });

  it("quem não é gerente vê o estado e nenhuma ação", () => {
    montar({ fonte: { ...LIGADA, falhasSeguidas: 3, ultimoErro: "motivo gravado" }, podeEditar: false });
    expect(el("resumo-do-catalogo-do-whatsapp").textContent).toContain("4 para a próxima leitura");
    expect(el("falha-do-catalogo-do-whatsapp").textContent).toContain("motivo gravado");
    expect(screen.queryByTestId("acoes-do-catalogo-do-whatsapp")).toBeNull();
  });

  it("as marcas do redesign só existem com ele ligado", () => {
    const tela = montar({ fonte: LIGADA }, true);
    expect(el("catalogo-do-whatsapp").getAttribute("data-rd-catalogo")).toBe("feed");
    tela.unmount();
    expect(montar({ fonte: LIGADA }).container.querySelector("[data-rd-catalogo]")).toBeNull();
  });
});
