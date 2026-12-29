# Informe de Entrega — Versión Consolidada «Mi 7%» (`Mi7porciento`)

- **Identidad oficial:** Mi 7% (`Mi7porciento`)
- **Correo oficial de avisos y privacidad:** `mi7xciento@gmail.com`
- **URL pública desplegada (Cloudflare Pages, HTTPS):** https://mi7porciento.pages.dev
- **Aviso de privacidad:** https://mi7porciento.pages.dev/privacidad
- **Enlace base a la vista privada de contactos:** https://mi7porciento.pages.dev/contactos *(sin fragmento `#<CREDENCIAL>` responde HTTP `403`; la credencial se entrega por separado mediante canal privado local fuera del repositorio y fuera de este informe)*.
- **Repositorio con código completo e historial:** https://github.com/EldeSiempre100/mi7porciento

---

## 1. Conservación de las implementaciones originales

Las dos implementaciones originales permanecen intactas, sin modificaciones ni archivos borrados, en la carpeta separada de referencia (`../referencia/`):
- `referencia/PRUEBA 7% GEMINI` (`HEAD` intacto `c40441f`, despliegue original intacto).
- `referencia/PRUEBA 7% CODEX` (`HEAD` intacto `d1db823`, despliegue original intacto).

La versión consolidada reside de forma independiente en `mi7porciento/`, tomando la base accesible y mobile-first en Cloudflare Pages + D1 de la primera implementación e incorporando el control de acceso `403` mediante token privado en el fragmento de la URL enviado por cabecera `Authorization: Bearer`, junto con todas las defensas antiabuso, resiliencia, tope imponible legal y sincronización comercial.

---

## 2. Cálculo del 7% y tope imponible legal vigente en Chile

- **Tope imponible mensual de salud vigente (año 2026):** **90,0 UF**
  - *Fuente oficial:* Superintendencia de Pensiones, **Resolución Exenta N° 237** del 10 de febrero de 2026.
- **Valor oficial de la UF utilizado:** **$41.678,50** (valor oficial al **31/12/2026**, último día del mes de remuneración conforme a criterio previsional chileno; valor diario del día de consulta 28/12/2026: $41.654,38).
  - *Fuente oficial:* Servicio de Impuestos Internos (SII) y Banco Central de Chile (`https://www.sii.cl/valores_y_fechas/uf/uf2026.htm`).
- **Fecha de consulta:** **28 de diciembre de 2026**.
- **Tope imponible mensual en CLP:** `round(90,0 × 41.678,50)` = **$3.751.065**.
- **Cotización legal máxima obligatoria (7% del tope, redondeado al peso):** `round(3.751.065 × 0,07)` = **$262.575**.
- **Autoridad del servidor:** El navegador muestra el cálculo y la alerta de tope en tiempo real cuando la renta declarada supera `$3.751.065`, y el servidor recalcula siempre el valor antes de persistir en Cloudflare D1 y antes de despachar el aviso por correo.

---

## 3. Informe de pruebas automatizadas y verificaciones en vivo

Todas las pruebas automatizadas se ejecutaron localmente sobre motor SQLite real en memoria (`node:sqlite`) con `npm test` (`tests/verify-all.mjs`), sin escribir datos reales en producción y sin disparar correos reales.

### 3.1 Suite automatizada (`21/21 PASS`)

