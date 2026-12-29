import { CONFIG } from "../../public/config.js";

export function formatChileTime(dateObj) {
  const parts = new Intl.DateTimeFormat("es-CL", {
    timeZone: CONFIG.marca.zonaHorariaChile,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZoneName: "shortOffset"
  }).formatToParts(dateObj);

  const map = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const offset = map.timeZoneName || CONFIG.marca.zonaHorariaChile;
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} (${offset} · ${CONFIG.marca.zonaHorariaChile})`;
}

export function computeExponentialBackoffIso(attemptNumber, nowDate = new Date()) {
  const base = CONFIG.reintentos.esperaBaseSegundos;
  const max = CONFIG.reintentos.esperaMaximaSegundos;
  const exponent = Math.max(0, Number(attemptNumber || 1) - 1);
  const delaySec = Math.min(base * Math.pow(2, exponent), max);
  return new Date(nowDate.getTime() + delaySec * 1000).toISOString();
}

export async function ensureSchema(db) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS contactos (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        payload_fingerprint TEXT NOT NULL,
        ip_hash TEXT NOT NULL,
        telefono TEXT NOT NULL,
        renta_imponible INTEGER NOT NULL,
        renta_formateada TEXT NOT NULL,
        renta_imponible_aplicada INTEGER NOT NULL,
        renta_topada INTEGER NOT NULL DEFAULT 0 CHECK (renta_topada IN (0, 1)),
        tope_imponible_clp INTEGER NOT NULL,
        siete_porciento INTEGER NOT NULL,
        siete_porciento_formateado TEXT NOT NULL,
        nombre_completo TEXT NOT NULL,
        isapre_actual TEXT NOT NULL,
        tiempo_isapre TEXT NOT NULL,
        descuento_salud_mes TEXT NOT NULL,
        pago_adicional_bolsillo TEXT NOT NULL,
        comuna_clinica_habitual TEXT NOT NULL,
        clinicas_preferencia TEXT NOT NULL DEFAULT '',
        consentimiento_aceptado INTEGER NOT NULL CHECK (consentimiento_aceptado = 1),
        consentimiento_version TEXT NOT NULL,
        consentimiento_texto TEXT NOT NULL,
        fecha_consentimiento_utc TEXT NOT NULL,
        fecha_consentimiento_chile TEXT NOT NULL,
        fecha_envio_utc TEXT NOT NULL,
        fecha_envio_chile TEXT NOT NULL,
        estado_inicial TEXT NOT NULL DEFAULT 'Nuevo',
        prioridad_inicial TEXT NOT NULL,
        aviso_estado TEXT NOT NULL DEFAULT 'pendiente',
        aviso_proveedor TEXT NOT NULL DEFAULT '',
        aviso_intentos INTEGER NOT NULL DEFAULT 0,
        aviso_ultimo_intento_utc TEXT,
        aviso_proximo_intento_utc TEXT,
        aviso_enviado_utc TEXT,
        aviso_ultimo_error TEXT NOT NULL DEFAULT '',
        sheets_sincronizado INTEGER NOT NULL DEFAULT 0 CHECK (sheets_sincronizado IN (0, 1)),
        sheets_intentos INTEGER NOT NULL DEFAULT 0,
        sheets_ultimo_intento_utc TEXT,
        sheets_proximo_intento_utc TEXT,
        sheets_sincronizado_utc TEXT,
        sheets_ultimo_error TEXT NOT NULL DEFAULT ''
      )`
    )
    .run();

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS rate_limit_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ip_hash TEXT NOT NULL,
        created_utc TEXT NOT NULL
      )`
    )
    .run();

  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS aviso_historial (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contacto_id TEXT NOT NULL,
        canal TEXT NOT NULL,
        intento INTEGER NOT NULL,
        resultado TEXT NOT NULL,
        detalle TEXT NOT NULL DEFAULT '',
        fecha_utc TEXT NOT NULL
      )`
    )
    .run();
}

/**
 * Elimina registros cuyo plazo máximo de conservación de 12 meses haya vencido
 * y limpia intentos antiguos de control de tasa.
 */
