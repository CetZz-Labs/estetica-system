import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FiMessageCircle, FiPhoneOff, FiAlertCircle, FiCalendar, FiGift, FiCheck } from 'react-icons/fi';

import { getAppointments } from '../api/appointmentApi';
import { getBirthdaysToday, type BirthdayClient } from '../api/clientApi';
import { getTenant } from '../api/tenantApi';
import { handleApiError } from '../api/errorHandler';
import type { Appointment } from '../types';
import { getTodayDateString, formatFullDateTime } from '../utils/dates';
import { getLocalDayRangeISO } from '../utils/timeSlots';
import { toWhatsAppPhone } from '../utils/phone';
import { useTopbar } from '../layouts/TopbarContext';

function buildReminderMessage(appointment: Appointment, businessName: string): string {
    const clientName = `${appointment.client.firstName} ${appointment.client.lastName ?? ''}`.trim();
    const serviceName = appointment.service?.name ?? 'tu turno';
    const dateTime = formatFullDateTime(appointment.startTime);
    return `Hola ${clientName}! Te recordamos tu turno para "${serviceName}" el ${dateTime} en ${businessName}. Te esperamos!`;
}

function buildBirthdayMessage(client: BirthdayClient, businessName: string): string {
    return `¡Feliz cumpleaños, ${client.firstName}! 🎂 De parte de todo el equipo de ${businessName} te deseamos un día muy especial.`;
}

const birthdaySentKey = (clientId: string, today: string) => `birthday-sent:${clientId}:${today}`;

function readBirthdaySent(clientId: string, today: string): boolean {
    try {
        return localStorage.getItem(birthdaySentKey(clientId, today)) === '1';
    } catch {
        return false;
    }
}

function writeBirthdaySent(clientId: string, today: string): void {
    try {
        localStorage.setItem(birthdaySentKey(clientId, today), '1');
    } catch {
        // localStorage no disponible: la marca simplemente no persiste
    }
}

