import { CONFIG, buildConsentText } from "../public/config.js";
import { PUBLIC_SECURITY_HEADERS } from "./_lib/security.js";

const VALID_KNOWN_PATHS = new Set([
  "/",
  "/index.html",
  "/privacidad",
  "/privacidad.html",
  "/styles.css",
  "/app.js",
  "/config.js",
  "/privacidad.js",
  "/robots.txt",
  "/404.html",
  "/contactos",
  "/api/contactos",
  "/api/contactos/sincronizar"
]);

/**
 * Reemplaza dinámicamente en el HTML servido los parámetros de config.js
 * para que cambiar de correo o identificador de Turnstile en config.js y
 * volver a desplegar actualice también el HTML inicial sin editar otros archivos.
 */
function applyDynamicConfigToHtml(htmlText) {
  const email = CONFIG.correos.contactoPrivacidad;
  const brand = CONFIG.marca.nombre;
  const consent = buildConsentText(email);
  const siteKey = CONFIG.turnstile.siteKey;
  const version = CONFIG.privacidad.versionConsentimiento;

  return htmlText
    .replace(/data-sitekey="[^"]*"/g, `data-sitekey="${siteKey}"`)
    .replace(
      /(<span[^>]*data-config-consent[^>]*>)[\s\S]*?(<\/span>)/g,
      `$1${consent}$2`
    )
    .replace(
      /(<a[^>]*href="mailto:)[^"]*("[^>]*data-config-email[^>]*>)[\s\S]*?(<\/a>)/g,
      `$1${email}$2${email}$3`
    )
    .replace(
      /(<span[^>]*data-config-consent-version[^>]*>)[\s\S]*?(<\/span>)/g,
      `$1${version}$2`
    )
    .replace(
      /(<(?:span|strong)[^>]*data-config-brand[^>]*>)[\s\S]*?(<\/(?:span|strong)>)/g,
      `$1${brand}$2`
    );
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const normalizedPath =
    url.pathname.length > 1 && url.pathname.endsWith("/")
      ? url.pathname.slice(0, -1)
      : url.pathname;

  // Garantizar que ninguna ruta inexistente responda 200 con la portada
  if (!VALID_KNOWN_PATHS.has(normalizedPath)) {
    if (normalizedPath.startsWith("/api/")) {
      return Response.json(
        { ok: false, error: "Ruta no encontrada." },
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

    // Intentar servir 404.html con estado 404 estricto
    let notFoundBody =
      "<!DOCTYPE html><html lang=\"es\"><head><meta charset=\"UTF-8\"><meta name=\"robots\" content=\"noindex, nofollow\"><title>404 · No encontrado · Mi 7%</title></head><body><h1>404 · Ruta no encontrada</h1><p><a href=\"/\">Ir al inicio de Mi 7%</a></p></body></html>";
    if (context.env?.ASSETS) {
      try {
        const assetResp = await context.env.ASSETS.fetch(
          new URL("/404.html", url.origin)
        );
        if (assetResp) {
          notFoundBody = await assetResp.text();
        }
      } catch {
        // Usar HTML 404 de respaldo
      }
    }

    return new Response(notFoundBody, {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        ...PUBLIC_SECURITY_HEADERS,
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow"
      }
    });
  }

  const response = await context.next();
  const headers = new Headers(response.headers);

  for (const [k, v] of Object.entries(PUBLIC_SECURITY_HEADERS)) {
    if (!headers.has(k)) {
      headers.set(k, v);
    }
  }

  const contentType = headers.get("Content-Type") || "";
  if (
    contentType.includes("text/html") &&
    (normalizedPath === "/" ||
      normalizedPath === "/index.html" ||
      normalizedPath === "/privacidad" ||
      normalizedPath === "/privacidad.html")
  ) {
    const rawHtml = await response.text();
    const updatedHtml = applyDynamicConfigToHtml(rawHtml);
    return new Response(updatedHtml, {
      status: response.status,
      headers
    });
  }

  return new Response(response.body, {
    status: response.status,
    headers
  });
}
