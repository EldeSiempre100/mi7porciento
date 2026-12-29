import { CONFIG } from "../../public/config.js";
import {
  calcularDetalleCotizacionSalud,
  calcularPrioridadComercial,
  formatPesos,
  validateLeadPayload
} from "../../public/app.js";
import {
  ensureSchema,
  formatChileTime,
  mapContactToSheetColumns
} from "../_lib/db.js";
import {
  PRIVATE_SECURITY_HEADERS,
  hashClientIp,
  sha256Hex,
  verifyContactsCredential,
  verifyTurnstileToken
} from "../_lib/security.js";
import {
  attemptEmailNotification,
  attemptSheetsSync,
  processPendingQueue
} from "../_lib/sync.js";

export { formatChileTime, formatPesos };

function normalizeIdempotencyKey(rawKey, fallbackFingerprint, timeBucket) {
  const clean = String(rawKey ?? "").trim();
  if (/^[A-Za-z0-9_-]{8,128}$/.test(clean)) {
    return clean;
  }
  return `fp-${fallbackFingerprint.slice(0, 40)}-${timeBucket}`;
}

async function computePayloadFingerprint(cleaned) {
  const canonical = [
    cleaned.telefono,
    String(cleaned.renta_imponible),
    cleaned.nombre_completo.toLowerCase().replace(/\s+/g, " "),
    cleaned.isapre_actual.toLowerCase().replace(/\s+/g, " "),
    cleaned.tiempo_isapre,
    cleaned.descuento_salud_mes,
    cleaned.pago_adicional_bolsillo,
    cleaned.comuna_clinica_habitual.toLowerCase().replace(/\s+/g, " ")
  ].join("|");
  return sha256Hex(canonical);
}

