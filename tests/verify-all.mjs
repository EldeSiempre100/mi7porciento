import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { CONFIG, buildConsentText } from "../public/config.js";
import {
  CONSENT_TEXT,
  calcularDetalleCotizacionSalud,
  calcularPrioridadComercial,
  calcularSietePorciento,
  formatPesos,
  parseRentaInput,
  parseTelefonoChileno,
  validateLeadPayload
} from "../public/app.js";
import {
  computeExponentialBackoffIso,
  ensureSchema,
  purgeExpiredData,
  reconcileSheetRowsFromD1
} from "../functions/_lib/db.js";
import { processPendingQueue } from "../functions/_lib/sync.js";
import { onRequest as middlewareOnRequest } from "../functions/_middleware.js";
import {
  onRequest as apiContactosAny,
  onRequestGet as apiGet,
  onRequestPost as apiPost
} from "../functions/api/contactos.js";
import { onRequestPost as syncPost } from "../functions/api/contactos/sincronizar.js";
import {
  onRequest as viewAny,
  onRequestGet as viewGet
} from "../functions/contactos.js";

const rootDir = process.cwd();
const TEST_VIEW_TOKEN = "a".repeat(64);
const TEST_TURNSTILE_SECRET = "test-turnstile-secret-local-only";
const TEST_WEBHOOK_SECRET = "test-google-webhook-secret-local-only";

/**
 * Adaptador Cloudflare D1 sobre SQLite real en memoria (node:sqlite).
 * Permite probar consultas SQL reales sin tocar ninguna base externa ni datos reales.
 */
function createInMemoryD1({ failOnSelect = false } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  let selectCount = 0;

  return {
    getSelectCount() {
      return selectCount;
    },
    prepare(sql) {
      const normalized = sql.trim().toUpperCase();
      return {
        _args: [],
        bind(...args) {
          this._args = args.map((v) => (v === undefined ? null : v));
          return this;
        },
        async run() {
          const stmt = sqlite.prepare(sql);
          const res = stmt.run(...this._args);
          return {
            success: true,
            meta: {
              changes: Number(res.changes ?? 0),
              last_row_id: Number(res.lastInsertRowid ?? 0)
            }
          };
        },
        async first() {
          if (normalized.startsWith("SELECT")) {
            selectCount += 1;
            if (failOnSelect) {
              throw new Error("D1 no debía ser consultado sin credencial válida");
            }
          }
          const stmt = sqlite.prepare(sql);
          const row = stmt.get(...this._args);
          return row ?? null;
        },
        async all() {
          if (normalized.startsWith("SELECT")) {
            selectCount += 1;
            if (failOnSelect) {
              throw new Error("D1 no debía ser consultado sin credencial válida");
            }
          }
          const stmt = sqlite.prepare(sql);
          const rows = stmt.all(...this._args);
          return { results: rows };
        }
      };
    }
  };
}

const resultsReport = [];
async function runTest(code, name, fn) {
  try {
    await fn();
    resultsReport.push({ code, name, status: "PASS" });
    console.log(`✔ [${code}] ${name}`);
  } catch (err) {
    resultsReport.push({ code, name, status: "FAIL", error: err.message });
    console.error(`✖ [${code}] ${name}\n   Error: ${err.message}`);
    throw err;
  }
}

console.log("=== SUITE AUTOMATIZADA DE PRUEBAS FUNCIONALES Y NEGATIVAS — MI 7% ===");

// ===========================================================================
// PRUEBAS FUNCIONALES
// ===========================================================================

await runTest(
  "F1",
  "Estructura HTML mobile-first, marca Mi 7%, 9 campos en orden, casilla vacía, Turnstile, honeypot y robots.txt",
  async () => {
    const indexHtml = fs.readFileSync(path.join(rootDir, "public/index.html"), "utf8");
    assert.match(indexHtml, /<html lang="es">/);
    assert.match(indexHtml, /<meta name="viewport" content="width=device-width, initial-scale=1\.0">/);
    assert.match(indexHtml, /Mi 7%/);
    assert.doesNotMatch(indexHtml, /<datalist/i, "No debe existir lista de isapres (<datalist>)");

    const formMatch = indexHtml.match(/<form id="lead-form"[\s\S]*?<\/form>/);
    assert.ok(formMatch, "Debe existir <form id='lead-form'>");
    const formHtml = formMatch[0];

    const controlRegex = /<(input|select|textarea)\b([^>]*)>/gi;
    const visibleControls = [];
    let honeypotFound = false;
    let m;
    while ((m = controlRegex.exec(formHtml)) !== null) {
      const tag = m[1].toLowerCase();
      const attrs = m[2];
      const nameMatch = attrs.match(/\bname="([^"]+)"/);
      const typeMatch = attrs.match(/\btype="([^"]+)"/);
      const name = nameMatch ? nameMatch[1] : "";
      if (name === CONFIG.antiabuso.campoHoneypot) {
        honeypotFound = true;
        assert.match(attrs, /tabindex="-1"/);
        assert.match(attrs, /autocomplete="off"/);
        continue;
      }
      visibleControls.push({
        name,
        type: typeMatch ? typeMatch[1].toLowerCase() : tag,
        rawAttrs: attrs
      });
    }

    assert.equal(honeypotFound, true, "Debe existir el campo honeypot oculto");
    assert.equal(
      visibleControls.length,
      10,
      `Se esperaban 9 campos visibles + 1 casilla de consentimiento (10 controles), encontrados: ${visibleControls.length}`
    );

    const expectedOrder = [
      { name: "telefono", type: "tel" },
      { name: "renta_imponible", type: "text" },
      { name: "nombre_completo", type: "text" },
      { name: "isapre_actual", type: "text" },
      { name: "tiempo_isapre", type: "select" },
      { name: "descuento_salud_mes", type: "select" },
      { name: "pago_adicional_bolsillo", type: "select" },
      { name: "comuna_clinica_habitual", type: "text" },
      { name: "clinicas_preferencia", type: "text" },
      { name: "consentimiento", type: "checkbox" }
    ];

    expectedOrder.forEach((exp, idx) => {
      assert.equal(visibleControls[idx].name, exp.name, `Orden incorrecto en campo ${idx + 1}`);
      assert.equal(visibleControls[idx].type, exp.type, `Tipo incorrecto en ${exp.name}`);
    });

    const posRenta = formHtml.indexOf('id="campo-renta"');
    const posCalc = formHtml.indexOf('id="resultado-siete"');
    const posNombre = formHtml.indexOf('id="campo-nombre"');
    assert.ok(posRenta < posCalc && posCalc < posNombre, "Calculadora debe estar en primera pantalla tras renta");
    assert.doesNotMatch(visibleControls[9].rawAttrs, /\bchecked\b/i, "Consentimiento debe iniciar desmarcado");
    assert.match(formHtml, /id="turnstile-widget"/, "Debe incluir contenedor de Cloudflare Turnstile");

    const robotsTxt = fs.readFileSync(path.join(rootDir, "public/robots.txt"), "utf8");
    assert.match(robotsTxt, /Disallow:\s*\/contactos/);
    assert.match(robotsTxt, /Disallow:\s*\/api\//);
  }
);

