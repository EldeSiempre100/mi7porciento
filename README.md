# Mi 7% (`Mi7porciento`) — Versión Consolidada

Página pública de captación en español para Chile, diseñada primero para teléfono móvil, que calcula en tiempo real la cotización legal obligatoria del **7% de salud** aplicando el tope imponible legal vigente, valida envíos con **Cloudflare Turnstile** en el servidor, almacena cada contacto con consentimiento auditable en **Cloudflare D1** como fuente primaria única de verdad, protege la lectura y exportación mediante credencial privada (`403` sin credencial o con credencial inválida), despacha avisos desde el servidor con reintentos exponenciales y sincroniza de forma idempotente hacia **Google Sheets** sin sobrescribir la gestión comercial del equipo.

- **Marca oficial:** Mi 7% (`Mi7porciento`)
- **Correo oficial de destino y privacidad:** `mi7xciento@gmail.com`
- **URL pública en producción (HTTPS):** https://mi7porciento.pages.dev
- **Aviso de privacidad independiente:** https://mi7porciento.pages.dev/privacidad
- **Vista privada de contactos (exige `#<CREDENCIAL>` en fragmento, sin ella responde `403`):** https://mi7porciento.pages.dev/contactos
- **Repositorio de código fuente:** https://github.com/EldeSiempre100/mi7porciento

> **Nota de seguridad:** La credencial privada de acceso a `/contactos` jamás se almacena en el repositorio, en el HTML/JS del cliente ni en los informes. Se entrega por separado mediante canal privado y se configura en Cloudflare como secreto cifrado (`CONTACTS_VIEW_TOKEN`).

---

## 1. Arquitectura serverless (USD 0, sin laptop ni servidor propio)

1. **Cloudflare Pages + Pages Functions (`public/` y `functions/`):**
   - Sirve los activos estáticos, inyecta dinámicamente los parámetros de `public/config.js`, responde `404` estricto ante cualquier ruta inexistente y ejecuta la API serverless.
2. **Cloudflare D1 (`mi7porciento-db`):**
   - Fuente primaria y única de verdad de los contactos (`contactos`), bitácora de intentos de notificación (`aviso_historial`) y control de tasa antiabuso (`rate_limit_attempts`).
3. **Cloudflare Worker con Cron Trigger (`worker-cron/`, cada 10 minutos `*/10 * * * *`):**
   - Corre de forma autónoma en la nube de Cloudflare sin depender de ningún equipo encendido:
     - Reintenta avisos de correo pendientes con espera creciente (backoff exponencial).
     - Reintenta sincronizaciones pendientes con Google Sheets sin crear filas duplicadas.
     - Ejecuta la eliminación automática de registros que cumplan el plazo máximo de conservación de 12 meses.
4. **Google Sheets + Google Apps Script (`integrations/google-apps-script/Code.gs`):**
   - Interfaz privada de gestión comercial bajo la cuenta oficial `mi7xciento@gmail.com` para Gonzalo y Carolina, sincronizada y reconstruible en cualquier momento desde D1 sin pisar las columnas editadas por el equipo.

---

## 2. Cálculo del 7% y tope imponible legal vigente en Chile

El cálculo se muestra en vivo en el navegador y **se recalcula autoritativamente en el servidor** antes de guardar en D1 y antes de enviar el aviso.

| Parámetro | Valor aplicado | Fuente oficial y fecha de consulta |
|---|---|---|
| Tasa obligatoria de salud | **7%** | D.F.L. N° 1 de Salud / D.L. N° 3.500 |
| Tope imponible mensual de salud 2026 | **90,0 UF** | Superintendencia de Pensiones, **Resolución Exenta N° 237** (10 de febrero de 2026) |
| Valor oficial UF aplicado | **$41.678,50** (al 31/12/2026) | Servicio de Impuestos Internos (SII) y Banco Central de Chile (`sii.cl/valores_y_fechas/uf/uf2026.htm`), criterio previsional de último día del mes para remuneraciones de diciembre de 2026 *(UF del día de consulta 28/12/2026: $41.654,38)* |
| Fecha de consulta | **28 de diciembre de 2026** | Verificado directamente sobre tabla anual UF 2026 del SII y resolución vigente de la Superintendencia de Pensiones |
| Tope imponible mensual en pesos | **$3.751.065** | `round(90,0 × 41.678,50)` |
| Cotización legal máxima del 7% (topada) | **$262.575** | `round(3.751.065 × 0,07)` (redondeo al peso chileno) |