function buildContactPostResponse(row, { duplicate = false, emailSent = false, sheetSynced = false } = {}) {
  const detalleTope = calcularDetalleCotizacionSalud(row.renta_imponible);
  return {
    ok: true,
    duplicate,
    id: row.id,
    rentaImponible: row.renta_imponible,
    rentaFormateada: row.renta_formateada,
    rentaImponibleAplicada: row.renta_imponible_aplicada,
    rentaTopada: Boolean(row.renta_topada),
    topeImponibleClp: row.tope_imponible_clp,
    mensajeTope: detalleTope.mensajeTope,
    sietePorciento: row.siete_porciento,
    sietePorcientoFormateado: row.siete_porciento_formateado,
    prioridadInicial: row.prioridad_inicial,
    fechaEnvioChile: row.fecha_envio_chile,
    fechaEnvioUtc: row.fecha_envio_utc,
    fechaConsentimientoChile: row.fecha_consentimiento_chile,
    fechaConsentimientoUtc: row.fecha_consentimiento_utc,
    avisoEstado: row.aviso_estado,
    serverEmailSent: emailSent || row.aviso_estado === "enviado",
    sheetsSincronizado: sheetSynced || Boolean(row.sheets_sincronizado)
  };
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const fetchImpl = context.fetchImpl || fetch;

  if (!env?.DB) {
    return Response.json(
      { ok: false, error: "Base de datos D1 no disponible en este entorno." },
      { status: 500, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return Response.json(
      { ok: false, error: "El envío debe realizarse en formato JSON." },
      { status: 400, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { ok: false, error: "Formato de solicitud inválido." },
      { status: 400, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  // 1. Segunda barrera antiabuso: Honeypot
  const hpField = CONFIG.antiabuso.campoHoneypot;
  const hpValue = String(body?.[hpField] ?? "").trim();
  if (hpValue !== "") {
    return Response.json(
      { ok: false, error: "Solicitud rechazada por validación antiabuso." },
      { status: 400, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  // 2. Validar los 9 campos + consentimiento y recalcular 7% en el servidor (ignorando cualquier cálculo del cliente)
  const validation = validateLeadPayload(body);
  if (!validation.isValid) {
    const joinedErrors = Object.values(validation.errors).join(" ");
    return Response.json(
      { ok: false, error: joinedErrors, errors: validation.errors },
      { status: 400, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  const now = new Date();
  const nowIso = now.toISOString();
  await ensureSchema(env.DB);

  const r = validation.cleaned;
  // Recalcular explícitamente en el servidor para asegurar autoridad absoluta del servidor
  const serverCalc = calcularDetalleCotizacionSalud(r.renta_imponible);
  const serverPrioridad = calcularPrioridadComercial(
    r.descuento_salud_mes,
    r.pago_adicional_bolsillo
  );

  const payloadFingerprint = await computePayloadFingerprint(r);
  const dedupBucket = Math.floor(
    now.getTime() / (CONFIG.antiabuso.ventanaDeduplicacionMinutos * 60 * 1000)
  );
  const idempotencyKey = normalizeIdempotencyKey(
    body?.idempotency_key,
    payloadFingerprint,
    dedupBucket
  );

  // 3. Verificar idempotencia ANTES de consumir un segundo intento (un reenvío del mismo formulario no crea 2 filas ni 2 correos)
  const dedupWindowCutoff = new Date(
    now.getTime() - CONFIG.antiabuso.ventanaDeduplicacionMinutos * 60 * 1000
  ).toISOString();

  const existingByKey = await env.DB.prepare(
    "SELECT * FROM contactos WHERE idempotency_key = ? LIMIT 1"
  )
    .bind(idempotencyKey)
    .first();

  if (existingByKey) {
    return Response.json(
      buildContactPostResponse(existingByKey, { duplicate: true }),
      { status: 200, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  const existingByFingerprint = await env.DB.prepare(
    "SELECT * FROM contactos WHERE payload_fingerprint = ? AND fecha_envio_utc >= ? ORDER BY fecha_envio_utc DESC LIMIT 1"
  )
    .bind(payloadFingerprint, dedupWindowCutoff)
    .first();

  if (existingByFingerprint) {
    return Response.json(
      buildContactPostResponse(existingByFingerprint, { duplicate: true }),
      { status: 200, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  // 4. Control de tasa de intentos por IP (ventana deslizante)
  const ipHash = await hashClientIp(request, env);
  const ipWindowCutoff = new Date(
    now.getTime() - CONFIG.antiabuso.ventanaIpMinutos * 60 * 1000
  ).toISOString();

  const attemptCountRow = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM rate_limit_attempts WHERE ip_hash = ? AND created_utc >= ?"
  )
    .bind(ipHash, ipWindowCutoff)
    .first();

  if (
    Number(attemptCountRow?.total || 0) >=
    CONFIG.antiabuso.maxIntentosPorIpVentana
  ) {
    return Response.json(
      {
        ok: false,
        error:
          "Has superado el límite de intentos permitidos en este período. Por favor espera unos minutos antes de reintentar."
      },
      { status: 429, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  await env.DB.prepare(
    "INSERT INTO rate_limit_attempts (ip_hash, created_utc) VALUES (?, ?)"
  )
    .bind(ipHash, nowIso)
    .run();

  // 5. Validar Cloudflare Turnstile en el servidor
  const turnstileToken =
    body?.turnstile_token ?? body?.["cf-turnstile-response"] ?? "";
  const turnstileCheck = await verifyTurnstileToken({
    token: turnstileToken,
    request,
    env,
    fetchImpl
  });
  if (!turnstileCheck.ok) {
    return Response.json(
      { ok: false, error: turnstileCheck.error },
      { status: 403, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  // 6. Límites de envíos por IP/ventana y por teléfono
  const ipContactsRow = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM contactos WHERE ip_hash = ? AND fecha_envio_utc >= ?"
  )
    .bind(ipHash, ipWindowCutoff)
    .first();

  if (
    Number(ipContactsRow?.total || 0) >=
    CONFIG.antiabuso.maxEnviosPorIpVentana
  ) {
    return Response.json(
      {
        ok: false,
        error:
          "Se alcanzó el máximo de solicitudes permitidas desde tu conexión en este momento. Intenta más tarde."
      },
      { status: 429, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  const phoneWindowCutoff = new Date(
    now.getTime() - CONFIG.antiabuso.ventanaTelefonoHoras * 60 * 60 * 1000
  ).toISOString();

  const phoneContactsRow = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM contactos WHERE telefono = ? AND fecha_envio_utc >= ?"
  )
    .bind(r.telefono, phoneWindowCutoff)
    .first();

  if (
    Number(phoneContactsRow?.total || 0) >=
    CONFIG.antiabuso.maxEnviosPorTelefonoVentana
  ) {
    return Response.json(
      {
        ok: false,
        error:
          "Este número de teléfono ya registra solicitudes recientes en revisión. Un ejecutivo te contactará pronto."
      },
      { status: 429, headers: PRIVATE_SECURITY_HEADERS }
    );
  }

  // 7. Generar identificador único en el servidor y GUARDAR EN D1 PRIMERO (orden obligatorio: validar -> guardar en D1 -> notificar)
  const serverContactId = crypto.randomUUID();
  const fechaEnvioUtc = nowIso;
  const fechaEnvioChile = formatChileTime(now);

  let consentDate = now;
  if (body?.fecha_consentimiento_cliente_utc) {
    const parsedConsent = new Date(body.fecha_consentimiento_cliente_utc);
    if (
      !Number.isNaN(parsedConsent.getTime()) &&
      parsedConsent.getTime() <= now.getTime() + 120000 &&
      parsedConsent.getTime() >= now.getTime() - 24 * 60 * 60 * 1000
    ) {
      consentDate = parsedConsent;
    }
  }
  const fechaConsentimientoUtc = consentDate.toISOString();
  const fechaConsentimientoChile = formatChileTime(consentDate);

  const contactRecord = {
    id: serverContactId,
    idempotency_key: idempotencyKey,
    payload_fingerprint: payloadFingerprint,
    ip_hash: ipHash,
    telefono: r.telefono,
    renta_imponible: serverCalc.rentaDeclarada,
    renta_formateada: formatPesos(serverCalc.rentaDeclarada),
    renta_imponible_aplicada: serverCalc.rentaImponibleAplicada,
    renta_topada: serverCalc.topado ? 1 : 0,
    tope_imponible_clp: serverCalc.topeClp,
    siete_porciento: serverCalc.sietePorciento,
    siete_porciento_formateado: serverCalc.sietePorcientoFormateado,
    nombre_completo: r.nombre_completo,
    isapre_actual: r.isapre_actual,
    tiempo_isapre: r.tiempo_isapre,
    descuento_salud_mes: r.descuento_salud_mes,
    pago_adicional_bolsillo: r.pago_adicional_bolsillo,
    comuna_clinica_habitual: r.comuna_clinica_habitual,
    clinicas_preferencia: r.clinicas_preferencia,
    consentimiento_aceptado: 1,
    consentimiento_version: r.consentimiento_version,
    consentimiento_texto: r.consentimiento_texto,
    fecha_consentimiento_utc: fechaConsentimientoUtc,
    fecha_consentimiento_chile: fechaConsentimientoChile,
    fecha_envio_utc: fechaEnvioUtc,
    fecha_envio_chile: fechaEnvioChile,
    estado_inicial: CONFIG.googleSheets.estadoInicial,
    prioridad_inicial: serverPrioridad,
    aviso_estado: "pendiente",
    aviso_proveedor: "",
    aviso_intentos: 0,
    sheets_sincronizado: 0,
    sheets_intentos: 0
  };

  try {
    await env.DB.prepare(
      `INSERT INTO contactos (
        id,
        idempotency_key,
        payload_fingerprint,
        ip_hash,
        telefono,
        renta_imponible,
        renta_formateada,
        renta_imponible_aplicada,
        renta_topada,
        tope_imponible_clp,
        siete_porciento,
        siete_porciento_formateado,
        nombre_completo,
        isapre_actual,
        tiempo_isapre,
        descuento_salud_mes,
        pago_adicional_bolsillo,
        comuna_clinica_habitual,
        clinicas_preferencia,
        consentimiento_aceptado,
        consentimiento_version,
        consentimiento_texto,
        fecha_consentimiento_utc,
        fecha_consentimiento_chile,
        fecha_envio_utc,
        fecha_envio_chile,
        estado_inicial,
        prioridad_inicial,
        aviso_estado,
        sheets_sincronizado
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', 0)`
    )
      .bind(
        contactRecord.id,
        contactRecord.idempotency_key,
        contactRecord.payload_fingerprint,
        contactRecord.ip_hash,
        contactRecord.telefono,
        contactRecord.renta_imponible,
        contactRecord.renta_formateada,
        contactRecord.renta_imponible_aplicada,
        contactRecord.renta_topada,
        contactRecord.tope_imponible_clp,
        contactRecord.siete_porciento,
        contactRecord.siete_porciento_formateado,
        contactRecord.nombre_completo,
        contactRecord.isapre_actual,
        contactRecord.tiempo_isapre,
        contactRecord.descuento_salud_mes,
        contactRecord.pago_adicional_bolsillo,
        contactRecord.comuna_clinica_habitual,
        contactRecord.clinicas_preferencia,
        contactRecord.consentimiento_version,
        contactRecord.consentimiento_texto,
        contactRecord.fecha_consentimiento_utc,
        contactRecord.fecha_consentimiento_chile,
        contactRecord.fecha_envio_utc,
        contactRecord.fecha_envio_chile,
        contactRecord.estado_inicial,
        contactRecord.prioridad_inicial
      )
      .run();
  } catch (dbErr) {
    // En caso de condición de carrera concurrente con la misma clave de idempotencia
    const concurrentExisting = await env.DB.prepare(
      "SELECT * FROM contactos WHERE idempotency_key = ? LIMIT 1"
    )
      .bind(idempotencyKey)
      .first();
    if (concurrentExisting) {
      return Response.json(
        buildContactPostResponse(concurrentExisting, { duplicate: true }),
        { status: 200, headers: PRIVATE_SECURITY_HEADERS }
      );
    }
    throw dbErr;
  }

  // 8. SOLO DESPUÉS de guardar en D1: notificar por correo desde el servidor y sincronizar con Sheets.
  // Si cualquiera de los dos falla, el contacto YA está guardado en D1 y queda marcado pendiente para reintento.
  const originUrl = new URL(request.url).origin;
  const emailResult = await attemptEmailNotification({
    db: env.DB,
    env,
    contact: contactRecord,
    originUrl,
    nowDate: now,
    fetchImpl
  });

  if (emailResult.sent) {
    contactRecord.aviso_estado = "enviado";
    contactRecord.aviso_proveedor = emailResult.provider;
  }

  const sheetsResult = await attemptSheetsSync({
    db: env.DB,
    env,
    contact: contactRecord,
    nowDate: now,
    fetchImpl
  });

  if (sheetsResult.synced) {
    contactRecord.sheets_sincronizado = 1;
  }

  // Procesar oportunistamente en segundo plano otros reintentos vencidos sin bloquear la respuesta
  if (typeof context.waitUntil === "function") {
    context.waitUntil(
      processPendingQueue({
        db: env.DB,
        env,
        originUrl,
        nowDate: new Date(),
        fetchImpl
      }).catch(() => {})
    );
  }

  return Response.json(
    buildContactPostResponse(contactRecord, {
      duplicate: false,
      emailSent: emailResult.sent,
      sheetSynced: sheetsResult.synced
    }),
    { status: 201, headers: PRIVATE_SECURITY_HEADERS }
  );
}

function escapeCsvCell(value) {
  const str = String(value ?? "");
  if (/[",\r\n;]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function onRequestGet(context) {
  const { request, env } = context;

  // Validar credencial privada ANTES de consultar D1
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
  const { results } = await env.DB.prepare(
    "SELECT * FROM contactos ORDER BY fecha_envio_utc DESC LIMIT 1000"
  ).all();

  const rowsList = results || [];
  const url = new URL(request.url);

  // Exportación CSV con las 25 columnas exactas de Google Sheets (Sección 7)
  if (url.searchParams.get("formato") === "csv") {
    const headers = [...CONFIG.googleSheets.columnas];
    const csvRows = rowsList.map((row) => mapContactToSheetColumns(row));

    const csvLines = [
      headers.map(escapeCsvCell).join(","),
      ...csvRows.map((r) => r.map(escapeCsvCell).join(","))
    ];
    const csvContent = "\uFEFF" + csvLines.join("\r\n");

    return new Response(csvContent, {
      status: 200,
      headers: {
        ...PRIVATE_SECURITY_HEADERS,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="mi7porciento_contactos.csv"'
      }
    });
  }

  const sanitizedContacts = rowsList.map((row) => {
    const { ip_hash, idempotency_key, payload_fingerprint, ...safeRow } = row;
    return safeRow;
  });

  const avisosPendientes = sanitizedContacts.filter(
    (c) => c.aviso_estado !== "enviado"
  ).length;
  const sheetsPendientes = sanitizedContacts.filter(
    (c) => !c.sheets_sincronizado
  ).length;

  return Response.json(
    {
      ok: true,
      total: sanitizedContacts.length,
      avisosPendientes,
      sheetsPendientes,
      contactos: sanitizedContacts
    },
    {
      status: 200,
      headers: PRIVATE_SECURITY_HEADERS
    }
  );
}

export async function onRequest(context) {
  if (context.request.method === "POST") {
    return onRequestPost(context);
  }
  if (context.request.method === "GET") {
    return onRequestGet(context);
  }
  return Response.json(
    { ok: false, error: "Acceso denegado." },
    { status: 403, headers: PRIVATE_SECURITY_HEADERS }
  );
}
