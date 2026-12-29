import { CONFIG, buildConsentText } from "./config.js";

export const CONSENT_VERSION = CONFIG.privacidad.versionConsentimiento;
export const CONSENT_TEXT = buildConsentText(CONFIG.correos.contactoPrivacidad);
export const VALID_TIEMPO_OPTIONS = CONFIG.formulario.opcionesTiempo;
export const VALID_DESCUENTO_OPTIONS = CONFIG.formulario.opcionesDescuento;
export const VALID_ADICIONAL_OPTIONS = CONFIG.formulario.opcionesAdicional;

/**
 * Formatea un entero en pesos chilenos con puntos de miles y sin decimales.
 * Ejemplo: 84000 -> "$84.000", 140000 -> "$140.000"
 */
export function formatPesos(amount) {
  const rounded = Math.round(Number(amount) || 0);
  const absStr = Math.abs(rounded)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return (rounded < 0 ? "-$" : "$") + absStr;
}

/**
 * Formatea solo los dígitos con puntos de miles para el campo de entrada.
 * Ejemplo: "1200000" -> "1.200.000"
 */
export function formatMilesDigits(digitsOnly) {
  const clean = String(digitsOnly || "")
    .replace(/\D/g, "")
    .replace(/^0+(?=\d)/, "");
  if (!clean) return "";
  return clean.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/**
 * Parsea la renta imponible declarada aceptando puntos de miles y sin decimales.
 * Rechaza comas decimales o letras.
 */
export function parseRentaInput(rawValue) {
  const trimmed = String(rawValue ?? "").trim();
  if (!trimmed) {
    return { valid: false, empty: true, value: 0 };
  }
  const withoutCurrency = trimmed.replace(/^\$\s*/, "").trim();
  if (!/^[\d.]+$/.test(withoutCurrency)) {
    return { valid: false, empty: false, hasInvalidChars: true, value: 0 };
  }
  const digits = withoutCurrency.replace(/\./g, "");
  if (!digits || !/^\d+$/.test(digits)) {
    return { valid: false, empty: false, hasInvalidChars: true, value: 0 };
  }
  const numeric = Number(digits);
  if (
    !Number.isSafeInteger(numeric) ||
    numeric <= 0 ||
    numeric > CONFIG.formulario.maxRentaDeclaradaClp
  ) {
    return { valid: false, empty: false, value: 0 };
  }
  return { valid: true, empty: false, value: numeric };
}

/**
 * Calcula el detalle del 7% legal aplicando el tope imponible vigente en Chile
 * y redondeando al peso chileno más cercano.
 *
 * - Si renta <= topeClp ($3.751.065 = 90,0 UF): 7% de la renta declarada.
 * - Si renta > topeClp: 7% del tope imponible legal ($262.575).
 */
export function calcularDetalleCotizacionSalud(rentaImponible) {
  const renta = Number(rentaImponible);
  const topeCfg = CONFIG.topeImponibleSalud;
  if (!Number.isFinite(renta) || renta <= 0) {
    return {
      rentaDeclarada: 0,
      rentaImponibleAplicada: 0,
      topado: false,
      topeClp: topeCfg.topeClp,
      topeUf: topeCfg.topeUf,
      sietePorciento: 0,
      sietePorcientoFormateado: "$0",
      mensajeTope: ""
    };
  }

  const rentaRedondeada = Math.round(renta);
  const topado = rentaRedondeada > topeCfg.topeClp;
  const baseAplicada = topado ? topeCfg.topeClp : rentaRedondeada;
  const sietePorciento = Math.round(
    (baseAplicada * topeCfg.tasaCotizacionPorcentaje) / 100
  );

  const valorUfTexto = topeCfg.valorUfClp
    .toFixed(2)
    .replace(".", ",")
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");

  const mensajeTope = topado
    ? `Tope imponible legal aplicado: tu renta declarada supera el límite mensual vigente en Chile de ${topeCfg.topeUf.toFixed(1).replace(".", ",")} UF (${formatPesos(topeCfg.topeClp)}, calculado con UF oficial de $${valorUfTexto} al ${topeCfg.fechaReferenciaUf} según Superintendencia de Pensiones y SII, consultado el ${topeCfg.fechaConsulta}). Por ley, la cotización obligatoria del 7% se calcula sobre ese tope (${formatPesos(sietePorciento)}).`
    : "";

  return {
    rentaDeclarada: rentaRedondeada,
    rentaImponibleAplicada: baseAplicada,
    topado,
    topeClp: topeCfg.topeClp,
    topeUf: topeCfg.topeUf,
    sietePorciento,
    sietePorcientoFormateado: formatPesos(sietePorciento),
    mensajeTope
  };
}

/**
 * Calcula el 7% legal en CLP (entero redondeado al peso, con tope imponible legal).
 * Controles:
 * - 1.200.000 -> 84.000 ($84.000)
 * - 2.000.000 -> 140.000 ($140.000)
 * - 5.000.000 -> 262.575 ($262.575, topado a 90,0 UF = $3.751.065)
 */
export function calcularSietePorciento(rentaImponible) {
  return calcularDetalleCotizacionSalud(rentaImponible).sietePorciento;
}

/**
 * Calcula la prioridad comercial inicial según la regla de negocio (Sección 7):
 * - Alta: si el tramo de descuento por salud es el más alto ("Más de $180.000")
 *   y además hay pago adicional de bolsillo.
 * - Media: si el descuento es alto ("Más de $180.000") sin pago adicional.
 * - Baja: en el resto de los casos.
 */
export function calcularPrioridadComercial(descuentoSaludMes, pagoAdicionalBolsillo) {
  const esDescuentoMasAlto =
    descuentoSaludMes === CONFIG.formulario.tramoDescuentoMasAlto;
  if (!esDescuentoMasAlto) {
    return "Baja";
  }
  const tienePagoAdicional =
    CONFIG.formulario.tramosConPagoAdicionalBolsillo.includes(pagoAdicionalBolsillo);
  return tienePagoAdicional ? "Alta" : "Media";
}

/**
 * Valida teléfono WhatsApp chileno: +56 9 y ocho dígitos más (9 dígitos empezando en 9).
 */
export function parseTelefonoChileno(rawValue) {
  const trimmed = String(rawValue ?? "").trim();
  if (!trimmed) {
    return { valid: false, empty: true, formatted: "" };
  }
  const compact = trimmed.replace(/[\s\-()]/g, "");
  const match = compact.match(/^(?:\+?56)?(9\d{8})$/);
  if (!match) {
    return { valid: false, empty: false, formatted: "" };
  }
  const nineDigits = match[1];
  const formatted = `+56 9 ${nineDigits.slice(1, 5)} ${nineDigits.slice(5, 9)}`;
  return { valid: true, empty: false, nineDigits, formatted };
}

/**
 * Valida los 9 campos y el consentimiento en español indicando qué campo falta o es inválido.
 */
export function validateLeadPayload(raw) {
  const errors = {};
  const maxLen = CONFIG.formulario.maxLongitudTexto;

  // 1. Teléfono
  const tel = parseTelefonoChileno(raw?.telefono);
  if (tel.empty) {
    errors.telefono = "Falta el campo obligatorio: Teléfono.";
  } else if (!tel.valid) {
    errors.telefono =
      "El campo Teléfono debe tener nueve dígitos empezando en 9 (WhatsApp chileno: +56 9 XXXX XXXX).";
  }

  // 2. Renta imponible mensual declarada
  const renta = parseRentaInput(raw?.renta_imponible);
  if (renta.empty) {
    errors.renta_imponible =
      "Falta el campo obligatorio: Renta imponible mensual declarada.";
  } else if (!renta.valid) {
    errors.renta_imponible =
      "El campo Renta imponible mensual declarada debe ser un monto mayor a cero en pesos chilenos y sin decimales.";
  }

  // 3. Nombre completo
  const nombre = String(raw?.nombre_completo ?? "").trim();
  if (!nombre) {
    errors.nombre_completo = "Falta el campo obligatorio: Nombre completo.";
  } else if (nombre.length > maxLen) {
    errors.nombre_completo = `El campo Nombre completo no puede superar ${maxLen} caracteres.`;
  }

  // 4. Isapre actual
  const isapre = String(raw?.isapre_actual ?? "").trim();
  if (!isapre) {
    errors.isapre_actual = "Falta el campo obligatorio: Isapre actual.";
  } else if (isapre.length > maxLen) {
    errors.isapre_actual = `El campo Isapre actual no puede superar ${maxLen} caracteres.`;
  }

  // 5. Tiempo en esa isapre
  const tiempo = String(raw?.tiempo_isapre ?? "").trim();
  if (!tiempo) {
    errors.tiempo_isapre = "Falta el campo obligatorio: Tiempo en esa isapre.";
  } else if (!VALID_TIEMPO_OPTIONS.includes(tiempo)) {
    errors.tiempo_isapre =
      "Selecciona una opción válida en Tiempo en esa isapre.";
  }

  // 6. Descuento por salud al mes
  const descuento = String(raw?.descuento_salud_mes ?? "").trim();
  if (!descuento) {
    errors.descuento_salud_mes =
      "Falta el campo obligatorio: Descuento por salud al mes.";
  } else if (!VALID_DESCUENTO_OPTIONS.includes(descuento)) {
    errors.descuento_salud_mes =
      "Selecciona un tramo válido en Descuento por salud al mes.";
  }

  // 7. Pago adicional de tu bolsillo por el plan
  const adicional = String(raw?.pago_adicional_bolsillo ?? "").trim();
  if (!adicional) {
    errors.pago_adicional_bolsillo =
      "Falta el campo obligatorio: Pago adicional de tu bolsillo por el plan.";
  } else if (!VALID_ADICIONAL_OPTIONS.includes(adicional)) {
    errors.pago_adicional_bolsillo =
      "Selecciona un tramo válido en Pago adicional de tu bolsillo por el plan.";
  }

  // 8. Comuna y clínica donde te atiendes habitualmente
  const comunaClinica = String(raw?.comuna_clinica_habitual ?? "").trim();
  if (!comunaClinica) {
    errors.comuna_clinica_habitual =
      "Falta el campo obligatorio: Comuna y clínica donde te atiendes habitualmente.";
  } else if (comunaClinica.length > maxLen) {
    errors.comuna_clinica_habitual =
      `El campo Comuna y clínica donde te atiendes habitualmente no puede superar ${maxLen} caracteres.`;
  }

  // 9. Clínicas de preferencia (opcional)
  const clinicasPreferencia = String(raw?.clinicas_preferencia ?? "").trim();
  if (clinicasPreferencia.length > maxLen) {
    errors.clinicas_preferencia =
      `El campo Clínicas de preferencia no puede superar ${maxLen} caracteres.`;
  }

  // Consentimiento obligatorio
  const consentimiento = raw?.consentimiento === true;
  if (!consentimiento) {
    errors.consentimiento =
      "Falta aceptar la casilla obligatoria de consentimiento de tratamiento de datos.";
  }

  const isValid = Object.keys(errors).length === 0;
  const cotizacion = renta.valid
    ? calcularDetalleCotizacionSalud(renta.value)
    : calcularDetalleCotizacionSalud(0);

  return {
    isValid,
    errors,
    cleaned: isValid
      ? {
          telefono: tel.formatted,
          renta_imponible: renta.value,
          renta_formateada: formatPesos(renta.value),
          renta_imponible_aplicada: cotizacion.rentaImponibleAplicada,
          renta_topada: cotizacion.topado,
          tope_imponible_clp: cotizacion.topeClp,
          siete_porciento: cotizacion.sietePorciento,
          siete_porciento_formateado: cotizacion.sietePorcientoFormateado,
          mensaje_tope: cotizacion.mensajeTope,
          nombre_completo: nombre,
          isapre_actual: isapre,
          tiempo_isapre: tiempo,
          descuento_salud_mes: descuento,
          pago_adicional_bolsillo: adicional,
          comuna_clinica_habitual: comunaClinica,
          clinicas_preferencia: clinicasPreferencia,
          prioridad_inicial: calcularPrioridadComercial(descuento, adicional),
          consentimiento: true,
          consentimiento_version: CONSENT_VERSION,
          consentimiento_texto: buildConsentText(CONFIG.correos.contactoPrivacidad)
        }
      : null
  };
}

function createSubmissionIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
}

