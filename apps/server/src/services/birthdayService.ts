import mongoose from 'mongoose';
import { Client } from '../models/Client';
import { toLocalDateString } from '../utils/dateUtils';

// UX-98: máximo de cumpleañeros devueltos (widget con límite fijo, exento de paginación).
export const MAX_BIRTHDAYS = 50;

export interface MonthDay {
    month: number;
    day: number;
}

export const isLeapYear = (year: number): boolean =>
    (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/**
 * Dado el día calendario local ("YYYY-MM-DD", ya calculado en tenant.timezone), devuelve los
 * pares (mes, día) de cumpleaños que se saludan hoy. En año NO bisiesto, el 28-feb también
 * cubre a quienes nacieron un 29-feb. Función pura.
 */
export const getBirthdayMonthDays = (localDateStr: string): MonthDay[] => {
    const [year, month, day] = localDateStr.split('-').map(Number);
    const result: MonthDay[] = [{ month, day }];
    if (month === 2 && day === 28 && !isLeapYear(year)) {
        result.push({ month: 2, day: 29 });
    }
    return result;
};

/**
 * Clientes activos del tenant que cumplen años en `date`, según el día calendario en `timezone`.
 * birthDate es date-only a medianoche UTC: $month/$dayOfMonth se evalúan en UTC (sin timezone).
 */
export const findBirthdayClients = async (
    tenantId: mongoose.Types.ObjectId | string,
    date: Date,
    timezone: string
) => {
    const monthDays = getBirthdayMonthDays(toLocalDateString(date, timezone));
    return Client.find({
        tenantId,
        isActive: true,
        birthDate: { $exists: true, $ne: null },
        $expr: {
            $or: monthDays.map(({ month, day }) => ({
                $and: [
                    { $eq: [{ $month: '$birthDate' }, month] },
                    { $eq: [{ $dayOfMonth: '$birthDate' }, day] }
                ]
            }))
        }
    })
        .select('_id firstName lastName phone')
        .sort({ firstName: 1, lastName: 1 })
        .limit(MAX_BIRTHDAYS);
};
