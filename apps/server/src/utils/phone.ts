/**
 * UX-103: normalización de teléfonos. Util puro (sin Express/Mongoose).
 *
 * Formato AR de salida: '+549' + 10 dígitos nacionales (código de área + abonado, sin 0 ni 15).
 * Extranjero: E.164 válido ('+' + 8-15 dígitos, no +54) se acepta tal cual.
 * Devuelve null si es inválido, no tiene código de área o es ambiguo (nunca adivina).
 * El caso "vacío = sin teléfono" lo resuelve el llamador con `isBlankPhone`.
 */

export const PHONE_ERROR_MESSAGE = 'Teléfono inválido. Ingresá código de área y número (ej. 11 5555-1234)';

export const isBlankPhone = (raw: unknown): boolean =>
    raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');

// Códigos de área AR: 11 (AMBA) o 2xx/3xx (interior). Rechaza p. ej. '15 5555-1234' (sin área).
const hasValidAreaPrefix = (n: string): boolean => /^(11|[23]\d)/.test(n);

export const normalizeArPhone = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s) return null;
    // Solo dígitos, espacios, guiones, paréntesis, puntos y '+' inicial.
    if (/[^\d\s\-().+]/.test(s) || s.lastIndexOf('+') > 0) return null;

    const hasPlus = s.startsWith('+');
    let n = s.replace(/\D/g, '');
    if (!n) return null;

    let isAr = n.startsWith('54');
    if (hasPlus && !isAr) {
        // Extranjero E.164 (no empieza con 0).
        return /^[1-9]\d{7,14}$/.test(n) ? `+${n}` : null;
    }
    if (isAr) n = n.slice(2);

    if (n.startsWith('0')) n = n.slice(1); // 0 troncal
    if (n.length === 11 && n.startsWith('9')) n = n.slice(1); // 9 móvil

    if (n.length === 12) {
        // Infijo 15: área (2-4 dígitos) + 15 + abonado. Solo si hay una única posición válida.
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
