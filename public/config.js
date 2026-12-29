/**
 * CONFIGURACIÓN CENTRALIZADA — MI 7% (Mi7porciento)
 *
 * Único archivo de configuración con todos los parámetros no secretos del sistema.
 * Para cambiar la cuenta de correo oficial basta editar CORREO_OFICIAL (o los campos
 * correoDestinoAvisos / correoContactoPrivacidad) y volver a desplegar.
 *
 * IMPORTANTE: Ningún secreto debe escribirse aquí. Todos los secretos
 * (TURNSTILE_SECRET_KEY, CONTACTS_VIEW_TOKEN, IP_HASH_SALT, GOOGLE_WEBHOOK_SECRET,
 * GOOGLE_APPS_SCRIPT_URL, RESEND_API_KEY) se inyectan exclusivamente por variables
 * de entorno en Cloudflare.
 */

const CORREO_OFICIAL = "mi7xciento@gmail.com";

export const CONFIG = Object.freeze({
  marca: Object.freeze({
    nombre: "Mi 7%",
    nombreCuenta: "Mi7porciento",
    pais: "Chile",
    urlProduccion: "https://mi7porciento.pages.dev",
    zonaHorariaChile: "America/Santiago"
  }),

  correos: Object.freeze({
    destinoAvisos: CORREO_OFICIAL,
    contactoPrivacidad: CORREO_OFICIAL
  }),

  turnstile: Object.freeze({
    siteKey: "0x4AAAAAAHG2RQR4dryLvYwr",
    verifyUrl: "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    scriptUrl: "https://challenges.cloudflare.com/turnstile/v0/api.js",
    theme: "light"
  }),

  topeImponibleSalud: Object.freeze({
    topeUf: 90.0,
    tasaCotizacionPorcentaje: 7,
    valorUfClp: 41678.5,
    valorUfDiaConsultaClp: 41654.38,
    topeClp: Math.round(90.0 * 41678.5), // $3.751.065
    cotizacionLegalTopeClp: Math.round(Math.round(90.0 * 41678.5) * 0.07), // $262.575
    fechaReferenciaUf: "31/12/2026",
    fechaConsulta: "28/12/2026",
    fechaConsultaIso: "2026-12-28",
    fuenteTope:
      "Superintendencia de Pensiones, Resolución Exenta N° 237 del 10/02/2026 (tope imponible mensual de salud 2026: 90,0 UF)",
    fuenteUf:
      "Servicio de Impuestos Internos (SII) y Banco Central de Chile, tabla oficial UF diciembre 2026 (UF al 31/12/2026 para remuneraciones del mes: $41.678,50; UF del día de consulta 28/12/2026: $41.654,38)"
  }),

  googleSheets: Object.freeze({
    carpetaDrive: "Mi 7% - Gestión Comercial",
    nombrePlanilla: "Mi 7% - Contactos y Gestión Comercial",
    nombrePestana: "Contactos",
    equipoComercial: Object.freeze(["Gonzalo", "Carolina"]),
    estadoInicial: "Nuevo",
    estadosPermitidos: Object.freeze([
      "Nuevo",
      "Contactado",
      "En revisión",
      "Cotización enviada",
      "Cerrado ganado",
      "Cerrado perdido",
      "Descartado"
    ]),
    columnas: Object.freeze([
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
    ]),
    columnasGestionEquipo: Object.freeze([
      "Estado",
      "Prioridad",
      "Ejecutivo asignado",
      "Primer contacto",
      "Último contacto",
      "Próxima acción",
      "Fecha de la próxima acción",
      "Notas"
    ])
  }),

  formulario: Object.freeze({
    maxLongitudTexto: 180,
    maxRentaDeclaradaClp: 999999999999,
    opcionesTiempo: Object.freeze(["Menos de 1 año", "1 año o más"]),
    opcionesDescuento: Object.freeze([
      "Menos de $50.000",
      "$50.000 a $84.000",
      "$84.001 a $120.000",
      "$120.001 a $180.000",
      "Más de $180.000",
      "No lo sé"
    ]),
    tramoDescuentoMasAlto: "Más de $180.000",
    opcionesAdicional: Object.freeze([
      "Nada, el plan cabe en mi 7%",
      "Hasta $20.000",
      "$20.001 a $50.000",
      "$50.001 a $100.000",
      "Más de $100.000",
      "No lo sé"
    ]),
    tramosConPagoAdicionalBolsillo: Object.freeze([
      "Hasta $20.000",
      "$20.001 a $50.000",
      "$50.001 a $100.000",
      "Más de $100.000"
    ])
  }),

  antiabuso: Object.freeze({
    campoHoneypot: "sitio_web_empresa",
    ventanaIpMinutos: 15,
    maxEnviosPorIpVentana: 5,
    maxIntentosPorIpVentana: 20,
    ventanaTelefonoHoras: 24,
    maxEnviosPorTelefonoVentana: 2,
    ventanaDeduplicacionMinutos: 10
  }),

  reintentos: Object.freeze({
    esperaBaseSegundos: 60,
    esperaMaximaSegundos: 14400,
    maxIntentosCorreo: 10,
    maxIntentosSheets: 10,
    loteProcesamiento: 20
  }),

  retencion: Object.freeze({
    plazoMaximoMeses: 12,
    plazoMaximoDias: 365
  }),

  privacidad: Object.freeze({
    versionConsentimiento: "v2.0-2026-12-28",
    responsableNombre: "Mi 7% (gestión del servicio de revisión comercial del 7% de salud)",
    terceros: Object.freeze([
      Object.freeze({
        nombre: "Isapre o ejecutivo de ventas asignado al caso",
        rol: "Destinatario comercial autorizado con consentimiento expreso para contactar a la persona solicitante y realizar la revisión comercial de su plan actual."
      }),
      Object.freeze({
        nombre: "Cloudflare, Inc.",
        rol: "Proveedor de infraestructura web (Cloudflare Pages), base de datos primaria (Cloudflare D1) y verificación automatizada antiabuso del formulario (Cloudflare Turnstile)."
      }),
      Object.freeze({
        nombre: "Google LLC",
        rol: "Proveedor de la interfaz privada de gestión comercial (Google Sheets y Google Drive) y de correo electrónico corporativo de recepción de avisos (Gmail / Google Apps Script) bajo la cuenta oficial de la marca."
      }),
      Object.freeze({
        nombre: "FormSubmit (Devro LABS)",
        rol: "Pasarela transaccional de despacho de avisos de correo electrónico desde el servidor hacia la cuenta oficial de la marca cuando se encuentra habilitada como canal de notificación."
      })
    ])
  }),

  notificaciones: Object.freeze({
    formsubmitBaseUrl: "https://formsubmit.co/ajax",
    asuntoPrefijo: "Nuevo contacto Mi 7%"
  })
});

export function buildConsentText(
  privacyEmail = CONFIG.correos.contactoPrivacidad
) {
  return `Acepto que mis datos sean tratados para que un ejecutivo de ventas de isapre me contacte y me ayude a revisar mi plan de salud. Entiendo que la finalidad es esta revisión comercial, que mis datos podrán ser comunicados a la isapre o al ejecutivo que gestione mi caso, que se conservarán por un máximo de doce meses y que puedo pedir acceso, corrección, eliminación o revocar este consentimiento escribiendo a ${privacyEmail}. Mis datos no se usarán para otros fines ni se venderán a terceros.`;
}

export function buildFormsubmitEndpoint(
  destinationEmail = CONFIG.correos.destinoAvisos
) {
  return `${CONFIG.notificaciones.formsubmitBaseUrl}/${encodeURIComponent(destinationEmail)}`;
}