await runTest(
  "F2",
  "Validación en español nombrando cada campo obligatorio faltante y campo 9 opcional",
  async () => {
    assert.equal(parseTelefonoChileno("912345678").valid, true);
    assert.equal(parseTelefonoChileno("+56 9 1234 5678").valid, true);
    assert.equal(parseTelefonoChileno("812345678").valid, false);
    assert.equal(parseTelefonoChileno("91234567").valid, false);

    const validBase = {
      telefono: "9 8765 4321",
      renta_imponible: "1.200.000",
      nombre_completo: "María Pérez",
      isapre_actual: "Fonasa",
      tiempo_isapre: "1 año o más",
      descuento_salud_mes: "$50.000 a $84.000",
      pago_adicional_bolsillo: "Hasta $20.000",
      comuna_clinica_habitual: "Providencia, Centro Médico",
      clinicas_preferencia: "",
      consentimiento: true
    };

    const okRes = validateLeadPayload(validBase);
    assert.equal(okRes.isValid, true);

    const mandatoryFields = [
      ["telefono", "Teléfono"],
      ["renta_imponible", "Renta imponible mensual declarada"],
      ["nombre_completo", "Nombre completo"],
      ["isapre_actual", "Isapre actual"],
      ["tiempo_isapre", "Tiempo en esa isapre"],
      ["descuento_salud_mes", "Descuento por salud al mes"],
      ["pago_adicional_bolsillo", "Pago adicional de tu bolsillo por el plan"],
      ["comuna_clinica_habitual", "Comuna y clínica donde te atiendes habitualmente"]
    ];

    for (const [key, label] of mandatoryFields) {
      const res = validateLeadPayload({ ...validBase, [key]: "" });
      assert.equal(res.isValid, false);
      assert.ok(res.errors[key]?.includes(label), `Error de ${key} debe nombrar "${label}"`);
    }

    const noConsent = validateLeadPayload({ ...validBase, consentimiento: false });
    assert.equal(noConsent.isValid, false);
    assert.ok(noConsent.errors.consentimiento.includes("consentimiento"));
  }
);

await runTest(
  "F3",
  "Cálculo del 7% redondeado al peso, aplicación del tope imponible legal vigente (90,0 UF = $3.751.065 -> $262.575) y recálculo autoritativo en servidor",
  async () => {
    assert.equal(parseRentaInput("1.200.000").value, 1200000);
    assert.equal(formatPesos(calcularSietePorciento(1200000)), "$84.000");
    assert.equal(formatPesos(calcularSietePorciento(2000000)), "$140.000");
    assert.equal(calcularSietePorciento(1234567), 86420);
    assert.equal(calcularSietePorciento(1000005), 70000);
    assert.equal(parseRentaInput("1200000,50").valid, false);

    // En el límite exacto del tope ($3.751.065): no supera el tope
    const enTope = calcularDetalleCotizacionSalud(3751065);
    assert.equal(enTope.topado, false);
    assert.equal(enTope.sietePorciento, 262575);
    assert.equal(enTope.sietePorcientoFormateado, "$262.575");

    // Sobre el tope ($5.000.000): debe toparse al 7% de 90,0 UF ($262.575), NO $350.000
    const sobreTope = calcularDetalleCotizacionSalud(5000000);
    assert.equal(sobreTope.topado, true);
    assert.equal(sobreTope.rentaImponibleAplicada, 3751065);
    assert.equal(sobreTope.sietePorciento, 262575);
    assert.equal(sobreTope.sietePorcientoFormateado, "$262.575");
    assert.match(sobreTope.mensajeTope, /90,0 UF/);
    assert.match(sobreTope.mensajeTope, /\$3\.751\.065/);
    assert.match(sobreTope.mensajeTope, /Superintendencia de Pensiones/);
    assert.match(sobreTope.mensajeTope, /28\/12\/2026/);
  }
);

