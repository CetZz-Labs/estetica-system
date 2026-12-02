// 1. FUNCION AUXILIAR (El truco de magia)
// Convertimos "2026-05-05T00:00:00.000Z" -> "2026/05/05"
// Al usar barras (/) en lugar de guiones (-), JavaScript automáticamente
// lo parsea en la zona horaria local a las 00:00:00, anulando el desfase de UTC-3.
const createSafeLocalDate = (dateString: string) => {
    const datePart = dateString.split('T')[0].replace(/-/g, '/');
    return new Date(datePart);
};

// 2. Formateador actualizado
export const formatDate = (dateString: string) => {
    const safeDate = createSafeLocalDate(dateString);
    return new Intl.DateTimeFormat('es-AR', {
        day: 'numeric',
        month: 'short',
        year: 'numeric'
    }).format(safeDate);
};

// 3. Calculadora de estado actualizada
export const getTimelineStatus = (dateString: string) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0); // Forzamos 'hoy' a las 00:00:00 locales

    // Usamos nuestra fecha segura sin desfasaje
    const target = createSafeLocalDate(dateString);

    const diffTime = target.getTime() - today.getTime();
    const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays < 0) {
        return {
            label: `Atrasado ${Math.abs(diffDays)}d`,
            dotColor: 'bg-destructive',
            pillClass: 'bg-red-50 text-destructive border border-red-100',
        };
    }
    if (diffDays === 0) {
        return {
            label: 'Hoy',
            dotColor: 'bg-destructive',
            pillClass: 'bg-red-50 text-destructive border border-red-100',
        };
    }
    if (diffDays === 1) {
        return {
            label: 'Mañana',
            dotColor: 'bg-warning',
            pillClass: 'bg-orange-50 text-warning border border-orange-100',
        };
    }
    if (diffDays <= 7) {
        return {
            label: `En ${diffDays} días`,
            dotColor: 'bg-warning',
            pillClass: 'bg-orange-50 text-warning border border-orange-100',
        };
    }
    if (diffDays <= 21) {
        return {
            label: `En ${diffDays} días`,
            dotColor: 'bg-ring',
            pillClass: 'bg-green-50 text-ring border border-green-100',
        };
    }

    return {
        label: `En ${diffDays} días`,
        dotColor: 'bg-gray-400',
        pillClass: 'bg-gray-50 text-gray-500 border border-gray-200',
    };
};

export const formatDateTime = (dateString: string): string => {
    const date = new Date(dateString);
    const datePart = date.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
    const timePart = date.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${datePart} · ${timePart}`;
};

/**
 * Formatea una fecha date-only ("YYYY-MM-DD") forzando timeZone UTC para evitar
 * el desfase de un día en zonas UTC-N (ej. Argentina UTC-3).
 * Usar siempre para fechas capturadas con <input type="date">, vencimientos y retoques.
 */
export const formatCalendarDate = (dateString: string): string => {
    return new Intl.DateTimeFormat('es-AR', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
    }).format(new Date(dateString));
};

/**
 * Formatea un timestamp real (ISO con hora, ej. `startTime`/`endTime` de un turno) como
 * fecha larga ("5 de julio de 2026") + hora ("14:30"). Usar cuando se necesita el detalle
 * completo de un evento de agenda, a diferencia de `formatDateTime` (fecha corta + hora).
 */
export const formatFullDateTime = (dateString: string): string => {
    const date = new Date(dateString);
    const datePart = new Intl.DateTimeFormat('es-AR', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
    }).format(date);
    const timePart = date.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${datePart}, ${timePart}`;
};

/**
 * Formatea solo la hora ("14:30") de un timestamp real. Usar para mostrar el extremo de
 * un rango horario (ej. "Hasta [hora]") cuando la fecha ya se muestra por separado.
 */
export const formatTime = (dateString: string): string => {
    return new Date(dateString).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
};

/**
 * Devuelve la fecha local de hoy como string "YYYY-MM-DD", lista para usar como `min`
 * de un `<input type="date">`. Extraído a helper compartido tras la 3ra duplicación local
 * (RegistroModal.tsx, Turnos.tsx) — evitar reimplementarlo por 4ta vez (UX-28).
 */
export const getTodayDateString = (): string => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

/**
 * Devuelve la fecha local de ayer como string "YYYY-MM-DD", lista para usar como `max`
 * de un `<input type="date">` en flujos de carga retroactiva ("visita pasada") donde
 * hoy/futuro no son valores válidos (UX-69).
 */
export const getYesterdayDateString = (): string => {
    const now = new Date();
    now.setDate(now.getDate() - 1);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

/**
 * Devuelve la fecha LOCAL ("YYYY-MM-DD") de un Date o timestamp ISO. Usar para prefills de
 * `<input type="date">` derivados de un instante real (ej. startTime de un turno): evita
 * `toISOString().split('T')[0]`, que es UTC y corre el día entre 21:00 y 24:00 en Argentina (UX-102).
 */
export const toLocalDateString = (value: Date | string): string => {
    const d = typeof value === 'string' ? new Date(value) : value;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/**
 * Fecha sugerida del próximo retoque (UX-104): fecha de visita ("YYYY-MM-DD") + días por defecto
 * del servicio. Función pura. Devuelve null si no hay sugerida (días <= 0), si la fecha de visita
 * es inválida o si la sugerida cae antes de `todayStr` (el backend rechaza retoques pasados).
 */
export const computeSuggestedTouchup = (serviceDate: string, days: number | undefined, todayStr: string): string | null => {
    if (!days || days <= 0 || !serviceDate) return null;
    const [year, month, day] = serviceDate.split('-').map(Number);
    if (!year || !month || !day) return null;
    const date = new Date(year, month - 1, day);
    date.setDate(date.getDate() + days);
    const suggested = toLocalDateString(date);
    return suggested < todayStr ? null : suggested;
};

/**
 * Días de calendario transcurridos desde una fecha de visita (date-only, anclada a UTC) hasta hoy,
 * contando ambos días en UTC (UX-105). Evita el desfase de un día de comparar por milisegundos.
 * Nunca devuelve negativos.
 */
export const getDaysSince = (serviceDate: string): number => {
    const todayStr = new Date().toISOString().slice(0, 10);
    const diff = Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${serviceDate.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(diff)) return 0;
    return Math.max(0, Math.round(diff / 86400000));
};

/** Formatea un timestamp real como "dd/mm" (ej. badge "Avisada el 02/12"). */
export const formatDayMonth = (dateString: string): string => {
    return new Intl.DateTimeFormat('es-AR', { day: '2-digit', month: '2-digit' }).format(new Date(dateString));
};