Cuando la renta declarada supera `$3.751.065`, tanto la calculadora en vivo como la pantalla de confirmación aplican el tope legal (`$262.575`) e informan en pantalla el valor del tope, su fuente y la fecha de consulta.

---

## 3. Configuración centralizada

Todos los parámetros no secretos residen en un único archivo:

- `public/config.js`

Incluye: correo oficial de destino y privacidad, identificador público (`siteKey`) de Cloudflare Turnstile, parámetros del tope imponible legal, nombre de carpeta en Drive y planilla de Google Sheets, las 25 columnas y estados permitidos, umbrales antiabuso, política de reintentos y plazo de retención.

**Cómo cambiar de cuenta de correo:**
1. Editar `CORREO_OFICIAL` en `public/config.js`.
2. Ejecutar `npm run deploy`.

Variables secretas en Cloudflare Pages / Worker (nunca en código ni en Git):
- `CONTACTS_VIEW_TOKEN`: credencial privada (64 caracteres hexadecimales) exigida en `Authorization: Bearer <token>` para `/contactos`, `/api/contactos`, `/api/contactos?formato=csv` y `/api/contactos/sincronizar`.
- `TURNSTILE_SECRET_KEY`: clave secreta del widget Cloudflare Turnstile para validación `siteverify` en el servidor.
- `IP_HASH_SALT`: sal aleatoria para resumir IPs con SHA-256 en el control de tasa sin guardar IPs en claro.
- `GOOGLE_WEBHOOK_SECRET`: secreto compartido para autenticar llamadas hacia Google Apps Script bajo `mi7xciento@gmail.com`.
- `GOOGLE_APPS_SCRIPT_URL` *(se agrega al completar la autorización en la cuenta oficial)*: URL `/exec` del Web App desplegado en `script.google.com` bajo `mi7xciento@gmail.com`.

---

## 4. Servicios gratuitos usados y verificación de uso comercial

Presupuesto adicional: **USD 0**. Todos los servicios operan en su nivel gratuito y permiten uso comercial:

| Servicio | Plan / Costo | ¿Permite uso comercial? | Verificación contractual |
|---|---|---|---|
| **Cloudflare Pages** | Free (USD 0) | **Sí** | *Cloudflare Self-Serve Subscription Agreement*: sin restricción de actividad comercial en planes gratuitos (ancho de banda estático ilimitado y hasta 100.000 invocaciones/día de Functions). |
| **Cloudflare D1** | Free (USD 0) | **Sí** | *Cloudflare Self-Serve Subscription Agreement*: almacenamiento SQLite serverless comercial permitido dentro de cuotas gratuitas (hasta 5 GB). |
| **Cloudflare Turnstile** | Free (USD 0) | **Sí** | *Cloudflare Turnstile Terms*: hasta 20 widgets gratuitos por cuenta con verificaciones ilimitadas para sitios comerciales. |
| **Cloudflare Workers Cron** | Free (USD 0) | **Sí** | *Cloudflare Self-Serve Subscription Agreement*: Cron Triggers incluidos en el plan gratuito (144 ejecuciones/día a intervalos de 10 min). |
| **Google Sheets / Drive / Gmail / Apps Script** | Cuenta Google gratuita `mi7xciento@gmail.com` (USD 0) | **Sí** | *Google Terms of Service* y *Google Drive Additional Terms*: el titular conserva la propiedad intelectual y el derecho de uso comercial de sus archivos y gestión propia (sin SLA empresarial). |
| **FormSubmit (`formsubmit.co`)** | Gratuito (USD 0) | **Sí** (con observaciones técnicas) | *FormSubmit Privacy Policies & Terms of Services* (Devro LABS): permite formularios comerciales. **Observación de seguridad y retención:** requiere confirmación humana inicial por correo y conserva historial técnico en servidores del proveedor; por ello se recomienda priorizar el canal directo **Google Apps Script + Gmail** incluido en `integrations/google-apps-script/Code.gs`, donde el trigger diario purga automáticamente a los 12 meses tanto la fila en Sheets como el correo en Gmail. |
| **GitHub Free** | Free (USD 0) | **Sí** | *GitHub Terms of Service*: permite repositorios públicos y privados para proyectos comerciales (la restricción comercial de GitHub aplica solo a *GitHub Pages*, que no se usa aquí). |