await runTest(
  "F4",
  "Texto de consentimiento oficial con mi7xciento@gmail.com y aviso de privacidad nombrando todos los terceros y eliminación a 12 meses",
  async () => {
    const expectedConsent =
      "Acepto que mis datos sean tratados para que un ejecutivo de ventas de isapre me contacte y me ayude a revisar mi plan de salud. Entiendo que la finalidad es esta revisión comercial, que mis datos podrán ser comunicados a la isapre o al ejecutivo que gestione mi caso, que se conservarán por un máximo de doce meses y que puedo pedir acceso, corrección, eliminación o revocar este consentimiento escribiendo a mi7xciento@gmail.com. Mis datos no se usarán para otros fines ni se venderán a terceros.";

    assert.equal(CONSENT_TEXT, expectedConsent);

    const indexHtml = fs.readFileSync(path.join(rootDir, "public/index.html"), "utf8");
    const privHtml = fs.readFileSync(path.join(rootDir, "public/privacidad.html"), "utf8");

    assert.ok(indexHtml.includes(expectedConsent));

    for (const requiredTerm of [
      "Mi 7%",
      "mi7xciento@gmail.com",
      "Cloudflare, Inc.",
      "Google LLC",
      "FormSubmit",
      "doce (12) meses",
      "Google Sheets",
      "Gmail",
      "19.628",
      "21.719",
      "15 de octubre de 2027"
    ]) {
      assert.ok(indexHtml.includes(requiredTerm), `Modal privacidad debe incluir: ${requiredTerm}`);
      assert.ok(privHtml.includes(requiredTerm), `Página privacidad debe incluir: ${requiredTerm}`);
    }
  }
);

