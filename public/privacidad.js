import { CONFIG } from "./config.js";

if (typeof document !== "undefined") {
  const email = CONFIG.correos.contactoPrivacidad;
  document.querySelectorAll("[data-config-email]").forEach((el) => {
    el.textContent = email;
    if (el.tagName === "A") {
      el.setAttribute("href", `mailto:${email}`);
    }
  });

  document.querySelectorAll("[data-config-brand]").forEach((el) => {
    el.textContent = CONFIG.marca.nombre;
  });

  document.querySelectorAll("[data-config-consent-version]").forEach((el) => {
    el.textContent = CONFIG.privacidad.versionConsentimiento;
  });
}