| ID | Tipo | Descripción de la prueba | Resultado |
|---|---|---|---|
| **F1** | Funcional | Estructura HTML mobile-first en español, marca `Mi 7%`, calculadora en primera pantalla, exactamente 9 campos visibles en orden + 1 casilla de consentimiento vacía por defecto, honeypot oculto, contenedor Turnstile y `robots.txt` excluyendo `/contactos` y `/api/`. | **PASS** |
| **F2** | Funcional | Validación en español indicando cada campo obligatorio faltante, teléfono móvil chileno (`+56 9 XXXX XXXX`), campo 9 opcional y consentimiento obligatorio. | **PASS** |
| **F3** | Funcional | Cálculo del 7% redondeado al peso (`$1.200.000 -> $84.000`, `$2.000.000 -> $140.000`), límite exacto del tope (`$3.751.065 -> $262.575`) y renta sobre el tope (`$5.000.000 -> $262.575` con aviso de fuente y fecha). | **PASS** |
| **F4** | Funcional | Texto literal de consentimiento con `mi7xciento@gmail.com` y aviso de privacidad completo nombrando a todos los terceros (`Isapre/ejecutivo`, `Cloudflare, Inc.`, `Google LLC`, `FormSubmit`) y eliminación efectiva a 12 meses. | **PASS** |
| **F5** | Funcional / Higiene | Escaneo completo del repositorio: 0 nombres de instituciones prohibidas, 0 promesas prohibidas, 0 referencias al correo antiguo, 0 menciones a redes no disponibles y 0 secretos en código. | **PASS** |
| **F6** | Funcional | Configuración centralizada en un único archivo (`public/config.js`) e inyección dinámica en HTML mediante `functions/_middleware.js`. | **PASS** |
| **F7** | Funcional | Estructura exacta de 25 columnas de Google Sheets, 7 estados permitidos, regla de prioridad (`Alta`, `Media`, `Baja`) y reconciliación/reconstrucción desde D1 sin duplicar filas ni sobrescribir las 8 columnas de gestión comercial del equipo. | **PASS** |
| **F8** | Funcional | Flujo completo autorizado: `POST /api/contactos` con Turnstile válido, ID único generado en servidor, recálculo autoritativo ignorando manipulación cliente, despacho de correo desde servidor y consulta JSON/HTML/CSV con credencial válida (`200`). | **PASS** |
| **F9** | Funcional | Purga automática en Cloudflare D1 de contactos con antigüedad igual o superior a 12 meses (`purgeExpiredData`). | **PASS** |
| **N1** | Negativa seguridad | `GET /api/contactos` sin credencial devuelve **`403`** antes de consultar D1 (0 lecturas SQL). | **PASS** |
| **N2** | Negativa seguridad | `GET /contactos` (vista HTML) sin credencial devuelve **`403`**, incluye `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` y `Referrer-Policy: no-referrer`, sin registros ni credenciales. | **PASS** |
| **N3** | Negativa seguridad | Token inválido (`Authorization: Bearer ...`) devuelve **`403`** en `/api/contactos`, `/contactos`, `/api/contactos?formato=csv` y `/api/contactos/sincronizar` sin consultar D1. | **PASS** |
| **N4** | Negativa seguridad | `GET /api/contactos?formato=csv` sin credencial devuelve **`403`**. | **PASS** |
| **N5** | Negativa seguridad | Intento de enviar una credencial válida por query string (`?token=...`) se rechaza con **`403`** para evitar exposición en logs. | **PASS** |
| **N6** | Negativa seguridad | Rutas inexistentes (`/ruta-que-no-existe`, `/contactos/extra`, `/admin`, `/api/no-existe`) devuelven **`404`** estricto y nunca `200` con la portada. | **PASS** |
| **N7** | Negativa antiabuso | Envío `POST /api/contactos` sin token Turnstile o con token Turnstile rechazado por `siteverify` en el servidor devuelve **`403`** y no inserta filas. | **PASS** |
| **N8** | Negativa antiabuso | Envío con campo Honeypot completado devuelve **`400`** y no inserta filas. | **PASS** |
| **N9** | Negativa no duplicidad | Reenvío repetido del mismo formulario (con la misma `idempotency_key` o el mismo contenido dentro de la ventana de deduplicación) no crea filas duplicadas en D1 ni dispara un segundo correo. | **PASS** |
| **N10** | Negativa resiliencia | Fallo del proveedor de correo y de Google Sheets (`503`): el contacto **queda guardado en D1** (`201`), marcado `pendiente` / `sheets_sincronizado = 0` con espera creciente (backoff exponencial), y al recuperarse el servicio la cola envía el correo y sincroniza Sheets sin duplicar registros. | **PASS** |
| **N11** | Negativa antiabuso | Límites de envíos por teléfono (24 h) y por IP (15 min) rechazan excesos con **`429 Too Many Requests`**. | **PASS** |
| **N12** | Negativa seguridad | Métodos HTTP no autorizados (`PATCH` en `/api/contactos`, `POST` en `/contactos`) devuelven **`403`**. | **PASS** |

### 3.2 Verificación HTTP en vivo sobre `https://mi7porciento.pages.dev` (sin escribir contactos de prueba)

| Petición verificada contra producción | Resultado observado |
|---|---|
| `GET https://mi7porciento.pages.dev/` | `HTTP 200` |
| `GET https://mi7porciento.pages.dev/privacidad` | `HTTP 200` |
| `GET https://mi7porciento.pages.dev/robots.txt` | `HTTP 200` (`Disallow: /contactos`, `Disallow: /api/`) |
| `GET https://mi7porciento.pages.dev/ruta-inexistente` | `HTTP 404` (no sirve la portada con `200`) |
| `GET https://mi7porciento.pages.dev/api/no-existe` | `HTTP 404` |
| `GET https://mi7porciento.pages.dev/contactos` (sin credencial) | `HTTP 403` (`X-Robots-Tag: noindex...`, `Referrer-Policy: no-referrer`) |
| `GET https://mi7porciento.pages.dev/contactos` (token inválido) | `HTTP 403` |
| `GET https://mi7porciento.pages.dev/api/contactos` (sin credencial) | `HTTP 403` |
| `GET https://mi7porciento.pages.dev/api/contactos?formato=csv` (sin credencial) | `HTTP 403` |
| `GET https://mi7porciento.pages.dev/api/contactos?token=<valido>` (en URL) | `HTTP 403` |
| `POST https://mi7porciento.pages.dev/api/contactos` (sin Turnstile válido) | `HTTP 403` |
| `GET https://mi7porciento.pages.dev/api/contactos` (con `Authorization: Bearer` válido) | `HTTP 200` (`total: 0`, base limpia en producción) |
| `GET https://mi7porciento.pages.dev/api/contactos?formato=csv` (con `Authorization: Bearer` válido) | `HTTP 200` (`text/csv` con las 25 columnas) |
| `GET https://mi7porciento-cron.g-garrido0.workers.dev/` | `HTTP 403` (sin endpoints públicos) |

