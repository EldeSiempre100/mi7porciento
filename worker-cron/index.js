import { CONFIG } from "../public/config.js";
import { ensureSchema } from "../functions/_lib/db.js";
import { PRIVATE_SECURITY_HEADERS } from "../functions/_lib/security.js";
import { processPendingQueue } from "../functions/_lib/sync.js";

export default {
  // Ningún endpoint público: cualquier petición HTTP directa devuelve 403
  async fetch() {
    return new Response("403 Forbidden", {
      status: 403,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        ...PRIVATE_SECURITY_HEADERS
      }
    });
  },

  // Ejecución autónoma en la nube (cada 10 minutos) sin laptop ni servidor propio:
  // 1. Reintenta avisos de correo pendientes con espera creciente (backoff exponencial).
  // 2. Reintenta sincronización idempotente con Google Sheets sin duplicar filas ni pisar gestión.
  // 3. Elimina registros con más de 12 meses de antigüedad en D1.
  async scheduled(_event, env, ctx) {
    if (!env?.DB) return;
    ctx.waitUntil(
      (async () => {
        await ensureSchema(env.DB);
        await processPendingQueue({
          db: env.DB,
          env,
          originUrl: CONFIG.marca.urlProduccion,
          nowDate: new Date()
        });
      })()
    );
  }
};
