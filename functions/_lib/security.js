import { CONFIG } from "../../public/config.js";

export const PRIVATE_SECURITY_HEADERS = Object.freeze({
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff"
});

export const PUBLIC_SECURITY_HEADERS = Object.freeze({
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff"
});

const FORBIDDEN_CREDENTIAL_QUERY_KEYS = [
  "token",
  "key",
  "auth",
  "authorization",
  "clave",
  "secret",
  "credential",
  "credencial",
  "bearer"
];

/**
 * Calcula hash SHA-256 en hexadecimal usando Web Crypto API.
 */
export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input ?? ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Comparación en tiempo constante de dos cadenas secretas mediante sus digests SHA-256.
 * Nunca registra ni expone los valores comparados.
 */
export async function constantTimeEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) {
    return false;
  }
  const enc = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b))
  ]);

  if (typeof crypto.subtle.timingSafeEqual === "function") {
    return (
      a.length === b.length && crypto.subtle.timingSafeEqual(digestA, digestB)
    );
  }

  const arrA = new Uint8Array(digestA);
  const arrB = new Uint8Array(digestB);
  let diff = a.length ^ b.length;
  for (let i = 0; i < arrA.length; i += 1) {
    diff |= arrA[i] ^ arrB[i];
  }
  return diff === 0;
}

/**
 * Valida la credencial de lectura/exportación enviada exclusivamente en la cabecera Authorization.
 * Rechaza cualquier intento de enviar credenciales por query string para evitar que queden en logs.
 */
export async function verifyContactsCredential(request, env) {
  const expected = String(env?.CONTACTS_VIEW_TOKEN ?? "").trim();
  if (!expected || expected.length < 16) {
    return { authorized: false, reason: "missing_server_secret" };
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return { authorized: false, reason: "invalid_url" };
  }

  for (const key of url.searchParams.keys()) {
    if (FORBIDDEN_CREDENTIAL_QUERY_KEYS.includes(key.toLowerCase())) {
      return { authorized: false, reason: "credential_in_url_forbidden" };
    }
  }

  const authHeader = request.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return { authorized: false, reason: "missing_authorization_header" };
  }

  const candidate = authHeader.slice(7).trim();
  if (!candidate || candidate.length > 256) {
    return { authorized: false, reason: "malformed_token" };
  }

  const matches = await constantTimeEquals(candidate, expected);
  return matches
    ? { authorized: true, reason: "ok" }
    : { authorized: false, reason: "invalid_token" };
}

/**
 * Obtiene un identificador resumido (SHA-256 con sal) de la IP del visitante
 * para aplicar límites de tasa sin almacenar direcciones IP en texto plano.
 */
export async function hashClientIp(request, env) {
  const rawIp =
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "0.0.0.0";
  const salt = String(env?.IP_HASH_SALT || "mi7porciento-local-salt");
  return sha256Hex(`${salt}:${rawIp}`);
}

/**
 * Verifica el token de Cloudflare Turnstile en el servidor contra siteverify.
 */
export async function verifyTurnstileToken({
  token,
  request,
  env,
  fetchImpl = fetch
}) {
  const cleanToken = String(token ?? "").trim();
  if (!cleanToken || cleanToken.length > 4096) {
    return {
      ok: false,
      error:
        "Falta completar la verificación de seguridad (Cloudflare Turnstile)."
    };
  }

  const secret = String(env?.TURNSTILE_SECRET_KEY ?? "").trim();
  if (!secret) {
    return {
      ok: false,
      error:
        "La verificación de seguridad del servidor no está configurada."
    };
  }

  const remoteIp =
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "";

  try {
    const formData = new URLSearchParams();
    formData.set("secret", secret);
    formData.set("response", cleanToken);
    if (remoteIp) {
      formData.set("remoteip", remoteIp);
    }

    const resp = await fetchImpl(CONFIG.turnstile.verifyUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: formData.toString()
    });

    if (!resp.ok) {
      return {
        ok: false,
        error:
          "No se pudo validar la verificación de seguridad. Intenta nuevamente."
      };
    }

    const json = await resp.json().catch(() => ({}));
    if (json?.success !== true) {
      return {
        ok: false,
        error:
          "La verificación de seguridad (Cloudflare Turnstile) no es válida o expiró."
      };
    }

    return { ok: true };
  } catch {
    return {
      ok: false,
      error:
        "Error de conexión al validar Cloudflare Turnstile. Por favor intenta de nuevo."
    };
  }
}
