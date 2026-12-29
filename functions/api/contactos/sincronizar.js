import { ensureSchema } from "../../_lib/db.js";
import {
  PRIVATE_SECURITY_HEADERS,
  verifyContactsCredential
} from "../../_lib/security.js";
import {
  processPendingQueue,
  rebuildGoogleSheetsFromD1
} from "../../_lib/sync.js";

export async function onRequestPost(context) {
  const { request, env } = context;
  const fetchImpl = context.fetchImpl || fetch;

  // Exigir credencial privada válida antes de cualquier operación
  const auth = await verifyContactsCredential(request, env);
  if (!auth.authorized) {
    return Response.json(
      { ok: false, error: "Acceso denegado." },
      { status: 403, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  if (!env?.DB) {
    return Response.json(
      { ok: false, error: "Base de datos D1 no configurada." },
      { status: 500, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  await ensureSchema(env.DB);
  const body = await request.json().catch(() => ({}));
  const modo = String(body?.modo || "reintentar_pendientes");
  const originUrl = new URL(request.url).origin;

  if (modo === "reconstruir_sheets") {
    const result = await rebuildGoogleSheetsFromD1({
      db: env.DB,
      env,
      nowDate: new Date(),
      fetchImpl
    });
    return Response.json(result, {
      status: result.ok ? 200 : 202,
      headers: PRIVATE_SECURITY_HEADERS
    });
  }

  const queueResult = await processPendingQueue({
    db: env.DB,
    env,
    originUrl,
    nowDate: new Date(),
    forceImmediate: true,
    fetchImpl
  });

  return Response.json(queueResult, {
    status: 200,
    headers: PRIVATE_SECURITY_HEADERS
  });
}

export async function onRequest(context) {
  if (context.request.method === "POST") {
    return onRequestPost(context);
  }
  return Response.json(
    { ok: false, error: "Acceso denegado." },
    { status: 403, headers: PRIVATE_SECURITY_HEADERS }
  );
}
