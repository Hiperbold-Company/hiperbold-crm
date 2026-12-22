// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { HandoffKeywordsInput } from "./HandoffKeywordsInput";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
afterEach(cleanup);

it("a tela explica que as palavras casam por trecho e o que acontece com menu de robô", () => {
  render(<HandoffKeywordsInput value={["atendente"]} onChange={() => {}} />);
  const aviso = screen.getByTestId("aviso-palavras-de-passagem").textContent ?? "";
  expect(aviso).toContain("casam por trecho");
  expect(aviso).toContain("robô de outra empresa");
});
