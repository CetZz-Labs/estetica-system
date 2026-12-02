/**
 * Convierte un Date a su día calendario ("YYYY-MM-DD") en una zona horaria dada.
 * Mismo patrón que `checkBusinessHours` en `appointmentController.ts`: usar
 * `toLocaleDateString('en-CA', { timeZone })` en vez de `setHours(0,0,0,0)`,
 * que ancla implícitamente el "día actual" a la zona horaria del proceso Node
 * (UTC en la mayoría de los despliegues), no a la del negocio (`tenant.timezone`).
 */
export const toLocalDateString = (date: Date, timezone: string): string => {
    return date.toLocaleDateString('en-CA', { timeZone: timezone });
};

/**
 * Determina si `date` cae en un día calendario anterior al de `referenceDate`,
 * ambos evaluados en `timezone` (la del tenant, no la del proceso servidor).
 * El mismo día calendario nunca se considera "pasado", aunque la hora exacta
 * de `date` ya haya pasado respecto a `referenceDate`.
 */
export const isBeforeCalendarDay = (date: Date, referenceDate: Date, timezone: string): boolean => {
    const dateStr = toLocalDateString(date, timezone);
    const referenceStr = toLocalDateString(referenceDate, timezone);
    return dateStr < referenceStr;
};

/**
 * UX-102: día calendario ("YYYY-MM-DD") de un valor de fecha. Un string date-only se toma
 * tal cual (viene de <input type="date">; reinterpretarlo como Date retrocede un día en UTC-3,
 * ver UX-74); cualquier otro valor (ISO con hora, Date) se proyecta a `timezone`.
 */
export const calendarDayOf = (value: unknown, timezone: string): string => {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    return toLocalDateString(new Date(value as string | number | Date), timezone);
};

/**
 * UX-104: convierte una fecha local ("YYYY-MM-DD") + hora ("HH:mm") de `timezone` al instante
 * UTC correspondiente (sin dependencias externas; ajusta por el offset de la zona en ese momento).
 */
export const zonedTimeToUtc = (dateStr: string, time: string, timezone: string): Date => {
    const [y, m, d] = dateStr.split('-').map(Number);
    const [hh, mm] = time.split(':').map(Number);
    const wallAsUtc = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
    const offsetAt = (ts: number): number => {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: timezone, hourCycle: 'h23',
            year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
        }).formatToParts(new Date(ts));
        const get = (t: string) => Number(parts.find(p => p.type === t)!.value);
        const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
        return asUtc - Math.floor(ts / 1000) * 1000;
    };
    const first = wallAsUtc - offsetAt(wallAsUtc);
    return new Date(wallAsUtc - offsetAt(first));
};
