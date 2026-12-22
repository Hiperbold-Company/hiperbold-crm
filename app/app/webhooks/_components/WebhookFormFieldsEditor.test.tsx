/** A chave da pergunta não pode perder o foco a cada letra. */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vitest";

import type { WebhookFormField } from "@/lib/webhooks/formulario";

import { WebhookFormFieldsEditor } from "./WebhookFormFieldsEditor";

function Editor() {
  const [fields, setFields] = useState<WebhookFormField[]>([]);
  return <WebhookFormFieldsEditor fields={fields} onChange={setFields} />;
}

it("mantém o foco ao digitar a chave, inclusive depois de remover uma pergunta", async () => {
  const user = userEvent.setup();
  render(<Editor />);
  const adicionar = screen.getByRole("button", { name: /Adicionar pergunta/ });
  await user.click(adicionar);
  await user.click(adicionar);

  const chave = screen.getAllByLabelText("Chave enviada ao CRM")[1]!;
  await user.clear(chave);
  await user.keyboard("servico");
  expect(chave).toHaveFocus();
  expect(chave).toHaveValue("servico");

  await user.click(screen.getAllByRole("button", { name: "Remover" })[0]!);
  const restante = screen.getByLabelText("Chave enviada ao CRM");
  await user.type(restante, "_extra");
  expect(restante).toHaveValue("servico_extra");
});