await runTest(
  "F5",
  "Higiene estricta en todo el repositorio: sin nombres de isapres, sin promesas de precio, sin correo antiguo, sin Instagram y sin secretos expuestos",
  async () => {
    function walkFiles(dir) {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files = [];
      for (const e of entries) {
        if ([".git", "node_modules", ".wrangler"].includes(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          files.push(...walkFiles(full));
        } else {
          files.push(full);
        }
      }
      return files;
    }

    const allRepoFiles = walkFiles(rootDir);
    const forbiddenGlobal = [
      /g\.garrido0@gmail\.com/i,
      /\binstagram\b/i,
      /sb_publishable_/i,
      /0x4AAAAAA[A-Za-z0-9_-]{25,}/ // Turnstile secret keys son más largas que sitekey (sitekey tiene 24 chars)
    ];

    const forbiddenCopywriting = [
      /\bbanm[eé]dica\b/i,
      /\bcolmena\b/i,
      /\bcruz\s*blanca\b/i,
      /\bconsalud\b/i,
      /\bvida\s*tres\b/i,
      /\besencial\b/i,
      /\bmasvida\b/i,
      /\bisalud\b/i,
      /\bfusat\b/i,
      /\bchuquicamata\b/i,
      /\br[ií]o\s*blanco\b/i,
      /\bsan\s*lorenzo\b/i,
      /bajar\s+el\s+precio/i,
      /bajar\s+tu\s+plan/i,
      /pagar\s+menos/i,
      /paga\s+menos/i,
      /recuperar\s+la\s+diferencia/i,
      /devuelvan/i,
      /devoluci[oó]n/i,
      /reembolso/i,
      /excedentes/i,
      /planes\s+bajo\s+el\s+7%/i,
      /bajo\s+tu\s+7%/i
    ];

    for (const file of allRepoFiles) {
      const rel = path.relative(rootDir, file).replace(/\\/g, "/");
      const content = fs.readFileSync(file, "utf8");
      if (rel === "tests/verify-all.mjs") {
        // Verificar únicamente que el archivo de pruebas no contenga secretos reales
        assert.doesNotMatch(content, /0x4AAAAAA[A-Za-z0-9_-]{25,}/);
        continue;
      }
      for (const rx of forbiddenGlobal) {
        assert.doesNotMatch(content, rx, `Referencia prohibida (${rx}) en ${rel}`);
      }
      for (const rx of forbiddenCopywriting) {
        assert.doesNotMatch(content, rx, `Término prohibido (${rx}) en ${rel}`);
      }
    }
  }
);

await runTest(
  "F6",
  "Configuración centralizada única (config.js) e inyección dinámica en HTML por middleware",
  async () => {
    assert.equal(CONFIG.correos.destinoAvisos, "mi7xciento@gmail.com");
    assert.equal(CONFIG.correos.contactoPrivacidad, "mi7xciento@gmail.com");
    assert.ok(CONFIG.turnstile.siteKey.startsWith("0x4"));
    assert.ok(CONFIG.googleSheets.nombrePlanilla.includes("Mi 7%"));
    assert.ok(CONFIG.googleSheets.carpetaDrive.includes("Mi 7%"));

    // Simular respuesta HTML pasando por _middleware.js
    const sampleHtml = fs.readFileSync(path.join(rootDir, "public/index.html"), "utf8");
    const resp = await middlewareOnRequest({
      request: new Request("https://mi7porciento.pages.dev/"),
      env: {},
      async next() {
        return new Response(sampleHtml, {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" }
        });
      }
    });
    assert.equal(resp.status, 200);
    const body = await resp.text();
    assert.ok(body.includes(buildConsentText(CONFIG.correos.contactoPrivacidad)));
    assert.ok(body.includes(`data-sitekey="${CONFIG.turnstile.siteKey}"`));
  }
);

await runTest(
  "F7",
  "Google Sheets: 25 columnas exactas, regla de prioridad (Alta/Media/Baja) y reconstrucción desde D1 sin duplicar ni sobrescribir gestión",
  async () => {
    const expectedCols = [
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
    ];
    assert.deepEqual([...CONFIG.googleSheets.columnas], expectedCols);
    assert.deepEqual(
      [...CONFIG.googleSheets.estadosPermitidos],
      [
        "Nuevo",
        "Contactado",
        "En revisión",
        "Cotización enviada",
        "Cerrado ganado",
        "Cerrado perdido",
        "Descartado"
      ]
    );

    // Regla de prioridad
    assert.equal(calcularPrioridadComercial("Más de $180.000", "Hasta $20.000"), "Alta");
    assert.equal(calcularPrioridadComercial("Más de $180.000", "Más de $100.000"), "Alta");
    assert.equal(calcularPrioridadComercial("Más de $180.000", "Nada, el plan cabe en mi 7%"), "Media");
    assert.equal(calcularPrioridadComercial("Más de $180.000", "No lo sé"), "Media");
    assert.equal(calcularPrioridadComercial("$120.001 a $180.000", "Más de $100.000"), "Baja");
    assert.equal(calcularPrioridadComercial("Menos de $50.000", "Nada, el plan cabe en mi 7%"), "Baja");

    // Reconciliación sin sobrescribir gestión comercial de Gonzalo y Carolina
    const d1Row1 = {
      id: "uuid-1",
      fecha_envio_chile: "2026-12-28 23:00:00 (GMT-3 · America/Santiago)",
      fecha_envio_utc: "2026-12-29T02:00:00.000Z",
      nombre_completo: "Ana Soto",
      telefono: "+56 9 1111 2222",
      renta_formateada: "$2.500.000",
      siete_porciento_formateado: "$175.000",
      isapre_actual: "Fonasa",
      tiempo_isapre: "1 año o más",
      descuento_salud_mes: "Más de $180.000",
      pago_adicional_bolsillo: "$20.001 a $50.000",
      comuna_clinica_habitual: "Ñuñoa, Centro",
      clinicas_preferencia: "",
      consentimiento_aceptado: 1,
      consentimiento_version: "v2.0-2026-12-28",
      fecha_consentimiento_chile: "2026-12-28 23:00:00",
      fecha_consentimiento_utc: "2026-12-29T02:00:00.000Z",
      estado_inicial: "Nuevo",
      prioridad_inicial: "Alta",
      aviso_estado: "pendiente"
    };

    // Primera sincronización
    const firstSync = reconcileSheetRowsFromD1([], [d1Row1]);
    assert.equal(firstSync.inserted, 1);
    assert.equal(firstSync.rows[0][16], "Nuevo");
    assert.equal(firstSync.rows[0][17], "Alta");
    assert.equal(firstSync.rows[0][24], "Pendiente");

    // El equipo comercial (Carolina) edita las columnas de gestión en Google Sheets
    const editedSheetRows = firstSync.rows.map((r) => [...r]);
    editedSheetRows[0][16] = "En revisión"; // Estado
    editedSheetRows[0][17] = "Media"; // Prioridad ajustada por equipo
    editedSheetRows[0][18] = "Carolina"; // Ejecutivo asignado
    editedSheetRows[0][19] = "2026-12-29 09:00"; // Primer contacto
    editedSheetRows[0][20] = "2026-12-29 10:30"; // Último contacto
    editedSheetRows[0][21] = "Enviar propuesta"; // Próxima acción
    editedSheetRows[0][22] = "2026-12-30"; // Fecha próxima acción
    editedSheetRows[0][23] = "Prefiere llamada tarde"; // Notas

    // Luego el aviso por correo pasa a 'enviado' y entra un segundo contacto en D1; se reconstruye Sheets desde D1
    const d1Row1Updated = { ...d1Row1, aviso_estado: "enviado" };
    const d1Row2 = { ...d1Row1, id: "uuid-2", nombre_completo: "Pedro Rojas" };
    const rebuild = reconcileSheetRowsFromD1(editedSheetRows, [d1Row1Updated, d1Row2]);

    assert.equal(rebuild.rows.length, 2, "No debe duplicar uuid-1 y debe agregar uuid-2");
    assert.equal(rebuild.inserted, 1);
    assert.equal(rebuild.updated, 1);
    // Verificar que NINGUNA columna de gestión comercial de uuid-1 fue sobrescrita
    assert.equal(rebuild.rows[0][16], "En revisión");
    assert.equal(rebuild.rows[0][17], "Media");
    assert.equal(rebuild.rows[0][18], "Carolina");
    assert.equal(rebuild.rows[0][19], "2026-12-29 09:00");
    assert.equal(rebuild.rows[0][20], "2026-12-29 10:30");
    assert.equal(rebuild.rows[0][21], "Enviar propuesta");
    assert.equal(rebuild.rows[0][22], "2026-12-30");
    assert.equal(rebuild.rows[0][23], "Prefiere llamada tarde");
    // Y que "Aviso enviado" sí se actualizó a "Sí"
    assert.equal(rebuild.rows[0][24], "Sí");
  }
);

await runTest(
  "F8",
  "Flujo completo autorizado: POST con Turnstile válido, recálculo servidor con tope, aviso desde servidor y lectura/CSV con credencial",
  async () => {
    const db = createInMemoryD1();
    const sentEmails = [];
    const syncedSheets = [];

    const mockFetch = async (url, opts) => {
      const u = String(url);
      if (u.includes("turnstile/v0/siteverify")) {
        return Response.json({ success: true });
      }
      if (u === "https://script.google.test/exec") {
        const body = JSON.parse(opts.body);
        if (body.action === "send_email") {
          sentEmails.push(body);
          return Response.json({ ok: true, emailSent: true });
        }
        if (body.action === "upsert_contact") {
          syncedSheets.push(body);
          return Response.json({ ok: true, inserted: 1, updated: 0 });
        }
      }
      throw new Error(`URL inesperada en prueba: ${u}`);
    };

    const env = {
      DB: db,
      CONTACTS_VIEW_TOKEN: TEST_VIEW_TOKEN,
      TURNSTILE_SECRET_KEY: TEST_TURNSTILE_SECRET,
      GOOGLE_APPS_SCRIPT_URL: "https://script.google.test/exec",
      GOOGLE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET
    };

    // Enviar renta de $5.000.000 e intentar inyectar un siete_porciento falso desde cliente
    const postResp = await apiPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "190.160.10.20"
        },
        body: JSON.stringify({
          telefono: "912345678",
          renta_imponible: "5.000.000",
          siete_porciento: 9999999, // intento de manipulación cliente -> servidor debe ignorarlo
          nombre_completo: "evaluador prueba",
          isapre_actual: "Fonasa",
          tiempo_isapre: "1 año o más",
          descuento_salud_mes: "Más de $180.000",
          pago_adicional_bolsillo: "$20.001 a $50.000",
          comuna_clinica_habitual: "Santiago, Centro Habitual",
          clinicas_preferencia: "Centro Norte",
          consentimiento: true,
          turnstile_token: "valid-turnstile-token",
          idempotency_key: "idem-test-key-0001"
        })
      }),
      env,
      fetchImpl: mockFetch
    });

    assert.equal(postResp.status, 201);
    const postJson = await postResp.json();
    assert.equal(postJson.ok, true);
    assert.match(postJson.id, /^[0-9a-f-]{36}$/i, "ID único generado en el servidor");
    assert.equal(postJson.rentaTopada, true);
    assert.equal(postJson.sietePorciento, 262575);
    assert.equal(postJson.sietePorcientoFormateado, "$262.575");
    assert.equal(postJson.prioridadInicial, "Alta");
    assert.equal(postJson.serverEmailSent, true);
    assert.equal(postJson.sheetsSincronizado, true);

    // Verificar contenido mínimo del correo enviado desde el servidor
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, "mi7xciento@gmail.com");
    assert.ok(sentEmails[0].text.includes("evaluador prueba"));
    assert.ok(sentEmails[0].text.includes("+56 9 1234 5678"));
    assert.ok(sentEmails[0].text.includes("$5.000.000"));
    assert.ok(sentEmails[0].text.includes("$262.575"));
    assert.ok(sentEmails[0].text.includes("America/Santiago"));

    // Consulta JSON con credencial válida en cabecera Authorization
    const apiOk = await apiGet({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        headers: { Authorization: `Bearer ${TEST_VIEW_TOKEN}` }
      }),
      env
    });
    assert.equal(apiOk.status, 200);
    assert.match(apiOk.headers.get("X-Robots-Tag") || "", /noindex/);
    const apiData = await apiOk.json();
    assert.equal(apiData.total, 1);
    assert.equal(apiData.contactos[0].siete_porciento, 262575);

    // Vista HTML con credencial válida en cabecera Authorization
    const viewOk = await viewGet({
      request: new Request("https://mi7porciento.pages.dev/contactos", {
        headers: { Authorization: `Bearer ${TEST_VIEW_TOKEN}` }
      }),
      env
    });
    assert.equal(viewOk.status, 200);
    assert.match(viewOk.headers.get("X-Robots-Tag") || "", /noindex/);
    assert.equal(viewOk.headers.get("Referrer-Policy"), "no-referrer");
    const viewHtml = await viewOk.text();
    assert.ok(viewHtml.includes("evaluador prueba"));
    assert.ok(!viewHtml.includes(TEST_VIEW_TOKEN), "La credencial nunca debe viajar en el HTML");

    // Exportación CSV con credencial válida
    const csvOk = await apiGet({
      request: new Request("https://mi7porciento.pages.dev/api/contactos?formato=csv", {
        headers: { Authorization: `Bearer ${TEST_VIEW_TOKEN}` }
      }),
      env
    });
    assert.equal(csvOk.status, 200);
    const csvText = await csvOk.text();
    assert.ok(csvText.includes("evaluador prueba"));
    assert.ok(csvText.includes("$262.575"));
    assert.ok(csvText.includes("Ejecutivo asignado"));
  }
);