// Inicialización en navegador
if (typeof document !== "undefined") {
  initBrowserApp();
}

function initBrowserApp() {
  // Sincronizar marca, correo y texto de consentimiento desde el archivo único config.js
  const privacyEmail = CONFIG.correos.contactoPrivacidad;
  document.querySelectorAll("[data-config-email]").forEach((el) => {
    el.textContent = privacyEmail;
    if (el.tagName === "A") {
      el.setAttribute("href", `mailto:${privacyEmail}`);
    }
  });
  document.querySelectorAll("[data-config-brand]").forEach((el) => {
    el.textContent = CONFIG.marca.nombre;
  });
  const consentSpan = document.querySelector("[data-config-consent]");
  if (consentSpan) {
    consentSpan.textContent = buildConsentText(privacyEmail);
  }

  const form = document.getElementById("lead-form");
  if (!form) return;

  const campoTelefono = document.getElementById("campo-telefono");
  const campoRenta = document.getElementById("campo-renta");
  const resultadoSiete = document.getElementById("resultado-siete");
  const avisoTopeImponible = document.getElementById("aviso-tope-imponible");
  const campoConsentimiento = document.getElementById("campo-consentimiento");
  const campoHoneypot = document.getElementById("campo-sitio-web-empresa");
  const resumenErrores = document.getElementById("resumen-errores");
  const btnEnviar = document.getElementById("btn-enviar");
  const vistaFormulario = document.getElementById("vista-formulario");
  const vistaConfirmacion = document.getElementById("vista-confirmacion");
  const btnNuevaConsulta = document.getElementById("btn-nueva-consulta");
  const grupoTurnstile = document.getElementById("grupo-turnstile");
  const errorTurnstile = document.getElementById("error-turnstile");
  const turnstileSlot = document.getElementById("turnstile-widget");

  // Casilla de consentimiento siempre desmarcada al iniciar
  campoConsentimiento.checked = false;
  let consentimientoTimestampUtc = null;
  let currentIdempotencyKey = createSubmissionIdempotencyKey();
  let turnstileToken = "";
  let turnstileWidgetId = null;

  function clearTurnstileError() {
    if (!grupoTurnstile || !errorTurnstile) return;
    grupoTurnstile.classList.remove("has-error");
    errorTurnstile.textContent = "";
    errorTurnstile.hidden = true;
  }

  function initTurnstileWidget() {
    if (!turnstileSlot) return;
    turnstileSlot.setAttribute("data-sitekey", CONFIG.turnstile.siteKey);
    if (
      typeof window !== "undefined" &&
      window.turnstile &&
      typeof window.turnstile.render === "function"
    ) {
      if (turnstileWidgetId !== null) {
        return;
      }
      turnstileWidgetId = window.turnstile.render(turnstileSlot, {
        sitekey: CONFIG.turnstile.siteKey,
        theme: CONFIG.turnstile.theme,
        callback(token) {
          turnstileToken = token || "";
          clearTurnstileError();
        },
        "expired-callback"() {
          turnstileToken = "";
        },
        "error-callback"() {
          turnstileToken = "";
        }
      });
    }
  }

  initTurnstileWidget();
  const turnstilePoll = setInterval(() => {
    if (turnstileWidgetId !== null) {
      clearInterval(turnstilePoll);
      return;
    }
    initTurnstileWidget();
  }, 250);
  setTimeout(() => clearInterval(turnstilePoll), 15000);

  campoConsentimiento.addEventListener("change", () => {
    consentimientoTimestampUtc = campoConsentimiento.checked
      ? new Date().toISOString()
      : null;
    clearFieldError("consentimiento");
  });

  const fieldMap = {
    telefono: {
      input: campoTelefono,
      group: document.getElementById("grupo-telefono"),
      error: document.getElementById("error-telefono")
    },
    renta_imponible: {
      input: campoRenta,
      group: document.getElementById("grupo-renta"),
      error: document.getElementById("error-renta")
    },
    nombre_completo: {
      input: document.getElementById("campo-nombre"),
      group: document.getElementById("grupo-nombre"),
      error: document.getElementById("error-nombre")
    },
    isapre_actual: {
      input: document.getElementById("campo-isapre"),
      group: document.getElementById("grupo-isapre"),
      error: document.getElementById("error-isapre")
    },
    tiempo_isapre: {
      input: document.getElementById("campo-tiempo"),
      group: document.getElementById("grupo-tiempo"),
      error: document.getElementById("error-tiempo")
    },
    descuento_salud_mes: {
      input: document.getElementById("campo-descuento"),
      group: document.getElementById("grupo-descuento"),
      error: document.getElementById("error-descuento")
    },
    pago_adicional_bolsillo: {
      input: document.getElementById("campo-adicional"),
      group: document.getElementById("grupo-adicional"),
      error: document.getElementById("error-adicional")
    },
    comuna_clinica_habitual: {
      input: document.getElementById("campo-comuna-clinica"),
      group: document.getElementById("grupo-comuna-clinica"),
      error: document.getElementById("error-comuna-clinica")
    },
    consentimiento: {
      input: campoConsentimiento,
      group: document.getElementById("grupo-consentimiento"),
      error: document.getElementById("error-consentimiento")
    }
  };

  function clearFieldError(key) {
    const entry = fieldMap[key];
    if (!entry) return;
    entry.group.classList.remove("has-error");
    entry.input.removeAttribute("aria-invalid");
    entry.error.textContent = "";
    entry.error.hidden = true;
  }

  function updateCalculadoraEnVivo() {
    const parsed = parseRentaInput(campoRenta.value);
    if (parsed.valid) {
      const detalle = calcularDetalleCotizacionSalud(parsed.value);
      resultadoSiete.textContent = detalle.sietePorcientoFormateado;
      if (avisoTopeImponible) {
        if (detalle.topado) {
          avisoTopeImponible.textContent = detalle.mensajeTope;
          avisoTopeImponible.hidden = false;
        } else {
          avisoTopeImponible.textContent = "";
          avisoTopeImponible.hidden = true;
        }
      }
    } else {
      resultadoSiete.textContent = "$0";
      if (avisoTopeImponible) {
        avisoTopeImponible.textContent = "";
        avisoTopeImponible.hidden = true;
      }
    }
  }

  // Formateo con puntos de miles mientras se escribe manteniendo la posición del cursor
  campoRenta.addEventListener("input", () => {
    const raw = campoRenta.value;
    if (/^[\d.\s$]*$/.test(raw)) {
      const selectionStart = campoRenta.selectionStart ?? raw.length;
      const digitsBeforeCursor = raw
        .slice(0, selectionStart)
        .replace(/\D/g, "").length;
      const allDigits = raw.replace(/\D/g, "");
      const formatted = formatMilesDigits(allDigits);

      if (formatted !== raw) {
        campoRenta.value = formatted;
        let newCursorPos = 0;
        let seenDigits = 0;
        while (newCursorPos < formatted.length && seenDigits < digitsBeforeCursor) {
          if (/\d/.test(formatted[newCursorPos])) {
            seenDigits += 1;
          }
          newCursorPos += 1;
        }
        try {
          campoRenta.setSelectionRange(newCursorPos, newCursorPos);
        } catch {
          // Ignorar si no soporta setSelectionRange
        }
      }
    }
    clearFieldError("renta_imponible");
    updateCalculadoraEnVivo();
  });

  Object.entries(fieldMap).forEach(([key, entry]) => {
    if (key === "renta_imponible" || key === "consentimiento") return;
    const evtName = entry.input.tagName === "SELECT" ? "change" : "input";
    entry.input.addEventListener(evtName, () => clearFieldError(key));
  });

  campoTelefono.addEventListener("blur", () => {
    const parsed = parseTelefonoChileno(campoTelefono.value);
    if (parsed.valid) {
      campoTelefono.value = `${parsed.nineDigits.slice(0, 1)} ${parsed.nineDigits.slice(1, 5)} ${parsed.nineDigits.slice(5, 9)}`;
    }
  });

  updateCalculadoraEnVivo();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const payload = {
      telefono: campoTelefono.value,
      renta_imponible: campoRenta.value,
      nombre_completo: fieldMap.nombre_completo.input.value,
      isapre_actual: fieldMap.isapre_actual.input.value,
      tiempo_isapre: fieldMap.tiempo_isapre.input.value,
      descuento_salud_mes: fieldMap.descuento_salud_mes.input.value,
      pago_adicional_bolsillo: fieldMap.pago_adicional_bolsillo.input.value,
      comuna_clinica_habitual: fieldMap.comuna_clinica_habitual.input.value,
      clinicas_preferencia: document.getElementById("campo-clinicas-preferencia").value,
      consentimiento: campoConsentimiento.checked,
      fecha_consentimiento_cliente_utc:
        consentimientoTimestampUtc ||
        (campoConsentimiento.checked ? new Date().toISOString() : null)
    };

    const result = validateLeadPayload(payload);

    Object.keys(fieldMap).forEach((k) => clearFieldError(k));
    clearTurnstileError();
    resumenErrores.hidden = true;
    resumenErrores.innerHTML = "";

    const activeTurnstileToken =
      turnstileToken ||
      form.querySelector("input[name='cf-turnstile-response']")?.value ||
      "";

    if (!result.isValid || !activeTurnstileToken) {
      const messages = [];
      let firstInvalidInput = null;

      Object.entries(result.errors).forEach(([key, message]) => {
        messages.push(message);
        const entry = fieldMap[key];
        if (entry) {
          entry.group.classList.add("has-error");
          entry.input.setAttribute("aria-invalid", "true");
          entry.error.textContent = message;
          entry.error.hidden = false;
          if (!firstInvalidInput) {
            firstInvalidInput = entry.input;
          }
        }
      });

      if (!activeTurnstileToken) {
        const tsMsg =
          "Completa la verificación de seguridad (Cloudflare Turnstile) antes de enviar.";
        messages.push(tsMsg);
        if (grupoTurnstile && errorTurnstile) {
          grupoTurnstile.classList.add("has-error");
          errorTurnstile.textContent = tsMsg;
          errorTurnstile.hidden = false;
          if (!firstInvalidInput) {
            firstInvalidInput = grupoTurnstile;
          }
        }
      }

      const ul = document.createElement("ul");
      messages.forEach((msg) => {
        const li = document.createElement("li");
        li.textContent = msg;
        ul.appendChild(li);
      });
      const title = document.createElement("strong");
      title.textContent = "Revisa los siguientes campos antes de enviar:";
      resumenErrores.appendChild(title);
      resumenErrores.appendChild(ul);
      resumenErrores.hidden = false;

      if (firstInvalidInput) {
        firstInvalidInput.scrollIntoView({ behavior: "smooth", block: "center" });
        if (typeof firstInvalidInput.focus === "function") {
          firstInvalidInput.focus({ preventScroll: true });
        }
      }
      return;
    }

    btnEnviar.disabled = true;
    const originalBtnText = btnEnviar.textContent;
    btnEnviar.textContent = "Guardando solicitud...";

    try {
      const response = await fetch("/api/contactos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...payload,
          [CONFIG.antiabuso.campoHoneypot]: campoHoneypot ? campoHoneypot.value : "",
          turnstile_token: activeTurnstileToken,
          idempotency_key: currentIdempotencyKey,
          consentimiento_version: CONSENT_VERSION
        })
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) {
        // Si Turnstile expiró o fue consumido en un intento rechazado, reiniciar widget para permitir reintento limpio
        if (
          typeof window !== "undefined" &&
          window.turnstile &&
          turnstileWidgetId !== null
        ) {
          turnstileToken = "";
          window.turnstile.reset(turnstileWidgetId);
        }
        throw new Error(
          data.error ||
            "No fue posible registrar tu solicitud en este momento. Por favor intenta nuevamente."
        );
      }

      // Mostrar siempre en la confirmación el valor recalculado y guardado por el servidor
      document.getElementById("conf-nombre").textContent =
        result.cleaned.nombre_completo;
      document.getElementById("conf-telefono").textContent =
        result.cleaned.telefono;
      document.getElementById("conf-renta").textContent =
        data.rentaFormateada;
      document.getElementById("conf-siete").textContent =
        data.sietePorcientoFormateado;
      document.getElementById("conf-hora").textContent =
        `Registro guardado el ${data.fechaEnvioChile} (hora de Chile).`;

      const confAvisoTope = document.getElementById("conf-aviso-tope");
      if (confAvisoTope) {
        if (data.rentaTopada && data.mensajeTope) {
          confAvisoTope.textContent = data.mensajeTope;
          confAvisoTope.hidden = false;
        } else {
          confAvisoTope.textContent = "";
          confAvisoTope.hidden = true;
        }
      }

      vistaFormulario.hidden = true;
      vistaConfirmacion.hidden = false;
      vistaConfirmacion.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      resumenErrores.innerHTML = "";
      const title = document.createElement("strong");
      title.textContent = err.message || "Ocurrió un error al enviar el formulario.";
      resumenErrores.appendChild(title);
      resumenErrores.hidden = false;
      resumenErrores.scrollIntoView({ behavior: "smooth", block: "center" });
    } finally {
      btnEnviar.disabled = false;
      btnEnviar.textContent = originalBtnText;
    }
  });

  btnNuevaConsulta.addEventListener("click", () => {
    form.reset();
    campoConsentimiento.checked = false;
    consentimientoTimestampUtc = null;
    currentIdempotencyKey = createSubmissionIdempotencyKey();
    turnstileToken = "";
    if (
      typeof window !== "undefined" &&
      window.turnstile &&
      turnstileWidgetId !== null
    ) {
      window.turnstile.reset(turnstileWidgetId);
    }
    updateCalculadoraEnVivo();
    vistaConfirmacion.hidden = true;
    vistaFormulario.hidden = false;
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  // Modal accesible de Aviso de Privacidad
  const modal = document.getElementById("modal-privacidad");
  const btnCerrarModal = document.getElementById("cerrar-modal-privacidad");
  const btnEntendidoModal = document.getElementById("btn-entendido-privacidad");
  let lastFocusedElement = null;

  function openModal(event) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button === 1) {
      return;
    }
    event.preventDefault();
    lastFocusedElement = document.activeElement;
    modal.hidden = false;
    btnCerrarModal.focus();
  }

  function closeModal() {
    modal.hidden = true;
    if (lastFocusedElement && typeof lastFocusedElement.focus === "function") {
      lastFocusedElement.focus();
    }
  }

  document.querySelectorAll("[data-open-privacy='true']").forEach((link) => {
    link.addEventListener("click", openModal);
  });
  btnCerrarModal.addEventListener("click", closeModal);
  btnEntendidoModal.addEventListener("click", closeModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.hidden) closeModal();
  });
}