export default function Recordatorios() {
    useTopbar({ title: 'Recordatorios' });

    // GET /api/turnos acotado al día de hoy — no acepta status 'in' (solo un valor), por eso el
    // filtro pending/confirmed se resuelve acá, sobre un dataset ya acotado a un solo día.
    const { start, end } = useMemo(() => getLocalDayRangeISO(getTodayDateString()), []);

    const { data: tenantData } = useQuery({
        queryKey: ['tenant'],
        queryFn: getTenant,
    });

    const { data: appointments, isLoading, isError, error } = useQuery<Appointment[]>({
        queryKey: ['appointments', 'recordatorios', start, end],
        queryFn: () => getAppointments({ startDate: start, endDate: end }),
    });

    useEffect(() => {
        if (isError) {
            handleApiError(error, 'No se pudieron cargar los turnos de hoy.');
        }
    }, [isError, error]);

    const todaysReminders = useMemo(() => {
        return (appointments ?? [])
            .filter((appointment) => appointment.status === 'pending' || appointment.status === 'confirmed')
            .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
    }, [appointments]);

    const today = useMemo(() => getTodayDateString(), []);
    const [sentIds, setSentIds] = useState<Set<string>>(new Set());

    const {
        data: birthdays,
        isLoading: isLoadingBirthdays,
        isError: isErrorBirthdays,
        error: errorBirthdays,
    } = useQuery<BirthdayClient[]>({
        queryKey: ['birthdays-today', today],
        queryFn: getBirthdaysToday,
    });

    useEffect(() => {
        if (isErrorBirthdays) {
            handleApiError(errorBirthdays, 'No se pudieron cargar los cumpleaños de hoy.');
        }
    }, [isErrorBirthdays, errorBirthdays]);

    const businessName = tenantData?.tenant.name ?? 'nuestro negocio';

    const handleSendBirthday = (client: BirthdayClient) => {
        const waPhone = client.phone ? toWhatsAppPhone(client.phone) : null;
        if (!waPhone) return;
        const message = buildBirthdayMessage(client, businessName);
        window.open(`https://wa.me/${waPhone}?text=${encodeURIComponent(message)}`, '_blank');
        writeBirthdaySent(client._id, today);
        setSentIds((prev) => new Set(prev).add(client._id));
    };

    const renderBirthdays = () => {
        if (isLoadingBirthdays) {
            return (
                <div className="space-y-3 p-6">
                    {Array.from({ length: 2 }).map((_, i) => (
                        <div key={i} className="h-12 animate-pulse rounded-card bg-surface-2" />
                    ))}
                </div>
            );
        }
        if (isErrorBirthdays) {
            return (
                <div className="flex items-center gap-2 p-6 text-alert-text">
                    <FiAlertCircle size={20} aria-hidden />
                    <p className="text-sm">No pudimos cargar los cumpleaños de hoy. Reintentá en unos segundos.</p>
                </div>
            );
        }
        if (!birthdays?.length) {
            return (
                <div className="flex items-center gap-2 p-6 text-muted">
                    <FiGift size={20} aria-hidden />
                    <p className="text-sm">Hoy no hay cumpleaños.</p>
                </div>
            );
        }
        return (
            <ul className="divide-y divide-border-soft">
                {birthdays.map((client) => {
                    const fullName = `${client.firstName} ${client.lastName ?? ''}`.trim();
                    const waPhone = client.phone ? toWhatsAppPhone(client.phone) : null;
                    const sent = sentIds.has(client._id) || readBirthdaySent(client._id, today);
                    return (
                        <li key={client._id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
                            <div className="flex items-center gap-3">
                                <span className="text-sm font-medium text-text">{fullName}</span>
                                {sent && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-ctrl bg-sage-bg text-sage-text text-xs font-semibold">
                                        <FiCheck aria-hidden />
                                        Saludo enviado
                                    </span>
                                )}
                            </div>
                            <div className="flex items-center gap-3">
                                {!waPhone && <span className="text-xs text-muted">Sin teléfono válido cargado</span>}
                                <button
                                    type="button"
                                    disabled={!waPhone}
                                    onClick={() => handleSendBirthday(client)}
                                    aria-label={waPhone ? `Enviar saludo por WhatsApp a ${fullName}` : 'Sin teléfono cargado, no se puede enviar saludo'}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-ctrl bg-sage-bg text-sage-text text-xs font-semibold hover:opacity-80 transition-opacity cursor-pointer disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-muted disabled:hover:opacity-100"
                                >
                                    {waPhone ? (
                                        <>
                                            <FiMessageCircle aria-hidden />
                                            Enviar saludo por WhatsApp
                                        </>
                                    ) : (
                                        <>
                                            <FiPhoneOff aria-hidden />
                                            Sin teléfono
                                        </>
                                    )}
                                </button>
                            </div>
                        </li>
                    );
                })}
            </ul>
        );
    };

    const handleSendReminder = (appointment: Appointment) => {
        const waPhone = appointment.client.phone ? toWhatsAppPhone(appointment.client.phone) : null;
        if (!waPhone) return;
        const message = buildReminderMessage(appointment, businessName);
        window.open(`https://wa.me/${waPhone}?text=${encodeURIComponent(message)}`, '_blank');
    };

    const renderAppointments = () => {
    // Loading
    if (isLoading) {
        return (
            <div className="space-y-3">
                {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="h-20 animate-pulse rounded-card bg-surface-2" />
                ))}
            </div>
        );
    }

    // Error (el detalle va al toast vía handleApiError, este bloque solo da la señal visual genérica)
    if (isError) {
        return (
            <div className="flex flex-col items-center gap-2 py-12 text-alert-text">
                <FiAlertCircle size={28} aria-hidden />
                <p className="text-sm">No pudimos cargar los turnos de hoy. Reintentá en unos segundos.</p>
            </div>
        );
    }

    // Empty
    if (!todaysReminders.length) {
        return (
            <div className="flex flex-col items-center gap-2 py-12 text-muted">
                <FiCalendar size={28} aria-hidden />
                <p className="text-sm">No hay turnos para hoy.</p>
            </div>
        );
    }

    // Data
    return (
        <div className="bg-surface border border-border rounded-card overflow-hidden">
            <div className="overflow-x-auto">
                <table className="w-full text-left">
                    <thead className="bg-surface-2 border-b border-border">
                        <tr>
                            <th className="px-5 py-3 text-[11.5px] font-semibold tracking-widest text-muted uppercase">Cliente</th>
                            <th className="px-5 py-3 text-[11.5px] font-semibold tracking-widest text-muted uppercase">Servicio</th>
                            <th className="px-5 py-3 text-[11.5px] font-semibold tracking-widest text-muted uppercase">Horario</th>
                            <th className="px-5 py-3 text-[11.5px] font-semibold tracking-widest text-muted uppercase">Profesional</th>
                            <th className="px-5 py-3 text-[11.5px] font-semibold tracking-widest text-muted uppercase">Recordatorio</th>
                        </tr>
                    </thead>
                    <tbody>
                        {todaysReminders.map((appointment) => {
                            const clientName = `${appointment.client.firstName} ${appointment.client.lastName ?? ''}`.trim();
                            const waPhone = appointment.client.phone ? toWhatsAppPhone(appointment.client.phone) : null;

                            return (
                                <tr key={appointment._id} className="border-b border-border-soft last:border-0 hover:bg-surface-2">
                                    <td className="px-5 py-[13px] text-sm font-medium text-text">{clientName}</td>
                                    <td className="px-5 py-[13px] text-sm text-text-2">{appointment.service?.name ?? 'Sin servicio'}</td>
                                    <td className="px-5 py-[13px] text-sm text-text-2 whitespace-nowrap">{formatFullDateTime(appointment.startTime)}</td>
                                    <td className="px-5 py-[13px] text-sm text-text-2">{appointment.professional?.name ?? '—'}</td>
                                    <td className="px-5 py-[13px]">
                                        <button
                                            type="button"
                                            disabled={!waPhone}
                                            onClick={() => handleSendReminder(appointment)}
                                            aria-label={waPhone ? 'Enviar recordatorio por WhatsApp' : 'Sin teléfono cargado, no se puede enviar recordatorio'}
                                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-ctrl bg-sage-bg text-sage-text text-xs font-semibold hover:opacity-80 transition-opacity cursor-pointer disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-muted disabled:hover:opacity-100"
                                        >
                                            {waPhone ? (
                                                <>
                                                    <FiMessageCircle aria-hidden />
                                                    Enviar recordatorio por WhatsApp
                                                </>
                                            ) : (
                                                <>
                                                    <FiPhoneOff aria-hidden />
                                                    Sin teléfono
                                                </>
                                            )}
                                        </button>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </div>
    );
    };

    return (
        <div className="space-y-8">
            <section aria-labelledby="birthdays-title" className="bg-surface border border-border rounded-card overflow-hidden">
                <h2 id="birthdays-title" className="flex items-center gap-2 px-6 pt-6 font-serif text-xl text-text">
                    <FiGift aria-hidden />
                    Cumpleaños de hoy
                </h2>
                {renderBirthdays()}
            </section>
            <section aria-labelledby="appointments-title" className="space-y-3">
                <h2 id="appointments-title" className="flex items-center gap-2 font-serif text-xl text-text">
                    <FiCalendar aria-hidden />
                    Turnos de hoy
                </h2>
                {renderAppointments()}
            </section>
        </div>
    );
}
