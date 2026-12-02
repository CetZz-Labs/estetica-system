import { toWhatsAppPhone } from './phone';

/** Espejo del default del servidor (apps/server/src/models/Tenant.ts). El servidor siempre devuelve la plantilla. */
export const DEFAULT_TOUCHUP_TEMPLATE = 'Hola {nombre}! Ya pasaron {dias} días de tu {servicio}, ¿te reservo un turno esta semana?';
export const TOUCHUP_TEMPLATE_MAX_LENGTH = 500;

export const TOUCHUP_TEMPLATE_VARIABLES = ['{nombre}', '{dias}', '{servicio}'] as const;

export interface TemplateVariables {
    nombre: string;
    dias: number | string;
    servicio: string;
}

/** Reemplaza {nombre}, {dias} y {servicio}. Las variables desconocidas se dejan tal cual. */
export function renderTemplate(template: string, vars: TemplateVariables): string {
    return template.replace(/\{(nombre|dias|servicio)\}/g, (_match, key: keyof TemplateVariables) => String(vars[key]));
}

/** Link wa.me con el mensaje codificado, o null si no hay teléfono utilizable. */
export function buildWhatsAppUrl(phone: string | undefined | null, message: string): string | null {
    const waPhone = phone ? toWhatsAppPhone(phone) : null;
    if (!waPhone) return null;
    return `https://wa.me/${waPhone}?text=${encodeURIComponent(message)}`;
}

/** Abre WhatsApp en una pestaña nueva. Devuelve false si no hay teléfono utilizable. */
export function openWhatsApp(phone: string | undefined | null, message: string): boolean {
    const url = buildWhatsAppUrl(phone, message);
    if (!url) return false;
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
}