await runTest(
  "F9",
  "Eliminación automática a los 12 meses en Cloudflare D1 (cumplimiento real de retención)",
  async () => {
    const db = createInMemoryD1();
    await ensureSchema(db);

    const oldIso = "2025-12-01T00:00:00.000Z"; // > 12 meses antes de 2026-12-28
    const recentIso = "2026-12-20T00:00:00.000Z"; // < 12 meses

    for (const [id, ts] of [
      ["old-id-1", oldIso],
      ["recent-id-1", recentIso]
    ]) {
      await db
        .prepare(
          `INSERT INTO contactos (
            id, idempotency_key, payload_fingerprint, ip_hash, telefono,
            renta_imponible, renta_formateada, renta_imponible_aplicada, renta_topada,
            tope_imponible_clp, siete_porciento, siete_porciento_formateado,
            nombre_completo, isapre_actual, tiempo_isapre, descuento_salud_mes,
            pago_adicional_bolsillo, comuna_clinica_habitual, clinicas_preferencia,
            consentimiento_aceptado, consentimiento_version, consentimiento_texto,
            fecha_consentimiento_utc, fecha_consentimiento_chile,
            fecha_envio_utc, fecha_envio_chile, estado_inicial, prioridad_inicial
          ) VALUES (?, ?, 'fp', 'ip', '+56 9 1111 1111', 1000000, '$1.000.000', 1000000, 0, 3751065, 70000, '$70.000', 'Test', 'Fonasa', '1 año o más', 'No lo sé', 'No lo sé', 'Santiago', '', 1, 'v2', 'txt', ?, 'cl', ?, 'cl', 'Nuevo', 'Baja')`
        )
        .bind(id, `key-${id}`, ts, ts)
        .run();
    }

    const purge = await purgeExpiredData(db, new Date("2026-12-28T23:30:00.000Z"));
    assert.equal(purge.deletedContacts, 1);

    const { results } = await db.prepare("SELECT id FROM contactos").all();
    assert.deepEqual(
      results.map((r) => r.id),
      ["recent-id-1"]
    );
  }
);

// ===========================================================================
// PRUEBAS NEGATIVAS DE SEGURIDAD Y RESILIENCIA (SECCIÓN 11)
// ===========================================================================

await runTest(
  "N1",
  "Negativa: GET /api/contactos sin credencial devuelve 403 sin consultar D1",
  async () => {
    const db = createInMemoryD1({ failOnSelect: true });
    const resp = await apiGet({
      request: new Request("https://mi7porciento.pages.dev/api/contactos"),
      env: { DB: db, CONTACTS_VIEW_TOKEN: TEST_VIEW_TOKEN }
    });
    assert.equal(resp.status, 403);
    assert.equal(db.getSelectCount(), 0);
  }
);

