import { CONFIG, buildFormsubmitEndpoint } from "../../public/config.js";
import {
  computeExponentialBackoffIso,
  mapContactToSheetColumns,
  purgeExpiredData
} from "./db.js";

function sanitizeErrorText(err) {
  return String(err ?? "error_desconocido")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .slice(0, 180);
}

export function buildServerEmailPayload(contact) {
  const destino = CONFIG.correos.destinoAvisos;
  const topeLinea = contact.renta_topada
    ? `Sí (tope legal ${CONFIG.topeImponibleSalud.topeUf} UF = $${CONFIG.topeImponibleSalud.topeClp.toLocaleString("es-CL")})`
    : "No (dentro del tope imponible legal)";

  const subject = `${CONFIG.notificaciones.asuntoPrefijo}: ${contact.nombre_completo} (${contact.siete_porciento_formateado})`;
  const text = [
    `Nuevo contacto registrado en ${CONFIG.marca.nombre}`,
    "------------------------------------------------------------",
    `ID registro: ${contact.id}`,
    `Nombre completo: ${contact.nombre_completo}`,
    `Teléfono: ${contact.telefono}`,
    `Renta declarada: ${contact.renta_formateada}`,
    `7% calculado (servidor): ${contact.siete_porciento_formateado}`,
    `Tope imponible aplicado: ${topeLinea}`,
    `Hora (Chile): ${contact.fecha_envio_chile}`,
    `Hora (UTC): ${contact.fecha_envio_utc}`,
    `Prioridad comercial inicial: ${contact.prioridad_inicial}`,
    "",
    "Datos del plan declarados:",
    `- Isapre actual: ${contact.isapre_actual}`,
    `- Tiempo en la isapre: ${contact.tiempo_isapre}`,
    `- Descuento por salud al mes: ${contact.descuento_salud_mes}`,
    `- Pago adicional de bolsillo: ${contact.pago_adicional_bolsillo}`,
    `- Comuna y clínica habitual: ${contact.comuna_clinica_habitual}`,
    `- Clínicas de preferencia: ${contact.clinicas_preferencia || "(Vacío)"}`
  ].join("\n");

  return { to: destino, subject, text, topeLinea };
}

