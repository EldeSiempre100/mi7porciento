import { PUBLIC_SECURITY_HEADERS } from "../_lib/security.js";

export async function onRequest() {
  return Response.json(
    { ok: false, error: "Ruta de API no encontrada." },
    {
      status: 404,
      headers: {
        ...PUBLIC_SECURITY_HEADERS,
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow"
      }
    }
  );
}