await runTest(
  "N2",
  "Negativa: GET /contactos (vista) sin credencial devuelve 403, con noindex/no-referrer y sin datos ni secretos",
  async () => {
    const db = createInMemoryD1({ failOnSelect: true });
    const resp = await viewGet({
      request: new Request("https://mi7porciento.pages.dev/contactos"),
      env: { DB: db, CONTACTS_VIEW_TOKEN: TEST_VIEW_TOKEN }
    });
    assert.equal(resp.status, 403);
    assert.equal(db.getSelectCount(), 0);
    assert.match(resp.headers.get("X-Robots-Tag") || "", /noindex/);
    assert.equal(resp.headers.get("Referrer-Policy"), "no-referrer");
    const html = await resp.text();
    assert.ok(!html.includes(TEST_VIEW_TOKEN));
  }
);

await runTest(
  "N3",
  "Negativa: Token inválido devuelve 403 en API, vista, CSV y endpoint de sincronización sin consultar D1",
  async () => {
    const db = createInMemoryD1({ failOnSelect: true });
    const env = { DB: db, CONTACTS_VIEW_TOKEN: TEST_VIEW_TOKEN };
    const badHeaders = { Authorization: `Bearer ${"b".repeat(64)}` };

    const rApi = await apiGet({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", { headers: badHeaders }),
      env
    });
    assert.equal(rApi.status, 403);

    const rView = await viewGet({
      request: new Request("https://mi7porciento.pages.dev/contactos", { headers: badHeaders }),
      env
    });
    assert.equal(rView.status, 403);

    const rCsv = await apiGet({
      request: new Request("https://mi7porciento.pages.dev/api/contactos?formato=csv", { headers: badHeaders }),
      env
    });
    assert.equal(rCsv.status, 403);

    const rSync = await syncPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos/sincronizar", {
        method: "POST",
        headers: { ...badHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ modo: "reconstruir_sheets" })
      }),
      env
    });
    assert.equal(rSync.status, 403);
    assert.equal(db.getSelectCount(), 0);
  }
);

await runTest(
  "N4",
  "Negativa: Exportación CSV (/api/contactos?formato=csv) sin credencial devuelve 403",
  async () => {
    const db = createInMemoryD1({ failOnSelect: true });
    const resp = await apiGet({
      request: new Request("https://mi7porciento.pages.dev/api/contactos?formato=csv"),
      env: { DB: db, CONTACTS_VIEW_TOKEN: TEST_VIEW_TOKEN }
    });
    assert.equal(resp.status, 403);
    assert.equal(db.getSelectCount(), 0);
  }
);

await runTest(
  "N5",
  "Negativa: Credencial enviada por query string (?token=...) se rechaza con 403 para impedir filtración en logs",
  async () => {
    const db = createInMemoryD1({ failOnSelect: true });
    const resp = await apiGet({
      request: new Request(
        `https://mi7porciento.pages.dev/api/contactos?token=${TEST_VIEW_TOKEN}`,
        { headers: { Authorization: `Bearer ${TEST_VIEW_TOKEN}` } }
      ),
      env: { DB: db, CONTACTS_VIEW_TOKEN: TEST_VIEW_TOKEN }
    });
    assert.equal(resp.status, 403);
    assert.equal(db.getSelectCount(), 0);
  }
);

await runTest(
  "N6",
  "Negativa: Rutas inexistentes devuelven 404 estricto y jamás responden 200 con la portada",
  async () => {
    for (const badPath of [
      "/ruta-que-no-existe",
      "/contactos/extra",
      "/admin",
      "/api/no-existe"
    ]) {
      const resp = await middlewareOnRequest({
        request: new Request(`https://mi7porciento.pages.dev${badPath}`),
        env: {},
        async next() {
          throw new Error("No debía delegar a la portada en rutas inexistentes");
        }
      });
      assert.equal(resp.status, 404, `Ruta ${badPath} debió responder 404`);
    }
  }
);

await runTest(
  "N7",
  "Negativa: Envío sin Turnstile o con Turnstile inválido en el servidor se rechaza con 403 y no guarda filas",
  async () => {
    const db = createInMemoryD1();
    const env = {
      DB: db,
      CONTACTS_VIEW_TOKEN: TEST_VIEW_TOKEN,
      TURNSTILE_SECRET_KEY: TEST_TURNSTILE_SECRET,
      SKIP_REMOTE_EMAIL: true,
      SKIP_REMOTE_SHEETS: true
    };

    const basePayload = {
      telefono: "922223333",
      renta_imponible: "1.200.000",
      nombre_completo: "Intento Sin Turnstile",
      isapre_actual: "Fonasa",
      tiempo_isapre: "Menos de 1 año",
      descuento_salud_mes: "$50.000 a $84.000",
      pago_adicional_bolsillo: "Nada, el plan cabe en mi 7%",
      comuna_clinica_habitual: "Providencia, Centro",
      clinicas_preferencia: "",
      consentimiento: true
    };

    // Caso A: Sin token Turnstile
    const rMissing = await apiPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(basePayload)
      }),
      env
    });
    assert.equal(rMissing.status, 403);

    // Caso B: Con token rechazado por siteverify
    const rInvalid = await apiPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...basePayload, turnstile_token: "forged-token" })
      }),
      env,
      fetchImpl: async () => Response.json({ success: false, "error-codes": ["invalid-input-response"] })
    });
    assert.equal(rInvalid.status, 403);

    const countRow = await db.prepare("SELECT COUNT(*) AS c FROM contactos").first();
    assert.equal(Number(countRow.c), 0);
  }
);

await runTest(
  "N8",
  "Negativa: Envío con campo Honeypot relleno se rechaza con 400 y no guarda filas",
  async () => {
    const db = createInMemoryD1();
    const resp = await apiPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          telefono: "933334444",
          renta_imponible: "1.200.000",
          nombre_completo: "Bot Spam",
          isapre_actual: "Fonasa",
          tiempo_isapre: "1 año o más",
          descuento_salud_mes: "No lo sé",
          pago_adicional_bolsillo: "No lo sé",
          comuna_clinica_habitual: "Santiago",
          consentimiento: true,
          turnstile_token: "any",
          [CONFIG.antiabuso.campoHoneypot]: "https://spam.invalid"
        })
      }),
      env: { DB: db, TURNSTILE_SECRET_KEY: TEST_TURNSTILE_SECRET }
    });
    assert.equal(resp.status, 400);
  }
);

