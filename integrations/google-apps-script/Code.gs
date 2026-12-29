/**
 * GOOGLE APPS SCRIPT OFICIAL — MI 7% (Cuenta: mi7xciento@gmail.com)
 *
 * Propósito:
 * 1. Crear y mantener la planilla privada de gestión comercial en Google Drive / Google Sheets
 *    bajo la cuenta oficial mi7xciento@gmail.com, con acceso restringido únicamente a Gonzalo y Carolina.
 * 2. Recibir desde Cloudflare Pages / Cron Worker las sincronizaciones idempotentes (por ID) y
 *    reconstrucciones completas desde D1, SIN duplicar filas y SIN sobrescribir jamás las
 *    columnas de gestión comercial editadas por el equipo (columnas 17 a 24).
 * 3. Despachar avisos de correo desde el servidor hacia mi7xciento@gmail.com etiquetados para trazabilidad.
 * 4. Ejecutar diariamente la eliminación automática a los 12 meses tanto en Google Sheets como
 *    en las copias de correo en Gmail para cumplir estrictamente el plazo de conservación.
 *
 * SEGURIDAD:
 * - Ningún secreto va escrito en este código.
 * - Configurar en "Configuración del proyecto -> Propiedades de secuencia de comandos":
 *   1) GOOGLE_WEBHOOK_SECRET : (valor entregado por canal privado, idéntico al secreto en Cloudflare)
 *   2) EQUIPO_EDITORES_EMAILS: correos de Gonzalo y Carolina separados por coma (opcional al inicializar)
 */

const SHEET_CONFIG = {
  carpetaDrive: "Mi 7% - Gestión Comercial",
  nombrePlanilla: "Mi 7% - Contactos y Gestión Comercial",
  nombrePestana: "Contactos",
  correoOficial: "mi7xciento@gmail.com",
  etiquetaGmailAvisos: "Mi7Porciento-Avisos",
  plazoRetencionDias: 365,
  estadosPermitidos: [
    "Nuevo",
    "Contactado",
    "En revisión",
    "Cotización enviada",
    "Cerrado ganado",
    "Cerrado perdido",
    "Descartado"
  ],
  columnas: [
    "ID",
    "Fecha y hora (Chile)",
    "Fecha y hora (UTC)",
    "Nombre completo",
    "Teléfono",
    "Renta declarada",
    "7% calculado",
    "Isapre actual",
    "Tiempo en la isapre",
    "Descuento por salud al mes",
    "Pago adicional de bolsillo",
    "Comuna y clínica",
    "Clínicas de preferencia",
    "Consentimiento",
    "Versión del consentimiento",
    "Hora del consentimiento",
    "Estado",
    "Prioridad",
    "Ejecutivo asignado",
    "Primer contacto",
    "Último contacto",
    "Próxima acción",
    "Fecha de la próxima acción",
    "Notas",
    "Aviso enviado"
  ]
};

/**
 * Paso 1 (ejecutar una sola vez desde el editor en script.google.com logueado como mi7xciento@gmail.com):
 * Crea la carpeta privada en Drive, la planilla con las 25 columnas exactas, la validación de estados,
 * restringe el acceso y deja instalado el trigger diario de eliminación a 12 meses.
 */
function inicializarPlanillaYTriggers() {
  const spreadsheet = obtenerOCrearPlanillaPrivada_();
  aplicarPermisosRestringidos_(spreadsheet);
  instalarTriggerRetencion12Meses();
  Logger.log("Planilla lista: " + spreadsheet.getUrl());
}

