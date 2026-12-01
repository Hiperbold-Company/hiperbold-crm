import { describe, expect, it } from "vitest";

import { alternarStatus } from "@/components/inbox/InboxFilters";

describe("menu Status: Grupos e Aguardando resposta se excluem", () => {
  it("ligar Grupos desliga Aguardando resposta", () => {
    expect(alternarStatus({ onlyAwaitingReply: true }, "onlyGroups")).toMatchObject({
      onlyGroups: true,
      onlyAwaitingReply: false,
    });
  });
  it("ligar Aguardando resposta desliga Grupos", () => {
    expect(alternarStatus({ onlyGroups: true }, "onlyAwaitingReply")).toMatchObject({
      onlyGroups: false,
      onlyAwaitingReply: true,
    });
  });
  it("Não lidos combina com qualquer um", () => {
    expect(
      alternarStatus({ onlyGroups: true, onlyUnread: false }, "onlyUnread"),
    ).toMatchObject({ onlyGroups: true, onlyUnread: true });
  });
  it("desligar não mexe no outro", () => {
    expect(alternarStatus({ onlyGroups: true, onlyUnread: true }, "onlyGroups")).toMatchObject({
      onlyGroups: false,
      onlyUnread: true,
    });
  });
});