async function logNotificationAttempt(db, contactoId, canal, intento, resultado, detalle, nowIso) {
  try {
    await db
      .prepare(
        `INSERT INTO aviso_historial (contacto_id, canal, intento, resultado, detalle, fecha_utc)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(contactoId, canal, intento, resultado, sanitizeErrorText(detalle), nowIso)
      .run();
  } catch {
    // No interrumpir flujo principal si falla bitácora auxiliar
  }
}

/**
 * Envía el aviso por correo exclusivamente desde el servidor.
 * Registra cada intento y programa reintento con espera creciente si falla.
 */
export async function attemptEmailNotification({
  db,
  env,
  contact,
  originUrl = CONFIG.marca.urlProduccion,
  nowDate = new Date(),
  fetchImpl = fetch
}) {
  if (contact.aviso_estado === "enviado") {
    return { sent: true, provider: contact.aviso_proveedor || "ya_enviado" };
  }

  const nowIso = nowDate.toISOString();
  const nextAttemptNumber = Number(contact.aviso_intentos || 0) + 1;
  const emailContent = buildServerEmailPayload(contact);

  if (env?.SKIP_REMOTE_EMAIL) {
    const nextRetryIso = computeExponentialBackoffIso(nextAttemptNumber, nowDate);
    await db
      .prepare(
        `UPDATE contactos
         SET aviso_estado = 'pendiente',
             aviso_intentos = ?,
             aviso_ultimo_intento_utc = ?,
             aviso_proximo_intento_utc = ?,
             aviso_ultimo_error = ?
         WHERE id = ?`
      )
      .bind(
        nextAttemptNumber,
        nowIso,
        nextRetryIso,
        "modo_prueba_sin_despacho_real",
        contact.id
      )
      .run();

    await logNotificationAttempt(
      db,
      contact.id,
      "test_local",
      nextAttemptNumber,
      "pendiente",
      "modo_prueba_sin_despacho_real",
      nowIso
    );

    return { sent: false, provider: "test_local", nextRetryIso };
  }

  let sent = false;
  let usedProvider = "";
  const errors = [];

  // Canal 1: Google Apps Script bajo la cuenta oficial mi7xciento@gmail.com (autenticado)
  if (!sent && env?.GOOGLE_APPS_SCRIPT_URL) {
    try {
      const resp = await fetchImpl(env.GOOGLE_APPS_SCRIPT_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(env.GOOGLE_WEBHOOK_SECRET
            ? { Authorization: `Bearer ${env.GOOGLE_WEBHOOK_SECRET}` }
            : {})
        },
        body: JSON.stringify({
          action: "send_email",
          secret: env.GOOGLE_WEBHOOK_SECRET || "",
          to: emailContent.to,
          subject: emailContent.subject,
          text: emailContent.text,
          contactId: contact.id
        })
      });
      const json = await resp.json().catch(() => ({}));
      if (resp.ok && json?.ok === true && json?.emailSent === true) {
        sent = true;
        usedProvider = "google_apps_script_gmail";
      } else {
        errors.push(`apps_script:${json?.error || resp.status}`);
      }
    } catch (err) {
      errors.push(`apps_script_red:${err?.message || "fallo"}`);
    }
  }

  // Canal 2: Resend API (opcional si se configura RESEND_API_KEY)
  if (!sent && env?.RESEND_API_KEY) {
    try {
      const resp = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: env.RESEND_FROM || `${CONFIG.marca.nombre} <onboarding@resend.dev>`,
          to: [emailContent.to],
          subject: emailContent.subject,
          text: emailContent.text
        })
      });
      if (resp.ok) {
        sent = true;
        usedProvider = "resend";
      } else {
        errors.push(`resend:${resp.status}`);
      }
    } catch (err) {
      errors.push(`resend_red:${err?.message || "fallo"}`);
    }
  }

  // Canal 3: FormSubmit desde el servidor hacia el correo oficial mi7xciento@gmail.com
  if (!sent && env?.DISABLE_FORMSUBMIT !== "true") {
    const endpoint =
      env?.FORMSUBMIT_ENDPOINT ||
      buildFormsubmitEndpoint(CONFIG.correos.destinoAvisos);
    try {
      const resp = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: originUrl,
          Referer: `${originUrl}/`
        },
        body: JSON.stringify({
          _subject: emailContent.subject,
          _template: "table",
          _captcha: "false",
          ID: contact.id,
          Nombre: contact.nombre_completo,
          Telefono: contact.telefono,
          Renta_declarada: contact.renta_formateada,
          Siete_por_ciento_calculado: contact.siete_porciento_formateado,
          Tope_imponible_aplicado: emailContent.topeLinea,
          Hora_Chile: contact.fecha_envio_chile
        })
      });
      const json = await resp.json().catch(() => ({}));
      if (resp.ok && (json?.success === true || json?.success === "true")) {
        sent = true;
        usedProvider = "formsubmit";
      } else {
        errors.push(`formsubmit:${json?.message || resp.status}`);
      }
    } catch (err) {
      errors.push(`formsubmit_red:${err?.message || "fallo"}`);
    }
  }

  if (sent) {
    await db
      .prepare(
        `UPDATE contactos
         SET aviso_estado = 'enviado',
             aviso_proveedor = ?,
             aviso_intentos = ?,
             aviso_ultimo_intento_utc = ?,
             aviso_proximo_intento_utc = NULL,
             aviso_enviado_utc = ?,
             aviso_ultimo_error = ''
         WHERE id = ?`
      )
      .bind(usedProvider, nextAttemptNumber, nowIso, nowIso, contact.id)
      .run();

    await logNotificationAttempt(
      db,
      contact.id,
      usedProvider,
      nextAttemptNumber,
      "enviado",
      "ok",
      nowIso
    );

    return { sent: true, provider: usedProvider, attempts: nextAttemptNumber };
  }

  const errorSummary = sanitizeErrorText(
    errors.join(" | ") || "sin_canal_activo"
  );
  const nextRetryIso = computeExponentialBackoffIso(nextAttemptNumber, nowDate);
  const reachedMax = nextAttemptNumber >= CONFIG.reintentos.maxIntentosCorreo;
  const nextState = reachedMax ? "pendiente_revision" : "pendiente";

  await db
    .prepare(
      `UPDATE contactos
       SET aviso_estado = ?,
           aviso_intentos = ?,
           aviso_ultimo_intento_utc = ?,
           aviso_proximo_intento_utc = ?,
           aviso_ultimo_error = ?
       WHERE id = ?`
    )
    .bind(
      nextState,
      nextAttemptNumber,
      nowIso,
      reachedMax ? null : nextRetryIso,
      errorSummary,
      contact.id
    )
    .run();

  await logNotificationAttempt(
    db,
    contact.id,
    "servidor",
    nextAttemptNumber,
    nextState,
    errorSummary,
    nowIso
  );

  return {
    sent: false,
    provider: "",
    attempts: nextAttemptNumber,
    nextRetryIso: reachedMax ? null : nextRetryIso,
    error: errorSummary
  };
}

/**
 * Sincroniza un contacto individual con Google Sheets de forma idempotente (por ID)
 * sin sobrescribir jamás las columnas de gestión comercial del equipo.
 */
export async function attemptSheetsSync({
  db,
  env,
  contact,
  nowDate = new Date(),
  fetchImpl = fetch
}) {
  const nowIso = nowDate.toISOString();
  const nextAttemptNumber = Number(contact.sheets_intentos || 0) + 1;

  if (env?.SKIP_REMOTE_SHEETS || !env?.GOOGLE_APPS_SCRIPT_URL) {
    const reason = env?.SKIP_REMOTE_SHEETS
      ? "modo_prueba_sin_sheets_remoto"
      : "pendiente_autorizacion_google_apps_script";
    const nextRetryIso = computeExponentialBackoffIso(nextAttemptNumber, nowDate);

    await db
      .prepare(
        `UPDATE contactos
         SET sheets_sincronizado = 0,
             sheets_intentos = ?,
             sheets_ultimo_intento_utc = ?,
             sheets_proximo_intento_utc = ?,
             sheets_ultimo_error = ?
         WHERE id = ?`
      )
      .bind(nextAttemptNumber, nowIso, nextRetryIso, reason, contact.id)
      .run();

    return { synced: false, reason, nextRetryIso };
  }

  try {
    const rowValues = mapContactToSheetColumns(contact);
    const resp = await fetchImpl(env.GOOGLE_APPS_SCRIPT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(env.GOOGLE_WEBHOOK_SECRET
          ? { Authorization: `Bearer ${env.GOOGLE_WEBHOOK_SECRET}` }
          : {})
      },
      body: JSON.stringify({
        action: "upsert_contact",
        secret: env.GOOGLE_WEBHOOK_SECRET || "",
        spreadsheetName: CONFIG.googleSheets.nombrePlanilla,
        driveFolderName: CONFIG.googleSheets.carpetaDrive,
        sheetTabName: CONFIG.googleSheets.nombrePestana,
        headers: CONFIG.googleSheets.columnas,
        allowedStates: CONFIG.googleSheets.estadosPermitidos,
        contactId: contact.id,
        rowValues
      })
    });

    const json = await resp.json().catch(() => ({}));
    if (resp.ok && json?.ok === true) {
      await db
        .prepare(
          `UPDATE contactos
           SET sheets_sincronizado = 1,
               sheets_intentos = ?,
               sheets_ultimo_intento_utc = ?,
               sheets_proximo_intento_utc = NULL,
               sheets_sincronizado_utc = ?,
               sheets_ultimo_error = ''
           WHERE id = ?`
        )
        .bind(nextAttemptNumber, nowIso, nowIso, contact.id)
        .run();

      return { synced: true, attempts: nextAttemptNumber };
    }

    const errText = sanitizeErrorText(`sheets_http:${json?.error || resp.status}`);
    const nextRetryIso = computeExponentialBackoffIso(nextAttemptNumber, nowDate);
    await db
      .prepare(
        `UPDATE contactos
         SET sheets_sincronizado = 0,
             sheets_intentos = ?,
             sheets_ultimo_intento_utc = ?,
             sheets_proximo_intento_utc = ?,
             sheets_ultimo_error = ?
         WHERE id = ?`
      )
      .bind(nextAttemptNumber, nowIso, nextRetryIso, errText, contact.id)
      .run();

    return { synced: false, error: errText, nextRetryIso };
  } catch (err) {
    const errText = sanitizeErrorText(`sheets_red:${err?.message || "fallo"}`);
    const nextRetryIso = computeExponentialBackoffIso(nextAttemptNumber, nowDate);
    await db
      .prepare(
        `UPDATE contactos
         SET sheets_sincronizado = 0,
             sheets_intentos = ?,
             sheets_ultimo_intento_utc = ?,
             sheets_proximo_intento_utc = ?,
             sheets_ultimo_error = ?
         WHERE id = ?`
      )
      .bind(nextAttemptNumber, nowIso, nextRetryIso, errText, contact.id)
      .run();

    return { synced: false, error: errText, nextRetryIso };
  }
}

/**
 * Reconstruye por completo Google Sheets desde Cloudflare D1 (fuente primaria),
 * agregando todas las filas faltantes en orden cronológico y preservando las
 * columnas de gestión comercial ya editadas por Gonzalo y Carolina.
 */
export async function rebuildGoogleSheetsFromD1({
  db,
  env,
  nowDate = new Date(),
  fetchImpl = fetch
}) {
  const { results } = await db
    .prepare("SELECT * FROM contactos ORDER BY fecha_envio_utc ASC")
    .all();
  const contacts = results || [];

  if (!env?.GOOGLE_APPS_SCRIPT_URL) {
    return {
      ok: false,
      totalD1: contacts.length,
      error:
        "Falta configurar GOOGLE_APPS_SCRIPT_URL tras autorizar el script en la cuenta oficial mi7xciento@gmail.com."
    };
  }

  const nowIso = nowDate.toISOString();
  const rowsPayload = contacts.map((c) => ({
    contactId: c.id,
    rowValues: mapContactToSheetColumns(c)
  }));

  try {
    const resp = await fetchImpl(env.GOOGLE_APPS_SCRIPT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(env.GOOGLE_WEBHOOK_SECRET
          ? { Authorization: `Bearer ${env.GOOGLE_WEBHOOK_SECRET}` }
          : {})
      },
      body: JSON.stringify({
        action: "rebuild_from_d1",
        secret: env.GOOGLE_WEBHOOK_SECRET || "",
        spreadsheetName: CONFIG.googleSheets.nombrePlanilla,
        driveFolderName: CONFIG.googleSheets.carpetaDrive,
        sheetTabName: CONFIG.googleSheets.nombrePestana,
        headers: CONFIG.googleSheets.columnas,
        allowedStates: CONFIG.googleSheets.estadosPermitidos,
        rows: rowsPayload
      })
    });

    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || json?.ok !== true) {
      return {
        ok: false,
        totalD1: contacts.length,
        error: sanitizeErrorText(json?.error || `HTTP ${resp.status}`)
      };
    }

    for (const c of contacts) {
      await db
        .prepare(
          `UPDATE contactos
           SET sheets_sincronizado = 1,
               sheets_ultimo_intento_utc = ?,
               sheets_proximo_intento_utc = NULL,
               sheets_sincronizado_utc = ?,
               sheets_ultimo_error = ''
           WHERE id = ?`
        )
        .bind(nowIso, nowIso, c.id)
        .run();
    }

    return {
      ok: true,
      totalD1: contacts.length,
      inserted: json.inserted ?? 0,
      updated: json.updated ?? 0
    };
  } catch (err) {
    return {
      ok: false,
      totalD1: contacts.length,
      error: sanitizeErrorText(err?.message || "error_red_rebuild")
    };
  }
}

/**
 * Procesa lotes de avisos pendientes, filas no sincronizadas con Sheets y
 * purga automática de registros vencidos (> 12 meses).
 */
export async function processPendingQueue({
  db,
  env,
  originUrl = CONFIG.marca.urlProduccion,
  nowDate = new Date(),
  forceImmediate = false,
  fetchImpl = fetch
}) {
  const nowIso = nowDate.toISOString();
  const limit = CONFIG.reintentos.loteProcesamiento;

  const retention = await purgeExpiredData(db, nowDate);

  const pendingEmailsQuery = forceImmediate
    ? db
        .prepare(
          `SELECT * FROM contactos
           WHERE aviso_estado != 'enviado' AND aviso_intentos < ?
           ORDER BY fecha_envio_utc ASC LIMIT ?`
        )
        .bind(CONFIG.reintentos.maxIntentosCorreo, limit)
    : db
        .prepare(
          `SELECT * FROM contactos
           WHERE aviso_estado = 'pendiente'
             AND aviso_intentos < ?
             AND (aviso_proximo_intento_utc IS NULL OR aviso_proximo_intento_utc <= ?)
           ORDER BY fecha_envio_utc ASC LIMIT ?`
        )
        .bind(CONFIG.reintentos.maxIntentosCorreo, nowIso, limit);

  const { results: emailRows } = await pendingEmailsQuery.all();
  let emailsSent = 0;
  let emailsRetried = 0;

  for (const row of emailRows || []) {
    emailsRetried += 1;
    const res = await attemptEmailNotification({
      db,
      env,
      contact: row,
      originUrl,
      nowDate,
      fetchImpl
    });
    if (res.sent) {
      emailsSent += 1;
      // Marcar para actualizar columna "Aviso enviado" en Sheets sin pisar gestión comercial
      await db
        .prepare("UPDATE contactos SET sheets_sincronizado = 0, sheets_proximo_intento_utc = ? WHERE id = ?")
        .bind(nowIso, row.id)
        .run();
    }
  }

  const pendingSheetsQuery = forceImmediate
    ? db
        .prepare(
          `SELECT * FROM contactos
           WHERE sheets_sincronizado = 0 AND sheets_intentos < ?
           ORDER BY fecha_envio_utc ASC LIMIT ?`
        )
        .bind(CONFIG.reintentos.maxIntentosSheets, limit)
    : db
        .prepare(
          `SELECT * FROM contactos
           WHERE sheets_sincronizado = 0
             AND sheets_intentos < ?
             AND (sheets_proximo_intento_utc IS NULL OR sheets_proximo_intento_utc <= ?)
           ORDER BY fecha_envio_utc ASC LIMIT ?`
        )
        .bind(CONFIG.reintentos.maxIntentosSheets, nowIso, limit);

  const { results: sheetRows } = await pendingSheetsQuery.all();
  let sheetsSynced = 0;
  let sheetsRetried = 0;

  for (const row of sheetRows || []) {
    sheetsRetried += 1;
    const res = await attemptSheetsSync({
      db,
      env,
      contact: row,
      nowDate,
      fetchImpl
    });
    if (res.synced) {
      sheetsSynced += 1;
    }
  }

  return {
    ok: true,
    emailsRetried,
    emailsSent,
    sheetsRetried,
    sheetsSynced,
    deletedExpired: retention.deletedContacts
  };
}
