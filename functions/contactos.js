import { CONFIG } from "../public/config.js";
import { ensureSchema, formatChileTime } from "./_lib/db.js";
import {
  PRIVATE_SECURITY_HEADERS,
  verifyContactsCredential
} from "./_lib/security.js";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Construye la página de vista privada de contactos.
 * - NUNCA incluye la credencial en el HTML ni en el JavaScript.
 * - Cuando se invoca sin cabecera Authorization válida, responde HTTP 403 con 0 registros;
 *   si el usuario legítimo abrió /contactos#<TOKEN> en su navegador, el script lee la
 *   credencial únicamente desde location.hash y la envía en la cabecera Authorization
 *   hacia /api/contactos (sin dejar rastro en logs ni en Referer).
 * - Cuando se invoca directamente con cabecera Authorization válida, responde HTTP 200.
 */
function buildContactsViewHtml({ authorizedOnInitialRequest, rows, consultaChile, consultaUtc }) {
  const preloadedRowsHtml =
    authorizedOnInitialRequest && rows.length > 0
      ? rows
          .map(
            (r) => `
          <tr>
            <td class="mono nowrap"><strong>${escapeHtml(r.id)}</strong></td>
            <td>${escapeHtml(r.fecha_envio_chile)}</td>
            <td class="mono nowrap">${escapeHtml(r.fecha_envio_utc)}</td>
            <td><strong>${escapeHtml(r.nombre_completo)}</strong></td>
            <td class="nowrap"><strong>${escapeHtml(r.telefono)}</strong></td>
            <td class="num-col nowrap">${escapeHtml(r.renta_formateada)}</td>
            <td class="num-col highlight-col nowrap"><strong>${escapeHtml(r.siete_porciento_formateado)}</strong>${r.renta_topada ? '<br><small>Topado 90 UF</small>' : ""}</td>
            <td>${escapeHtml(r.isapre_actual)}</td>
            <td class="nowrap">${escapeHtml(r.tiempo_isapre)}</td>
            <td class="nowrap">${escapeHtml(r.descuento_salud_mes)}</td>
            <td class="nowrap">${escapeHtml(r.pago_adicional_bolsillo)}</td>
            <td>${escapeHtml(r.comuna_clinica_habitual)}</td>
            <td>${r.clinicas_preferencia ? escapeHtml(r.clinicas_preferencia) : '<span class="muted">(Vacío)</span>'}</td>
            <td>
              <span class="pill-ok">Sí (${escapeHtml(r.consentimiento_version)})</span><br>
              <small>${escapeHtml(r.fecha_consentimiento_chile)}</small>
            </td>
            <td><strong>${escapeHtml(r.prioridad_inicial)}</strong></td>
            <td><small>${escapeHtml(r.aviso_estado)} (${escapeHtml(r.aviso_intentos || 0)})</small></td>
            <td><small>${r.sheets_sincronizado ? "Sincronizado" : "Pendiente"}</small></td>
          </tr>`
          )
          .join("")
      : "";

  const initialStatusText = authorizedOnInitialRequest
    ? `Acceso autorizado · Total registros en D1: ${rows.length} · Consultado: ${consultaChile}`
    : "403 · Acceso restringido — Esta vista exige una credencial privada válida en el fragmento del enlace (#).";

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow, noarchive">
  <meta name="referrer" content="no-referrer">
  <title>Contactos privados · ${escapeHtml(CONFIG.marca.nombre)}</title>
  <style>
    :root {
      --bg: #f4f7fb;
      --surface: #ffffff;
      --border: #cbd5e1;
      --text: #0f172a;
      --muted: #475569;
      --primary: #0b57d0;
      --danger: #b91c1c;
      --danger-bg: #fef2f2;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 16px;
      line-height: 1.45;
      color: var(--text);
      background: var(--bg);
      padding: 16px;
    }
    .wrap { max-width: 1480px; margin: 0 auto; }
    .topbar {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 20px;
      margin-bottom: 16px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .topbar h1 { margin: 0 0 4px; font-size: 1.35rem; }
    .meta { margin: 0; font-size: 0.9rem; color: var(--muted); }
    .actions { display: flex; flex-wrap: wrap; gap: 10px; }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 42px;
      padding: 8px 14px;
      border-radius: 8px;
      font-size: 0.92rem;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
      border: 1px solid var(--primary);
      font-family: inherit;
    }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-fill { background: var(--primary); color: #ffffff; }
    .btn-outline { background: #ffffff; color: var(--primary); }
    .gate-banner {
      background: var(--danger-bg);
      border: 1px solid #fca5a5;
      color: var(--danger);
      padding: 16px 18px;
      border-radius: 12px;
      margin-bottom: 16px;
      font-weight: 600;
    }
    .info-banner {
      background: #eef5ff;
      border: 1px solid #93c5fd;
      color: #1e3a8a;
      padding: 12px 16px;
      border-radius: 10px;
      margin-bottom: 16px;
      font-size: 0.92rem;
    }
    .table-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.05);
    }
    .table-scroll { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
    table { width: 100%; border-collapse: collapse; font-size: 0.88rem; min-width: 1280px; }
    th, td { padding: 10px 12px; text-align: left; vertical-align: top; border-bottom: 1px solid #e2e8f0; }
    th { background: #f1f5f9; font-weight: 700; color: #1e293b; white-space: nowrap; }
    tr:hover td { background: #f8fafc; }
    .num-col { text-align: right; font-variant-numeric: tabular-nums; }
    .highlight-col { background: #eef5ff; color: var(--primary); }
    .nowrap { white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 0.8rem; }
    .muted { color: var(--muted); }
    .empty-cell { text-align: center; padding: 32px 16px; color: var(--muted); font-size: 1rem; }
    .pill-ok {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      background: #dcfce7;
      color: #15803d;
      font-weight: 700;
      font-size: 0.78rem;
      margin-bottom: 4px;
    }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div>
        <h1>Vista privada de contactos · ${escapeHtml(CONFIG.marca.nombre)}</h1>
        <p id="estado-meta" class="meta">${escapeHtml(initialStatusText)} · UTC: <span class="mono">${escapeHtml(consultaUtc)}</span></p>
      </div>
      <div class="actions" id="acciones-privadas" ${authorizedOnInitialRequest ? "" : "hidden"}>
        <button type="button" id="btn-actualizar" class="btn btn-outline">Actualizar</button>
        <button type="button" id="btn-descargar-csv" class="btn btn-fill">Exportar CSV (25 columnas)</button>
        <button type="button" id="btn-reintentar" class="btn btn-outline">Reintentar pendientes</button>
        <button type="button" id="btn-reconstruir-sheets" class="btn btn-outline">Reconstruir Google Sheets</button>
        <a href="/" rel="noreferrer noopener" class="btn btn-outline">Ir al formulario</a>
      </div>
    </header>

    <div id="aviso-acceso" class="gate-banner" ${authorizedOnInitialRequest ? "hidden" : ""}>
      403 · Acceso denegado. Para consultar o exportar contactos debes abrir este enlace con tu credencial privada en el fragmento de la URL (<code>#...</code>).
    </div>

    <div id="aviso-operacion" class="info-banner" hidden></div>

    <section id="panel-tabla" class="table-card" aria-label="Tabla privada de contactos registrados" ${authorizedOnInitialRequest ? "" : "hidden"}>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Fecha y hora (Chile)</th>
              <th>Fecha y hora (UTC)</th>
              <th>Nombre completo</th>
              <th>Teléfono</th>
              <th>Renta declarada</th>
              <th>7% calculado</th>
              <th>Isapre actual</th>
              <th>Tiempo en la isapre</th>
              <th>Descuento salud/mes</th>
              <th>Pago adicional bolsillo</th>
              <th>Comuna y clínica</th>
              <th>Clínicas preferencia</th>
              <th>Consentimiento</th>
              <th>Prioridad</th>
              <th>Aviso correo</th>
              <th>Google Sheets</th>
            </tr>
          </thead>
          <tbody id="tbody-contactos">
            ${
              authorizedOnInitialRequest
                ? preloadedRowsHtml ||
                  '<tr><td colspan="17" class="empty-cell">Aún no hay contactos registrados en Cloudflare D1.</td></tr>'
                : ""
            }
          </tbody>
        </table>
      </div>
    </section>
  </div>

  <script>
    (function () {
      const gate = document.getElementById("aviso-acceso");
      const opBanner = document.getElementById("aviso-operacion");
      const panel = document.getElementById("panel-tabla");
      const actions = document.getElementById("acciones-privadas");
      const tbody = document.getElementById("tbody-contactos");
      const meta = document.getElementById("estado-meta");

      function getFragmentToken() {
        return decodeURIComponent((window.location.hash || "").replace(/^#/, "").trim());
      }

      function esc(val) {
        const d = document.createElement("div");
        d.textContent = String(val ?? "");
        return d.innerHTML;
      }

      function renderRows(contactos) {
        if (!Array.isArray(contactos) || contactos.length === 0) {
          tbody.innerHTML = '<tr><td colspan="17" class="empty-cell">Aún no hay contactos registrados en Cloudflare D1.</td></tr>';
          return;
        }
        tbody.innerHTML = contactos.map(function (r) {
          const pref = r.clinicas_preferencia ? esc(r.clinicas_preferencia) : '<span class="muted">(Vacío)</span>';
          const topeTag = r.renta_topada ? '<br><small>Topado 90 UF</small>' : '';
          const sheetsTag = r.sheets_sincronizado ? 'Sincronizado' : 'Pendiente';
          return '<tr>' +
            '<td class="mono nowrap"><strong>' + esc(r.id) + '</strong></td>' +
            '<td>' + esc(r.fecha_envio_chile) + '</td>' +
            '<td class="mono nowrap">' + esc(r.fecha_envio_utc) + '</td>' +
            '<td><strong>' + esc(r.nombre_completo) + '</strong></td>' +
            '<td class="nowrap"><strong>' + esc(r.telefono) + '</strong></td>' +
            '<td class="num-col nowrap">' + esc(r.renta_formateada) + '</td>' +
            '<td class="num-col highlight-col nowrap"><strong>' + esc(r.siete_porciento_formateado) + '</strong>' + topeTag + '</td>' +
            '<td>' + esc(r.isapre_actual) + '</td>' +
            '<td class="nowrap">' + esc(r.tiempo_isapre) + '</td>' +
            '<td class="nowrap">' + esc(r.descuento_salud_mes) + '</td>' +
            '<td class="nowrap">' + esc(r.pago_adicional_bolsillo) + '</td>' +
            '<td>' + esc(r.comuna_clinica_habitual) + '</td>' +
            '<td>' + pref + '</td>' +
            '<td><span class="pill-ok">Sí (' + esc(r.consentimiento_version) + ')</span><br><small>' + esc(r.fecha_consentimiento_chile) + '</small></td>' +
            '<td><strong>' + esc(r.prioridad_inicial) + '</strong></td>' +
            '<td><small>' + esc(r.aviso_estado) + ' (' + esc(r.aviso_intentos || 0) + ')</small></td>' +
            '<td><small>' + sheetsTag + '</small></td>' +
          '</tr>';
        }).join("");
      }

      async function cargarContactos() {
        const token = getFragmentToken();
        if (!token) {
          return;
        }
        gate.textContent = "Verificando credencial privada...";
        try {
          const resp = await fetch("/api/contactos", {
            method: "GET",
            headers: { Authorization: "Bearer " + token }
          });
          if (resp.status === 403) {
            panel.hidden = true;
            actions.hidden = true;
            gate.hidden = false;
            gate.textContent = "403 · Credencial inválida. Acceso denegado.";
            meta.textContent = "403 · Acceso denegado.";
            return;
          }
          if (!resp.ok) {
            throw new Error("HTTP " + resp.status);
          }
          const data = await resp.json();
          gate.hidden = true;
          panel.hidden = false;
          actions.hidden = false;
          meta.textContent = "Total registros en D1: " + data.total + " · Avisos pendientes: " + data.avisosPendientes + " · Pendientes Sheets: " + data.sheetsPendientes;
          renderRows(data.contactos);
        } catch (e) {
          gate.hidden = false;
          gate.textContent = "No fue posible consultar los registros en este momento.";
        }
      }

      document.getElementById("btn-actualizar")?.addEventListener("click", cargarContactos);

      document.getElementById("btn-descargar-csv")?.addEventListener("click", async function () {
        const token = getFragmentToken();
        if (!token) return;
        const resp = await fetch("/api/contactos?formato=csv", {
          method: "GET",
          headers: { Authorization: "Bearer " + token }
        });
        if (!resp.ok) {
          opBanner.hidden = false;
          opBanner.textContent = "No se pudo exportar el CSV (verifica tu credencial).";
          return;
        }
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "mi7porciento_contactos.csv";
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      });

      async function ejecutarSincronizacion(modo) {
        const token = getFragmentToken();
        if (!token) return;
        opBanner.hidden = false;
        opBanner.textContent = "Ejecutando operación en el servidor...";
        const resp = await fetch("/api/contactos/sincronizar", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + token
          },
          body: JSON.stringify({ modo: modo })
        });
        const data = await resp.json().catch(function () { return {}; });
        if (!resp.ok || !data.ok) {
          opBanner.textContent = data.error || "Operación pendiente de configuración en cuenta oficial.";
        } else if (modo === "reconstruir_sheets") {
          opBanner.textContent = "Planilla reconstruida desde D1: " + data.totalD1 + " registros procesados.";
        } else {
          opBanner.textContent = "Reintentos ejecutados: avisos enviados=" + data.emailsSent + ", filas Sheets sincronizadas=" + data.sheetsSynced + ".";
        }
        await cargarContactos();
      }

      document.getElementById("btn-reintentar")?.addEventListener("click", function () {
        ejecutarSincronizacion("reintentar_pendientes");
      });

      document.getElementById("btn-reconstruir-sheets")?.addEventListener("click", function () {
        ejecutarSincronizacion("reconstruir_sheets");
      });

      window.addEventListener("hashchange", cargarContactos);
      if (getFragmentToken()) {
        cargarContactos();
      }
    })();
  </script>
</body>
</html>`;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const now = new Date();
  const consultaChile = formatChileTime(now);
  const consultaUtc = now.toISOString();

  // Validar credencial ANTES de tocar o consultar D1
  const auth = await verifyContactsCredential(request, env);
  if (!auth.authorized) {
    const gateHtml = buildContactsViewHtml({
      authorizedOnInitialRequest: false,
      rows: [],
      consultaChile,
      consultaUtc
    });

    return new Response(gateHtml, {
      status: 403,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...PRIVATE_SECURITY_HEADERS
      }
    });
  }

  if (!env?.DB) {
    return new Response("Base de datos D1 no disponible.", {
      status: 500,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        ...PRIVATE_SECURITY_HEADERS
      }
    });
  }

  await ensureSchema(env.DB);
  const { results } = await env.DB.prepare(
    "SELECT * FROM contactos ORDER BY fecha_envio_utc DESC LIMIT 1000"
  ).all();

  const html = buildContactsViewHtml({
    authorizedOnInitialRequest: true,
    rows: results || [],
    consultaChile,
    consultaUtc
  });

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...PRIVATE_SECURITY_HEADERS
    }
  });
}

export async function onRequest(context) {
  if (context.request.method === "GET") {
    return onRequestGet(context);
  }
  return Response.json(
    { ok: false, error: "Acceso denegado." },
    {
      status: 403,
      headers: PRIVATE_SECURITY_HEADERS
    }
  );
}
