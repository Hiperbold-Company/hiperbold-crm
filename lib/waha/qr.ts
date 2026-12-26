/** O QR de uma sessão do WAHA repassado à tela, sem expor a chave da API. */
import { NextResponse } from "next/server";

import { lerComTeto } from "@/lib/messaging/media/ler-com-teto";
import { buscarNoWaha } from "@/lib/waha/buscar-no-waha";

/** QR em imagem tem poucos KB; 1 MB é folga larga. */
const TETO_DO_QR = 1024 * 1024;

/** A tela pede o QR de novo sozinha: um WAHA travado não pode segurar o pedido. */
const PRAZO_DO_QR_MS = 15_000;

export async function respostaComOQr(baseUrl: string, apiKey: string, sessao: string): Promise<NextResponse> {
  try {
    const upstream = await buscarNoWaha(`${baseUrl}/api/${encodeURIComponent(sessao)}/auth/qr?format=image`, {
      headers: { "X-Api-Key": apiKey },
      cache: "no-store",
      signal: AbortSignal.timeout(PRAZO_DO_QR_MS),
    });
    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => undefined);
      return new NextResponse(null, {
        // Desvio para fora do WAHA não é repassado ao navegador: é falha do outro lado.
        status: upstream.status < 400 ? 502 : upstream.status,
        headers: { "x-waha-status": String(upstream.status) },
      });
    }

    const buf = await lerComTeto(upstream, TETO_DO_QR);
    if (!buf) return new NextResponse(null, { status: 502 });
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "content-type": upstream.headers.get("content-type") ?? "image/png",
        "cache-control": "no-store, max-age=0",
      },
    });
  } catch (e) {
    // O prazo vale também para o corpo, que pode parar no meio.
    if (e instanceof Error && e.name === "TimeoutError") return new NextResponse(null, { status: 504 });
    throw e;
  }
}