function obtenerOCrearPlanillaPrivada_() {
  const props = PropertiesService.getScriptProperties();
  const savedId = props.getProperty("SPREADSHEET_ID");
  let ss = null;

  if (savedId) {
    try {
      ss = SpreadsheetApp.openById(savedId);
    } catch (_e) {
      ss = null;
    }
  }

  if (!ss) {
    let folder = null;
    const folders = DriveApp.getFoldersByName(SHEET_CONFIG.carpetaDrive);
    if (folders.hasNext()) {
      folder = folders.next();
    } else {
      folder = DriveApp.createFolder(SHEET_CONFIG.carpetaDrive);
      folder.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
    }

    const files = folder.getFilesByName(SHEET_CONFIG.nombrePlanilla);
    if (files.hasNext()) {
      ss = SpreadsheetApp.open(files.next());
    } else {
      ss = SpreadsheetApp.create(SHEET_CONFIG.nombrePlanilla);
      const file = DriveApp.getFileById(ss.getId());
      file.moveTo(folder);
      file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
    }
    props.setProperty("SPREADSHEET_ID", ss.getId());
  }

  let sheet = ss.getSheetByName(SHEET_CONFIG.nombrePestana);
  if (!sheet) {
    sheet = ss.getSheets()[0];
    sheet.setName(SHEET_CONFIG.nombrePestana);
  }

  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, SHEET_CONFIG.columnas.length).setValues([SHEET_CONFIG.columnas]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, SHEET_CONFIG.columnas.length).setFontWeight("bold");
  }

  // Validación desplegable en columna 17 (Estado)
  const estadoRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(SHEET_CONFIG.estadosPermitidos, true)
    .setAllowInvalid(false)
    .build();
  sheet.getRange(2, 17, 1000, 1).setDataValidation(estadoRule);

  return ss;
}

function aplicarPermisosRestringidos_(ss) {
  const file = DriveApp.getFileById(ss.getId());
  file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);

  const props = PropertiesService.getScriptProperties();
  const rawEditors = props.getProperty("EQUIPO_EDITORES_EMAILS") || "";
  const emails = rawEditors
    .split(",")
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s.indexOf("@") > 0; });

  for (var i = 0; i < emails.length; i++) {
    ss.addEditor(emails[i]);
  }
}

function verificarSecretoTiempoConstante_(recibido, esperado) {
  if (!recibido || !esperado || typeof recibido !== "string" || typeof esperado !== "string") {
    return false;
  }
  const d1 = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, recibido);
  const d2 = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, esperado);
  var diff = recibido.length ^ esperado.length;
  for (var i = 0; i < d1.length; i++) {
    diff |= d1[i] ^ d2[i];
  }
  return diff === 0;
}

function responderJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Webhook autenticado invocado por Cloudflare Pages Functions y Cron Worker.
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return responderJson_({ ok: false, error: "Solicitud vacía" });
    }
    const payload = JSON.parse(e.postData.contents);
    const expectedSecret = PropertiesService.getScriptProperties().getProperty("GOOGLE_WEBHOOK_SECRET");
    if (!verificarSecretoTiempoConstante_(String(payload.secret || ""), String(expectedSecret || ""))) {
      return responderJson_({ ok: false, error: "No autorizado" });
    }

    const action = String(payload.action || "");

    if (action === "send_email") {
      enviarAvisoGmail_(payload);
      return responderJson_({ ok: true, emailSent: true });
    }

    const lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      const ss = obtenerOCrearPlanillaPrivada_();
      const sheet = ss.getSheetByName(SHEET_CONFIG.nombrePestana);

      if (action === "upsert_contact") {
        const res = upsertFilaSinSobrescribirGestion_(sheet, payload.rowValues);
        return responderJson_({ ok: true, inserted: res.inserted, updated: res.updated });
      }

      if (action === "rebuild_from_d1") {
        var inserted = 0;
        var updated = 0;
        const rows = payload.rows || [];
        for (var i = 0; i < rows.length; i++) {
          const r = upsertFilaSinSobrescribirGestion_(sheet, rows[i].rowValues);
          inserted += r.inserted;
          updated += r.updated;
        }
        return responderJson_({ ok: true, inserted: inserted, updated: updated });
      }
    } finally {
      lock.releaseLock();
    }

    return responderJson_({ ok: false, error: "Acción desconocida" });
  } catch (err) {
    return responderJson_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/**
 * Inserta o actualiza por ID (columna 1) SIN duplicar filas y SIN sobrescribir jamás
 * las columnas de gestión comercial (columnas 17..24, índices 0-based 16..23:
 * Estado, Prioridad, Ejecutivo asignado, Primer contacto, Último contacto,
 * Próxima acción, Fecha de la próxima acción, Notas).
 */
function upsertFilaSinSobrescribirGestion_(sheet, rowValues) {
  if (!Array.isArray(rowValues) || rowValues.length < 25) {
    throw new Error("La fila debe contener exactamente las 25 columnas definidas.");
  }
  const targetId = String(rowValues[0] || "").trim();
  if (!targetId) {
    throw new Error("Falta ID de contacto.");
  }

  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    sheet.appendRow(rowValues.slice(0, 25));
    return { inserted: 1, updated: 0 };
  }

  const idRange = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  var foundRowIndex = -1;
  for (var i = 0; i < idRange.length; i++) {
    if (String(idRange[i][0] || "").trim() === targetId) {
      foundRowIndex = i + 2; // fila 1-based en Sheets
      break;
    }
  }

  if (foundRowIndex === -1) {
    sheet.appendRow(rowValues.slice(0, 25));
    return { inserted: 1, updated: 0 };
  }

  // Fila existente: leer valores actuales para preservar intactas columnas 17..24 (índices 16..23)
  const existing = sheet.getRange(foundRowIndex, 1, 1, 25).getValues()[0];
  const merged = rowValues.slice(0, 25);
  for (var colIdx = 16; colIdx <= 23; colIdx++) {
    if (colIdx === 16 || colIdx === 17) {
      if (existing[colIdx] !== "" && existing[colIdx] !== null && existing[colIdx] !== undefined) {
        merged[colIdx] = existing[colIdx];
      }
    } else {
      merged[colIdx] = existing[colIdx];
    }
  }

  sheet.getRange(foundRowIndex, 1, 1, 25).setValues([merged]);
  return { inserted: 0, updated: 1 };
}

