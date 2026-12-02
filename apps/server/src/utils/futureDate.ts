import { Response } from 'express';

/**
 * UX-102: contrato de confirmación para fechas de día calendario futuro.
 * El backend responde 409 + code y NO muta nada; el cliente reintenta con confirmFutureDate:true.
 */
export const FUTURE_DATE_CODE = 'FUTURE_DATE_CONFIRMATION_REQUIRED';

// Comparación estricta: cualquier valor distinto de `true` (incl. el string 'false') se ignora.
export const isFutureDateConfirmed = (value: unknown): boolean => value === true;

export const respondFutureDateConfirmation = (res: Response) =>
    res.status(409).json({ error: 'La fecha es futura. Confirmá para continuar.', code: FUTURE_DATE_CODE });