export async function purgeExpiredData(db, nowDate = new Date()) {
  const cutoffRetention = new Date(
    nowDate.getTime() - CONFIG.retencion.plazoMaximoDias * 24 * 60 * 60 * 1000
  ).toISOString();

  const cutoffRateLimits = new Date(
    nowDate.getTime() - 48 * 60 * 60 * 1000
  ).toISOString();

  await db
    .prepare(
      "DELETE FROM aviso_historial WHERE contacto_id IN (SELECT id FROM contactos WHERE fecha_consentimiento_utc <= ?)"
    )
    .bind(cutoffRetention)
    .run();

  const delContacts = await db
    .prepare("DELETE FROM contactos WHERE fecha_consentimiento_utc <= ?")
    .bind(cutoffRetention)
    .run();

  await db
    .prepare("DELETE FROM rate_limit_attempts WHERE created_utc <= ?")
    .bind(cutoffRateLimits)
    .run();

  return {
    cutoffRetention,
    deletedContacts: delContacts?.meta?.changes ?? 0
  };
}

/**
 * Convierte un registro de D1 a las 25 columnas exactas de Google Sheets (Sección 7).
 */
export function mapContactToSheetColumns(row) {
  return [
    row.id,
    row.fecha_envio_chile,
    row.fecha_envio_utc,
    row.nombre_completo,
    row.telefono,
    row.renta_formateada,
    row.siete_porciento_formateado,
    row.isapre_actual,
    row.tiempo_isapre,
    row.descuento_salud_mes,
    row.pago_adicional_bolsillo,
    row.comuna_clinica_habitual,
    row.clinicas_preferencia || "",
    row.consentimiento_aceptado ? "Sí" : "No",
    row.consentimiento_version,
    `${row.fecha_consentimiento_chile} | ${row.fecha_consentimiento_utc}`,
    row.estado_inicial || CONFIG.googleSheets.estadoInicial,
    row.prioridad_inicial || "Baja",
    "", // Ejecutivo asignado (editable por el equipo)
    "", // Primer contacto (editable por el equipo)
    "", // Último contacto (editable por el equipo)
    "", // Próxima acción (editable por el equipo)
    "", // Fecha de la próxima acción (editable por el equipo)
    "", // Notas (editable por el equipo)
    row.aviso_estado === "enviado" ? "Sí" : "Pendiente"
  ];
}

/**
 * Reconciliador puro e idempotente de filas de Google Sheets desde D1:
 * - Si el ID no existe en la planilla, agrega la fila con las 25 columnas en orden.
 * - Si el ID ya existe, actualiza datos del sistema (ej. columna 25 "Aviso enviado")
 *   SIN duplicar la fila y SIN sobrescribir jamás las columnas de gestión comercial
 *   editadas por Gonzalo y Carolina (columnas 17 a 24, índices 0-based 16 a 23:
 *   Estado, Prioridad, Ejecutivo asignado, Primer contacto, Último contacto,
 *   Próxima acción, Fecha de la próxima acción, Notas).
 */
export function reconcileSheetRowsFromD1(existingSheetRows, d1Contacts) {
  const resultRows = existingSheetRows.map((r) => [...r]);
  const indexById = new Map();

  for (let i = 0; i < resultRows.length; i += 1) {
    const id = String(resultRows[i][0] ?? "").trim();
    if (id && !indexById.has(id)) {
      indexById.set(id, i);
    }
  }

  let inserted = 0;
  let updated = 0;

  for (const contact of d1Contacts) {
    const freshCols = mapContactToSheetColumns(contact);
    const id = String(contact.id).trim();
    if (!indexById.has(id)) {
      indexById.set(id, resultRows.length);
      resultRows.push(freshCols);
      inserted += 1;
    } else {
      const idx = indexById.get(id);
      const current = resultRows[idx];
      // Actualizar columnas inmutables del contacto (0..15) y Aviso enviado (24),
      // preservando intactas las columnas de gestión del equipo (16..23)
      const merged = [...freshCols];
      for (let col = 16; col <= 23; col += 1) {
        if (current[col] !== undefined && current[col] !== null && current[col] !== "") {
          merged[col] = current[col];
        } else if (col === 16 && current[col]) {
          merged[col] = current[col];
        } else if (col === 17 && current[col]) {
          merged[col] = current[col];
        } else if (col >= 18) {
          merged[col] = current[col] ?? "";
        }
      }
      // Si Estado (16) o Prioridad (17) ya tenían un valor en la fila existente, conservarlo siempre
      if (current[16] !== undefined && String(current[16]).trim() !== "") {
        merged[16] = current[16];
      }
      if (current[17] !== undefined && String(current[17]).trim() !== "") {
        merged[17] = current[17];
      }
      resultRows[idx] = merged;
      updated += 1;
    }
  }

  return {
    headers: [...CONFIG.googleSheets.columnas],
    rows: resultRows,
    inserted,
    updated
  };
}