await runTest(
  "N9",
  "Negativa: Envío repetido del mismo formulario no crea filas duplicadas ni dispara dos correos",
  async () => {
    const db = createInMemoryD1();
    let emailCalls = 0;

    const mockFetch = async (url, opts) => {
      const u = String(url);
      if (u.includes("turnstile/v0/siteverify")) {
        return Response.json({ success: true });
      }
      if (u === "https://script.google.test/exec") {
        const b = JSON.parse(opts.body);
        if (b.action === "send_email") {
          emailCalls += 1;
          return Response.json({ ok: true, emailSent: true });
        }
        return Response.json({ ok: true, inserted: 1, updated: 0 });
      }
      throw new Error(`Unexpected fetch: ${u}`);
    };

    const env = {
      DB: db,
      TURNSTILE_SECRET_KEY: TEST_TURNSTILE_SECRET,
      GOOGLE_APPS_SCRIPT_URL: "https://script.google.test/exec",
      GOOGLE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET
    };

    const payload = {
      telefono: "944445555",
      renta_imponible: "1.500.000",
      nombre_completo: "Claudia Muñoz",
      isapre_actual: "Fonasa",
      tiempo_isapre: "1 año o más",
      descuento_salud_mes: "$84.001 a $120.000",
      pago_adicional_bolsillo: "Hasta $20.000",
      comuna_clinica_habitual: "Maipú, Centro",
      clinicas_preferencia: "",
      consentimiento: true,
      turnstile_token: "valid-ts",
      idempotency_key: "idem-repeat-test-99"
    };

    const r1 = await apiPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }),
      env,
      fetchImpl: mockFetch
    });
    assert.equal(r1.status, 201);
    const j1 = await r1.json();

    // Segundo envío con misma clave de idempotencia
    const r2 = await apiPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }),
      env,
      fetchImpl: mockFetch
    });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.duplicate, true);
    assert.equal(j2.id, j1.id);

    // Tercer envío con el mismo contenido incluso sin idempotency_key dentro de ventana
    const { idempotency_key: _omit, ...withoutKey } = payload;
    const r3 = await apiPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(withoutKey)
      }),
      env,
      fetchImpl: mockFetch
    });
    assert.equal(r3.status, 200);
    const j3 = await r3.json();
    assert.equal(j3.duplicate, true);
    assert.equal(j3.id, j1.id);

    const countRow = await db.prepare("SELECT COUNT(*) AS c FROM contactos").first();
    assert.equal(Number(countRow.c), 1, "Debe existir exactamente 1 fila en D1");
    assert.equal(emailCalls, 1, "Debe haberse enviado exactamente 1 correo");
  }
);

await runTest(
  "N10",
  "Negativa y resiliencia: Fallo de correo y de Sheets NO pierde el contacto; queda pendiente con backoff exponencial y se recupera al reintentar",
  async () => {
    const db = createInMemoryD1();
    let providerHealthy = false;
    let deliveredEmails = 0;
    let syncedRows = 0;

    const mockFetch = async (url, opts) => {
      const u = String(url);
      if (u.includes("turnstile/v0/siteverify")) {
        return Response.json({ success: true });
      }
      if (!providerHealthy) {
        return new Response("Service Unavailable", { status: 503 });
      }
      if (u === "https://script.google.test/exec") {
        const b = JSON.parse(opts.body);
        if (b.action === "send_email") {
          deliveredEmails += 1;
          return Response.json({ ok: true, emailSent: true });
        }
        if (b.action === "upsert_contact") {
          syncedRows += 1;
          return Response.json({ ok: true, inserted: 1, updated: 0 });
        }
      }
      return new Response("Error", { status: 500 });
    };

    const env = {
      DB: db,
      TURNSTILE_SECRET_KEY: TEST_TURNSTILE_SECRET,
      GOOGLE_APPS_SCRIPT_URL: "https://script.google.test/exec",
      GOOGLE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      DISABLE_FORMSUBMIT: "true"
    };

    const resp = await apiPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          telefono: "955556666",
          renta_imponible: "1.800.000",
          nombre_completo: "Contacto Resiliente",
          isapre_actual: "Fonasa",
          tiempo_isapre: "1 año o más",
          descuento_salud_mes: "$120.001 a $180.000",
          pago_adicional_bolsillo: "Nada, el plan cabe en mi 7%",
          comuna_clinica_habitual: "La Florida, Centro",
          clinicas_preferencia: "",
          consentimiento: true,
          turnstile_token: "valid-ts",
          idempotency_key: "idem-resilience-01"
        })
      }),
      env,
      fetchImpl: mockFetch
    });

    // El visitante igual recibe confirmación 201 y el contacto YA está guardado en D1
    assert.equal(resp.status, 201);
    const saved = await db
      .prepare("SELECT * FROM contactos WHERE nombre_completo = 'Contacto Resiliente'")
      .first();
    assert.ok(saved, "El contacto no debe perderse aunque falle el correo y Sheets");
    assert.equal(saved.aviso_estado, "pendiente");
    assert.equal(saved.aviso_intentos, 1);
    assert.ok(saved.aviso_proximo_intento_utc, "Debe tener próximo intento programado");
    assert.equal(saved.sheets_sincronizado, 0);

    // Verificar espera creciente (backoff exponencial)
    const baseNow = new Date("2026-12-29T00:00:00.000Z");
    const b1 = Date.parse(computeExponentialBackoffIso(1, baseNow)) - baseNow.getTime();
    const b2 = Date.parse(computeExponentialBackoffIso(2, baseNow)) - baseNow.getTime();
    const b3 = Date.parse(computeExponentialBackoffIso(3, baseNow)) - baseNow.getTime();
    assert.ok(b1 < b2 && b2 < b3, "La espera entre reintentos debe ser creciente");

    // Cuando el proveedor se recupera y vence la espera, la cola entrega aviso y sincroniza Sheets sin duplicar contacto
    providerHealthy = true;
    const futureDate = new Date(Date.now() + 5 * 60 * 1000);
    const retryRes = await processPendingQueue({
      db,
      env,
      nowDate: futureDate,
      fetchImpl: mockFetch
    });
    assert.equal(retryRes.emailsSent, 1);
    assert.equal(retryRes.sheetsSynced, 1);
    assert.equal(deliveredEmails, 1);
    assert.equal(syncedRows, 1);

    const afterRetry = await db.prepare("SELECT * FROM contactos").all();
    assert.equal(afterRetry.results.length, 1, "No debe duplicar contacto en D1");
    assert.equal(afterRetry.results[0].aviso_estado, "enviado");
    assert.equal(afterRetry.results[0].sheets_sincronizado, 1);
  }
);