---

## 5. Pasos pendientes que requieren intervención humana en `mi7xciento@gmail.com`

Mientras estos pasos no se completen, **ningún contacto se pierde**: Cloudflare D1 guarda todos los registros de inmediato y mantiene `aviso_estado = 'pendiente'` y `sheets_sincronizado = 0` listos para reintento y reconstrucción íntegra.

1. **Autorizar Google Sheets privado y despacho Gmail bajo `mi7xciento@gmail.com`:**
   - Iniciar sesión en Google exclusivamente con `mi7xciento@gmail.com`.
   - Abrir https://script.google.com, crear un proyecto nuevo y pegar el contenido íntegro de `integrations/google-apps-script/Code.gs`.
   - En **Configuración del proyecto → Propiedades de secuencia de comandos**, agregar:
     - `GOOGLE_WEBHOOK_SECRET`: el valor entregado en el archivo privado local fuera del repositorio.
     - `EQUIPO_EDITORES_EMAILS`: los correos de Gonzalo y Carolina separados por coma.
   - Ejecutar una vez la función `inicializarPlanillaYTriggers` y aceptar los permisos de Drive, Sheets y Gmail de la cuenta `mi7xciento@gmail.com`. Esto crea automáticamente la carpeta privada `Mi 7% - Gestión Comercial`, la planilla `Mi 7% - Contactos y Gestión Comercial` con las **25 columnas exactas** y validación de estados, restringe el acceso a Gonzalo y Carolina e instala el trigger diario de eliminación a 12 meses en Sheets y Gmail.
   - Hacer clic en **Implementar → Nueva implementación → Aplicación web** (`Ejecutar como: Yo (mi7xciento@gmail.com)`, `Quién tiene acceso: Cualquier persona` — el código valida `GOOGLE_WEBHOOK_SECRET` en tiempo constante antes de cualquier acción) y copiar la URL `https://script.google.com/macros/s/.../exec`.
   - Registrar esa URL en Cloudflare:
     ```bash
     npx wrangler pages secret put GOOGLE_APPS_SCRIPT_URL --project-name mi7porciento
     npx wrangler secret put GOOGLE_APPS_SCRIPT_URL --config worker-cron/wrangler.toml
     ```
   - Abrir la vista privada `/contactos#<CREDENCIAL>` y pulsar **«Reconstruir Google Sheets»** y **«Reintentar pendientes»** para volcar de inmediato cualquier contacto acumulado en D1.

2. **Alternativa / respaldo FormSubmit (`mi7xciento@gmail.com`):**
   - Si se desea usar FormSubmit además o en lugar de Gmail vía Apps Script, abrir la bandeja de `mi7xciento@gmail.com` tras el primer envío real y hacer clic en el botón **Activate Form** del correo enviado por FormSubmit. Si se utiliza únicamente Apps Script + Gmail (recomendado para control total de eliminación a 12 meses), definir `DISABLE_FORMSUBMIT=true` en Cloudflare.

---

## 6. Ejecución de pruebas automatizadas

Las pruebas corren localmente sobre SQLite en memoria (`node:sqlite`) sin escribir datos reales ni disparar correos reales:

```bash
npm test
```