---

## 4. Planilla Google Sheets (Sección 7) y pasos pendientes en `mi7xciento@gmail.com`

Conforme a la instrucción estricta de **no utilizar cuentas personales como destino por defecto** ni simular conexiones contra `mi7xciento@gmail.com` sin sesión autorizada de esa cuenta, se dejó preparada toda la automatización lista para activarse bajo `mi7xciento@gmail.com`:

- **Plantilla CSV de estructura inmediata (25 columnas exactas en orden):** `integrations/plantilla_google_sheets_mi7porciento.csv`
- **Script completo de creación privada, permisos, sincronización idempotente sin pisar gestión, avisos Gmail y purga a 12 meses:** `integrations/google-apps-script/Code.gs`

### Estado actual e intervención humana requerida
1. **Estado mientras se completa la autorización:** Operativo y sin pérdida de datos. Todo contacto enviado en `https://mi7porciento.pages.dev` se valida con Turnstile, se guarda de inmediato en Cloudflare D1 (`mi7porciento-db`) y queda marcado con `aviso_estado = 'pendiente'` y `sheets_sincronizado = 0`, siendo reintentado automáticamente por `mi7porciento-cron` cada 10 minutos.
2. **Paso humano 1 (Google Sheets + Gmail oficial en `mi7xciento@gmail.com`, ~3 minutos):**
   - Iniciar sesión en Google como `mi7xciento@gmail.com` y abrir `https://script.google.com`.
   - Crear un proyecto con `integrations/google-apps-script/Code.gs`.
   - Definir en *Propiedades de secuencia de comandos*:
     - `GOOGLE_WEBHOOK_SECRET` (entregado en el archivo privado local fuera del repositorio).
     - `EQUIPO_EDITORES_EMAILS` con los correos de Gonzalo y Carolina separados por coma.
   - Ejecutar `inicializarPlanillaYTriggers()` (crea la carpeta privada `Mi 7% - Gestión Comercial`, la planilla privada `Mi 7% - Contactos y Gestión Comercial` con las 25 columnas, selector de los 7 estados permitidos, acceso restringido a Gonzalo y Carolina, y el trigger diario de borrado a 12 meses en Sheets y Gmail).
   - Implementar como *Aplicación web* y cargar su URL `/exec` en Cloudflare (`GOOGLE_APPS_SCRIPT_URL`) tanto en Pages (`mi7porciento`) como en `worker-cron`.
   - En la vista privada `/contactos#<CREDENCIAL>`, pulsar **«Reconstruir Google Sheets»** y **«Reintentar pendientes»**.
3. **Paso humano 2 (Opcional — FormSubmit):**
   - Si se opta por mantener habilitado el canal secundario FormSubmit hacia `mi7xciento@gmail.com`, confirmar el correo de activación que FormSubmit envía a `mi7xciento@gmail.com` en el primer envío real. Si se prefiere operar exclusivamente con el canal directo Gmail de Apps Script (recomendado para garantizar purga automatizada a 12 meses sin copias en tránsito externo), configurar `DISABLE_FORMSUBMIT=true` en Cloudflare.

---

## 5. Lista de servicios gratuitos utilizados y verificación comercial (Presupuesto USD 0)

1. **Cloudflare Pages (Plan Free — USD 0):** Admite uso comercial (*Cloudflare Self-Serve Subscription Agreement*).
2. **Cloudflare D1 (Plan Free — USD 0):** Admite uso comercial (*Cloudflare Self-Serve Subscription Agreement*).
3. **Cloudflare Turnstile (Plan Free — USD 0):** Admite uso comercial (*Cloudflare Turnstile Terms*, hasta 20 widgets gratuitos con validaciones ilimitadas).
4. **Cloudflare Workers + Cron Triggers (Plan Free — USD 0):** Admite uso comercial (*Cloudflare Self-Serve Subscription Agreement*).
5. **Google Sheets, Google Drive, Gmail y Google Apps Script bajo `mi7xciento@gmail.com` (Cuenta gratuita — USD 0):** Admite uso comercial propio (*Google Terms of Service* / *Google Drive Additional Terms*; el usuario mantiene titularidad y derechos de explotación comercial sobre sus documentos y registros).
6. **FormSubmit (`formsubmit.co` — Plan gratuito — USD 0):** Admite uso comercial (*FormSubmit Privacy Policies | Terms of Services*, Devro LABS). Se documenta su retención técnica propia y se entrega como alternativa integrada el despacho directo vía Google Apps Script + Gmail bajo `mi7xciento@gmail.com`.
7. **GitHub Free (Plan Free — USD 0):** Admite uso comercial para repositorios de código públicos y privados (*GitHub Terms of Service*).
