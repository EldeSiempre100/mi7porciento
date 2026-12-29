-- Esquema Cloudflare D1 — Mi 7% (Mi7porciento)
-- Fuente primaria y única de verdad de los contactos registrados.

CREATE TABLE IF NOT EXISTS contactos (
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
);

CREATE INDEX IF NOT EXISTS idx_contactos_fecha_envio
  ON contactos(fecha_envio_utc DESC);

CREATE INDEX IF NOT EXISTS idx_contactos_telefono_fecha
  ON contactos(telefono, fecha_envio_utc DESC);

CREATE INDEX IF NOT EXISTS idx_contactos_ip_fecha
  ON contactos(ip_hash, fecha_envio_utc DESC);

CREATE INDEX IF NOT EXISTS idx_contactos_fingerprint
  ON contactos(payload_fingerprint, fecha_envio_utc DESC);

CREATE INDEX IF NOT EXISTS idx_contactos_aviso_pendiente
  ON contactos(aviso_estado, aviso_proximo_intento_utc);

CREATE INDEX IF NOT EXISTS idx_contactos_sheets_pendiente
  ON contactos(sheets_sincronizado, sheets_proximo_intento_utc);

CREATE INDEX IF NOT EXISTS idx_contactos_retencion
  ON contactos(fecha_consentimiento_utc);

CREATE TABLE IF NOT EXISTS rate_limit_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_hash TEXT NOT NULL,
  created_utc TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_ip_utc
  ON rate_limit_attempts(ip_hash, created_utc DESC);

CREATE TABLE IF NOT EXISTS aviso_historial (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contacto_id TEXT NOT NULL,
  canal TEXT NOT NULL,
  intento INTEGER NOT NULL,
  resultado TEXT NOT NULL,
  detalle TEXT NOT NULL DEFAULT '',
  fecha_utc TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_aviso_historial_contacto
  ON aviso_historial(contacto_id, id ASC);
