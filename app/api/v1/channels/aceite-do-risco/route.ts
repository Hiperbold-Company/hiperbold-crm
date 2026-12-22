/**
 * GET /api/v1/channels/aceite-do-risco: esta instalação exige o "Li e aceito" antes do QR Code, e
 * com que texto? Só leitura; quem cobra o aceite é a rota que cria a conexão.
 */
import { randomUUID } from "node:crypto";
import type { NextResponse } from "next/server";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { lerConfiguracaoDoAceite } from "@/lib/instalacao/aceite-do-risco-no-qr-servidor";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "channels_pareamento_qr" });
  if (!authz.ok) return authz.response;
  // `platform_config` não tem policy; as duas chaves são da instalação, sem dado de empresa.
  const { exigir, texto } = await lerConfiguracaoDoAceite(createAdminClient());
  return ok({ exigir, texto }, { requestId });
}
