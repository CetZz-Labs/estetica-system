/**
 * Normaliza un teléfono argentino guardado en `Client.phone` (formato libre, sin validación
 * en el schema) al E.164 esperado por los links `wa.me` (54 9 <código de área><número>, sin '+').
 *
 * Limitación conocida (UX-79, no se resuelve acá): números guardados en el formato viejo
 * "código de área + 15 + número" (ej. "011 15 1234-5678") producen un link incorrecto porque
 * no hay forma confiable de saber dónde termina el código de área para quitar el "15" infijo.
 * Riesgo aceptado: el envío es manual y el admin ve el chat de WhatsApp antes de mandar nada.
 */
export function toWhatsAppPhone(rawPhone: string): string | null {
    const digits = rawPhone.replace(/\D/g, '');
    if (!digits) return null;

    let d = digits;
    if (d.startsWith('0')) d = d.slice(1);
    if (d.startsWith('54')) {
        d = d.slice(2);
        if (d.startsWith('0')) d = d.slice(1);
    }
    if (!d.startsWith('9')) d = '9' + d;

    return '54' + d;
}

export const PHONE_ERROR_MESSAGE = 'Teléfono inválido. Ingresá código de área y número (ej. 11 5555-1234)';

/** Vacío o solo espacios = "sin teléfono" (válido). */
export const isBlankPhone = (raw: unknown): boolean =>
    raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');

// Códigos de área AR: 11 (AMBA) o 2xx/3xx (interior). Rechaza p. ej. '15 5555-1234' (sin área).
const hasValidAreaPrefix = (n: string): boolean => /^(11|[23]\d)/.test(n);

/**
 * Espejo EXACTO de `normalizeArPhone` del backend (apps/server/src/utils/phone.ts, UX-103).
 * Devuelve '+549' + 10 dígitos (AR), E.164 tal cual (extranjero) o null si es inválido/ambiguo.
 * Si cambia la regla del backend, actualizar acá (es solo validación inline; el server decide).
 * `toWhatsAppPhone` NO depende de esto: sigue tolerando datos legacy sin normalizar.
 */
export const normalizeArPhone = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s) return null;
    if (/[^\d\s\-().+]/.test(s) || s.lastIndexOf('+') > 0) return null;

    const hasPlus = s.startsWith('+');
    let n = s.replace(/\D/g, '');
    if (!n) return null;

    const isAr = n.startsWith('54');
    if (hasPlus && !isAr) {
        return /^[1-9]\d{7,14}$/.test(n) ? `+${n}` : null;
    }
    if (isAr) n = n.slice(2);

    if (n.startsWith('0')) n = n.slice(1);
    if (n.length === 11 && n.startsWith('9')) n = n.slice(1);

    if (n.length === 12) {
        const candidates = [2, 3, 4].filter(i => {
            if (n.slice(i, i + 2) !== '15') return false;
            return n.startsWith('11') ? i === 2 : /^[23]/.test(n) && i >= 3;
        });
        if (candidates.length !== 1) return null;
        const i = candidates[0];
        n = n.slice(0, i) + n.slice(i + 2);
    }

    if (n.length !== 10 || !hasValidAreaPrefix(n)) return null;
    return `+549${n}`;
};

/** true si el teléfono es vacío (sin teléfono) o válido según la regla del backend. */
export const isValidPhone = (raw: unknown): boolean => isBlankPhone(raw) || normalizeArPhone(raw) !== null;