function enviarAvisoGmail_(payload) {
  const destinatario = SHEET_CONFIG.correoOficial;
  GmailApp.sendEmail(destinatario, String(payload.subject || "Nuevo contacto Mi 7%"), String(payload.text || ""));
  let label = GmailApp.getUserLabelByName(SHEET_CONFIG.etiquetaGmailAvisos);
  if (!label) {
    label = GmailApp.createLabel(SHEET_CONFIG.etiquetaGmailAvisos);
  }
  const threads = GmailApp.search('subject:"' + String(payload.subject || "").replace(/"/g, "") + '" newer_than:1d', 0, 5);
  for (var i = 0; i < threads.length; i++) {
    threads[i].addLabel(label);
  }
}

/**
 * Instala el trigger diario automático para eliminar a los 12 meses los registros en
 * Google Sheets y las copias de correo en el buzón Gmail de mi7xciento@gmail.com.
 */
function instalarTriggerRetencion12Meses() {
  const triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "purgarDatosVencidos12Meses") {
      return;
    }
  }
  ScriptApp.newTrigger("purgarDatosVencidos12Meses")
    .timeBased()
    .everyDays(1)
    .atHour(3)
    .create();
}

function purgarDatosVencidos12Meses() {
  const cutoffMs = Date.now() - SHEET_CONFIG.plazoRetencionDias * 24 * 60 * 60 * 1000;

  // 1. Eliminar filas vencidas (> 12 meses) en Google Sheets
  const ss = obtenerOCrearPlanillaPrivada_();
  const sheet = ss.getSheetByName(SHEET_CONFIG.nombrePestana);
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    const data = sheet.getRange(2, 1, lastRow - 1, 3).getValues();
    for (var i = data.length - 1; i >= 0; i--) {
      const fechaUtcStr = String(data[i][2] || "").trim();
      const parsed = Date.parse(fechaUtcStr);
      if (!isNaN(parsed) && parsed <= cutoffMs) {
        sheet.deleteRow(i + 2);
      }
    }
  }

  // 2. Eliminar copias de correos de aviso en Gmail con antigüedad >= 12 meses
  const query = "label:" + SHEET_CONFIG.etiquetaGmailAvisos + " older_than:" + SHEET_CONFIG.plazoRetencionDias + "d";
  const oldThreads = GmailApp.search(query, 0, 100);
  for (var j = 0; j < oldThreads.length; j++) {
    oldThreads[j].moveToTrash();
  }
}
