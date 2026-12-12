/**
 * Ficha do contato (pedido do Filipe, 10/12/2026): o botão "Abrir conversa no
 * Chat do CRM" fica só com o texto, sem a última mensagem embaixo, e o nome do
 * contato não pode mais ser espremido até uma letra por linha pela faixa de
 * botões. O dossiê do funil continua mostrando a última mensagem.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { ConversaNoDossie } from "@/components/kanban/ConversaNoDossie";

const conversa = {
  id: "conv-1",
  preview: "Quero saber o preço",
  last_message_at: "2026-10-01T12:00:00Z",
  unread: 0,
};

const ler = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("botão da conversa", () => {
  it("por padrão (dossiê do funil) mostra a última mensagem", () => {
    render(<ConversaNoDossie conversa={conversa} />);
    expect(screen.getByText("Quero saber o preço")).toBeTruthy();
  });

  it("com comUltimaMensagem={false} fica só com o texto do botão", () => {
    render(<ConversaNoDossie conversa={conversa} comUltimaMensagem={false} />);
    expect(screen.getByText("Abrir conversa no Chat do CRM")).toBeTruthy();
    expect(screen.queryByText("Quero saber o preço")).toBeNull();
  });
});

describe("ficha do contato", () => {
  const ficha = ler("app/app/contacts/[id]/_client.tsx");

  it("toda montagem do botão na ficha pede o botão sem a última mensagem", () => {
    const montagens = ficha.match(/<ConversaNoDossie\b[^>]*>/g) ?? [];
    expect(montagens.length).toBeGreaterThan(0);
    for (const m of montagens) expect(m).toContain("comUltimaMensagem={false}");
  });

  it("o cabeçalho quebra a linha em vez de espremer o nome (visual atual)", () => {
    expect(ficha).toMatch(/sm:flex-row sm:flex-wrap/);
    // A faixa de botões não pode ser shrink-0: na linha própria ela passaria da borda.
    expect(ficha).not.toMatch(/"flex shrink-0 flex-wrap items-center gap-2"/);
  });

  it("o cabeçalho quebra a linha em vez de espremer o nome (v2)", () => {
    const css = ler("app/globals.css");
    const bloco = css.match(
      /\[data-redesign="ligado"\] \[data-rd-contatos="ficha-cabecalho"\] \{[^}]*\}/,
    );
    expect(bloco?.[0]).toMatch(/flex-wrap:\s*wrap/);
  });
});