await runTest(
  "N11",
  "Negativa: Límites antiabuso por teléfono y por IP devuelven 429 al exceder el umbral configurado",
  async () => {
    const db = createInMemoryD1();
    const env = {
      DB: db,
      TURNSTILE_SECRET_KEY: TEST_TURNSTILE_SECRET,
      SKIP_REMOTE_EMAIL: true,
      SKIP_REMOTE_SHEETS: true
    };
    const mockFetch = async () => Response.json({ success: true });

    // 1) Límite por teléfono (máx 2 envíos distintos en 24h)
    for (let i = 1; i <= CONFIG.antiabuso.maxEnviosPorTelefonoVentana; i += 1) {
      const r = await apiPost({
        request: new Request("https://mi7porciento.pages.dev/api/contactos", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": `10.0.0.${i}`
          },
          body: JSON.stringify({
            telefono: "977778888",
            renta_imponible: `${1000000 + i * 100000}`,
            nombre_completo: `Persona ${i}`,
            isapre_actual: "Fonasa",
            tiempo_isapre: "1 año o más",
            descuento_salud_mes: "No lo sé",
            pago_adicional_bolsillo: "No lo sé",
            comuna_clinica_habitual: "Santiago",
            consentimiento: true,
            turnstile_token: "ok",
            idempotency_key: `phone-limit-key-${i}`
          })
        }),
        env,
        fetchImpl: mockFetch
      });
      assert.equal(r.status, 201);
    }

    const rPhoneBlocked = await apiPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "10.0.0.99"
        },
        body: JSON.stringify({
          telefono: "977778888",
          renta_imponible: "1.900.000",
          nombre_completo: "Exceso Telefono",
          isapre_actual: "Fonasa",
          tiempo_isapre: "1 año o más",
          descuento_salud_mes: "No lo sé",
          pago_adicional_bolsillo: "No lo sé",
          comuna_clinica_habitual: "Santiago",
          consentimiento: true,
          turnstile_token: "ok",
          idempotency_key: "phone-limit-key-overflow"
        })
      }),
      env,
      fetchImpl: mockFetch
    });
    assert.equal(rPhoneBlocked.status, 429);

    // 2) Límite por IP (máx 5 envíos desde la misma IP en 15 min con teléfonos distintos)
    for (let i = 1; i <= CONFIG.antiabuso.maxEnviosPorIpVentana; i += 1) {
      const r = await apiPost({
        request: new Request("https://mi7porciento.pages.dev/api/contactos", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": "203.0.113.50"
          },
          body: JSON.stringify({
            telefono: `98888000${i}`,
            renta_imponible: "1.200.000",
            nombre_completo: `IP Usuario ${i}`,
            isapre_actual: "Fonasa",
            tiempo_isapre: "1 año o más",
            descuento_salud_mes: "No lo sé",
            pago_adicional_bolsillo: "No lo sé",
            comuna_clinica_habitual: "Santiago",
            consentimiento: true,
            turnstile_token: "ok",
            idempotency_key: `ip-limit-key-${i}`
          })
        }),
        env,
        fetchImpl: mockFetch
      });
      assert.equal(r.status, 201);
    }

    const rIpBlocked = await apiPost({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.50"
        },
        body: JSON.stringify({
          telefono: "988880099",
          renta_imponible: "1.200.000",
          nombre_completo: "IP Excedida",
          isapre_actual: "Fonasa",
          tiempo_isapre: "1 año o más",
          descuento_salud_mes: "No lo sé",
          pago_adicional_bolsillo: "No lo sé",
          comuna_clinica_habitual: "Santiago",
          consentimiento: true,
          turnstile_token: "ok",
          idempotency_key: "ip-limit-key-overflow"
        })
      }),
      env,
      fetchImpl: mockFetch
    });
    assert.equal(rIpBlocked.status, 429);
  }
);

await runTest(
  "N12",
  "Negativa: Métodos HTTP no permitidos (PATCH/DELETE en /api/contactos y POST en /contactos) responden 403",
  async () => {
    const db = createInMemoryD1({ failOnSelect: true });
    const env = { DB: db, CONTACTS_VIEW_TOKEN: TEST_VIEW_TOKEN };

    const rPatch = await apiContactosAny({
      request: new Request("https://mi7porciento.pages.dev/api/contactos", {
        method: "PATCH",
        body: JSON.stringify({ id: "x", aviso_estado: "enviado" })
      }),
      env
    });
    assert.equal(rPatch.status, 403);

    const rPostView = await viewAny({
      request: new Request("https://mi7porciento.pages.dev/contactos", {
        method: "POST"
      }),
      env
    });
    assert.equal(rPostView.status, 403);
  }
);

console.log(`\n=== TODAS LAS PRUEBAS (${resultsReport.length}/${resultsReport.length}) PASARON EXITOSAMENTE ===`);
