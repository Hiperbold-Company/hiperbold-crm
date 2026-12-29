import { z } from "zod";

/** O e-mail de cobrança do link (`billing_links_de_pagamento.email_cobranca`, 1319), na mesma forma que o banco exige. */
export const emailDeCobranca = z.string().trim().toLowerCase().max(254).email();
