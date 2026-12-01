import { Request, Response } from 'express';
import { Types } from 'mongoose';
import { Appointment } from '../models/Appointment';
import { Service } from '../models/Service';
import { ServiceRecord } from '../models/ServiceRecord';
import { closeSupersededTouchups, resolveInitialTouchupStatus } from '../utils/touchups';
import { Product } from '../models/Product';
import { Professional } from '../models/Professional';
import { Tenant } from '../models/Tenant';
import { Client } from '../models/Client';
import { isBeforeCalendarDay, toLocalDateString, zonedTimeToUtc } from '../utils/dateUtils';
import { isFutureDateConfirmed, respondFutureDateConfirmation } from '../utils/futureDate';
import { getInactiveClientIds } from '../utils/activeClients';
import { DEFAULT_SCHEDULE } from './disponibilidadController';

async function checkBusinessHours(tenantId: string, startDate: Date, endDate: Date): Promise<string | null> {
    const tenant = await Tenant.findById(tenantId);
    if (!tenant?.businessHours?.schedule || tenant.businessHours.schedule.length !== 7) return null;

    const tz = tenant.timezone || 'America/Argentina/Buenos_Aires';
    const localDateStr = startDate.toLocaleDateString('en-CA', { timeZone: tz });
    const startTimeStr = startDate.toLocaleTimeString('en-GB', { timeZone: tz, hour12: false });
    const [startHH, startMM] = startTimeStr.split(':').map(Number);
    const startMin = startHH * 60 + startMM;

    const endTimeStr = endDate.toLocaleTimeString('en-GB', { timeZone: tz, hour12: false });
    const [endHH, endMM] = endTimeStr.split(':').map(Number);
    const endMin = endHH * 60 + endMM;

    const dayOfWeek = new Date(localDateStr).getUTCDay();
    const daySchedule = (tenant.businessHours.schedule as any[]).find((d: any) => d.day === dayOfWeek);

    if (!daySchedule) return null;

    if (!daySchedule.isOpen) {
        return 'El negocio no atiende ese día de la semana';
    }

    const [openHH, openMM] = daySchedule.openTime.split(':').map(Number);
    const [closeHH, closeMM] = daySchedule.closeTime.split(':').map(Number);
    const openMin = openHH * 60 + openMM;
    const closeMin = closeHH * 60 + closeMM;

    if (startMin < openMin || endMin > closeMin) {
        return `El turno está fuera del horario de atención (${daySchedule.openTime} – ${daySchedule.closeTime})`;
    }

    const isBlocked = (tenant.businessHours.blockedDates as any[])?.some((bd: any) => bd.date === localDateStr);
    if (isBlocked) {
        return 'El negocio no atiende en esa fecha';
    }

    return null;
}

export const createAppointment = async (req: Request, res: Response) => {
    try {
        const { client, service, professional, startTime, notes } = req.body;

        if (!client || !startTime) {
            return res.status(400).json({ error: 'Faltan campos obligatorios: client, startTime' });
        }

        // EP-11: si se provee profesional, validar que pertenezca al tenant y esté activa (anti-IDOR).
        let professionalId: Types.ObjectId | undefined;
        if (professional) {
            const professionalDoc = await Professional.findOne({ _id: professional, tenantId: req.tenantId, isActive: true });
            if (!professionalDoc) {
                return res.status(400).json({ error: 'Profesional no válida para este negocio' });
            }
            professionalId = professionalDoc._id as Types.ObjectId;
        }

        // Si se provee servicio, validar y obtener duración; de lo contrario usar 60 min.
        let duration = 60;
        if (service) {
            const serviceDoc = await Service.findOne({ _id: service, tenantId: req.tenantId, isActive: true });
            if (!serviceDoc) {
                return res.status(404).json({ error: 'Servicio no encontrado' });
            }
            duration = serviceDoc.duration || 60;
        }

        const startDate = new Date(startTime);
        const endDate = new Date(startDate.getTime() + duration * 60000);

        // Regla de negocio (UX-12): no se puede agendar un turno en el pasado.
        if (startDate.getTime() < Date.now()) {
            return res.status(400).json({ error: 'No se puede agendar un turno en una fecha u hora pasada' });
        }

        // Verificar solapamiento solo si hay profesional asignada.
        if (professionalId) {
            const inactiveIds = await getInactiveClientIds(req.tenantId); // UX-99
            const overlap = await Appointment.findOne({
                tenantId: req.tenantId,
                client: { $nin: inactiveIds },
                professional: professionalId,
                isActive: true,
                status: { $in: ['pending', 'confirmed'] },
                startTime: { $lt: endDate },
                endTime: { $gt: startDate }
            }).populate('client', 'firstName lastName');

            if (overlap) {
                return res.status(409).json({
                    error: 'El profesional ya tiene un turno asignado en este horario',
                    overlap: {
                        _id: overlap._id,
                        client: overlap.client,
                        startTime: overlap.startTime,
                        endTime: overlap.endTime
                    }
                });
            }
        }

        const hoursError = await checkBusinessHours(req.tenantId!.toString(), startDate, endDate);
        if (hoursError) return res.status(400).json({ error: hoursError });

        const newAppointment = new Appointment({
            tenantId: req.tenantId,
            client,
            ...(service ? { service } : {}),
            ...(professionalId ? { professional: professionalId } : {}),
            startTime: startDate,
            endTime: endDate,
            notes,
            createdBy: req.adminInfo!._id,
            isActive: true,
            status: 'pending'
        });

        const saved = await newAppointment.save();
        return res.status(201).json(saved);
    } catch (error) {
        console.error('Error al crear el turno:', error);
        return res.status(500).json({ error: 'Error interno del servidor al crear el turno' });
    }
};

export const getAppointments = async (req: Request, res: Response) => {
    try {
        const { startDate, endDate, professional, status } = req.query;

        // UX-99: excluir turnos de clientas dadas de baja.
        const inactiveIds = await getInactiveClientIds(req.tenantId);
        const filter: any = { tenantId: req.tenantId, client: { $nin: inactiveIds }, isActive: true };

        if (startDate || endDate) {
            filter.startTime = {};
            if (startDate) filter.startTime.$gte = new Date(startDate as string);
            if (endDate) filter.startTime.$lte = new Date(endDate as string);
        }

        if (professional) filter.professional = professional;
        if (status) filter.status = status;

        const appointments = await Appointment.find(filter)
            .populate('client', 'firstName lastName phone')
            .populate('service', 'name duration')
            .populate('professional', 'name color')
            .sort({ startTime: 1 });

        return res.status(200).json(appointments);
    } catch (error) {
        console.error('Error al obtener los turnos:', error);
        return res.status(500).json({ error: 'Error interno del servidor al obtener los turnos' });
    }
};

export const getAppointmentById = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        const appointment = await Appointment.findOne({ _id: id, tenantId: req.tenantId })
            .populate('client', 'firstName lastName')
            .populate('service', 'name duration')
            .populate('professional', 'name color');

        if (!appointment || !appointment.isActive) {
            return res.status(404).json({ error: 'Turno no encontrado' });
        }

        return res.status(200).json(appointment);
    } catch (error) {
        console.error('Error al obtener el turno por ID:', error);
        return res.status(500).json({ error: 'Error interno del servidor al obtener el turno' });
    }
};

export const updateAppointment = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { client, service, professional, startTime, notes, status } = req.body;

        const existing = await Appointment.findOne({ _id: id, tenantId: req.tenantId, isActive: true });
        if (!existing) {
            return res.status(404).json({ error: 'Turno no encontrado' });
        }

        // Regla de negocio (UX-12): no se puede reprogramar un turno a una fecha u hora pasada.
        if (startTime && new Date(startTime).getTime() < Date.now()) {
            return res.status(400).json({ error: 'No se puede reprogramar un turno a una fecha u hora pasada' });
        }

        // EP-11: si se reasigna la profesional, validar pertenencia al tenant + activa
        if (professional) {
            const professionalDoc = await Professional.findOne({ _id: professional, tenantId: req.tenantId, isActive: true });
            if (!professionalDoc) {
                return res.status(400).json({ error: 'Profesional no válida para este negocio' });
            }
        }

        let newEndTime: Date | undefined;
        let serviceDuration = 60;

        if (startTime || service) {
            const serviceId = service || existing.service;
            if (serviceId) {
                const serviceDoc = await Service.findOne({ _id: serviceId, tenantId: req.tenantId, isActive: true });
                if (!serviceDoc) {
                    return res.status(404).json({ error: 'Servicio no encontrado' });
                }
                serviceDuration = serviceDoc.duration || 60;
            }
            // Sin servicio disponible, serviceDuration mantiene el default de 60 min
        }

        if (startTime) {
            newEndTime = new Date(new Date(startTime).getTime() + serviceDuration * 60000);
        }

        const checkProfessional = professional || existing.professional;
        const checkStartTime = startTime ? new Date(startTime) : existing.startTime;
        const checkEndTime = newEndTime || existing.endTime;

        if ((professional || startTime) && checkProfessional) {
            const inactiveIds = await getInactiveClientIds(req.tenantId); // UX-99
            const overlap = await Appointment.findOne({
                _id: { $ne: id },
                tenantId: req.tenantId,
                client: { $nin: inactiveIds },
                professional: checkProfessional,
                isActive: true,
                status: { $in: ['pending', 'confirmed'] },
                startTime: { $lt: checkEndTime },
                endTime: { $gt: checkStartTime }
            });

            if (overlap) {
                return res.status(409).json({
                    error: 'El profesional ya tiene un turno asignado en este horario',
                    overlap: {
                        _id: overlap._id,
                        startTime: overlap.startTime,
                        endTime: overlap.endTime
                    }
                });
            }
        }

        if (startTime && newEndTime) {
            const hoursError = await checkBusinessHours(req.tenantId!.toString(), new Date(startTime), newEndTime);
            if (hoursError) return res.status(400).json({ error: hoursError });
        }

        const $set: any = {};
        if (client !== undefined) $set.client = client;
        if (service !== undefined) $set.service = service;
        if (professional !== undefined) $set.professional = professional;
        if (startTime !== undefined) $set.startTime = new Date(startTime);
        if (newEndTime !== undefined) $set.endTime = newEndTime;
        if (notes !== undefined) $set.notes = notes;
        if (status !== undefined) $set.status = status;

        const updated = await Appointment.findOneAndUpdate(
            { _id: id, tenantId: req.tenantId, isActive: true },
            { $set },
            { new: true, runValidators: true }
        );

        return res.status(200).json(updated);
    } catch (error) {
        console.error('Error al actualizar el turno:', error);
        return res.status(500).json({ error: 'Error interno del servidor al actualizar el turno' });
    }
};

export const completeAppointment = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { service: bodyService, professional: bodyProfessional, notes, productsUsed, nextTouchupDate, confirmFutureDate } = req.body;

        const appointment = await Appointment.findOne({ _id: id, tenantId: req.tenantId, isActive: true });
        if (!appointment) {
            return res.status(404).json({ error: 'Turno no encontrado' });
        }
        if (appointment.status === 'cancelled') {
            return res.status(400).json({ error: 'No se puede completar un turno cancelado' });
        }
        if (appointment.status === 'completed') {
            return res.status(400).json({ error: 'El turno ya fue completado' });
        }

        // Si el turno fue creado sin servicio/profesional, se aceptan del body como override.
        const effectiveService = appointment.service ?? (bodyService || undefined);
        const effectiveProfessional = appointment.professional ?? (bodyProfessional || undefined);

        const serviceDate = appointment.startTime;

        // Resolución única del tenant/tz (guard UX-102 + guard UX-27 de nextTouchupDate).
        const tenant = await Tenant.findById(req.tenantId);
        const tz = tenant?.timezone || 'America/Argentina/Buenos_Aires';

        // UX-102: un turno de día calendario futuro (tz del tenant) requiere confirmación explícita.
        // Un turno de HOY con hora posterior NO la requiere. Antes de mutar stock/turno.
        if (isBeforeCalendarDay(new Date(), serviceDate, tz) && !isFutureDateConfirmed(confirmFutureDate)) {
            return respondFutureDateConfirmation(res);
        }

        // Buscamos el servicio para conocer defaultTouchupDays y duration.
        const serviceDoc = effectiveService
            ? await Service.findOne({ _id: effectiveService, tenantId: req.tenantId })
            : null;

        let finalNextTouchupDate = nextTouchupDate;

        // UX-27: nextTouchupDate no puede ser una fecha ya pasada. Se compara contra el día
        // calendario actual (no el instante exacto): si cae hoy, es válido aunque la hora ya
        // haya pasado. El "hoy" se calcula en la zona horaria del tenant (no la del proceso
        // servidor), mismo patrón que `checkBusinessHours`.
        if (finalNextTouchupDate) {
            if (isBeforeCalendarDay(new Date(finalNextTouchupDate), new Date(), tz)) {
                return res.status(400).json({ error: 'La fecha de próximo retoque no puede ser anterior al día de hoy' });
            }
        }

        // Stock deduction
        if (productsUsed && Array.isArray(productsUsed) && productsUsed.length > 0) {
            for (const item of productsUsed) {
                const product = await Product.findOne({ _id: item.product, tenantId: req.tenantId });
                if (!product) {
                    return res.status(404).json({ error: `Producto con ID ${item.product} no encontrado` });
                }
                if (product.stock < item.quantity) {
                    return res.status(400).json({
                        error: `Stock insuficiente para ${product.name}. Disponible: ${product.stock}, Requerido: ${item.quantity}`
                    });
                }
                product.stock -= item.quantity;
                await product.save();
            }
        }

        // UX-101: cierre por visita de origen (helper compartido con POST /api/registros).
        let initialTouchupStatus: 'pending' | 'completed' = finalNextTouchupDate ? 'pending' : 'completed';
        if (effectiveService) {
            const touchupScope = { tenantId: req.tenantId!, client: appointment.client, service: effectiveService, serviceDate };
            await closeSupersededTouchups(touchupScope);
            initialTouchupStatus = await resolveInitialTouchupStatus(touchupScope, finalNextTouchupDate);
        }

        // Create service record linked to appointment
        const serviceRecord = new ServiceRecord({
            tenantId: req.tenantId,
            client: appointment.client,
            service: effectiveService,
            serviceDate,
            notes,
            productsUsed: productsUsed || [],
            nextTouchupDate: finalNextTouchupDate,
            touchupStatus: initialTouchupStatus,
            appointment: appointment._id,
            professional: effectiveProfessional,
        });
        const saved = await serviceRecord.save();

        // Mark appointment as completed
        appointment.status = 'completed';
        if (notes !== undefined) appointment.notes = notes;
        await appointment.save();

        // Auto-create next touchup appointment in calendar (solo si hay servicio efectivo)
        let touchupAppointment = null;
        if (finalNextTouchupDate && effectiveService) {
            const touchupStart = new Date(finalNextTouchupDate);

            const duration = serviceDoc?.duration || 60;
            const touchupEnd = new Date(touchupStart.getTime() + duration * 60000);

            touchupAppointment = await Appointment.create({
                tenantId: req.tenantId,
                client: appointment.client,
                service: effectiveService,
                professional: effectiveProfessional,
                startTime: touchupStart,
                endTime: touchupEnd,
                status: 'pending',
                notes: 'Retoque programado automáticamente',
                createdBy: req.adminInfo!._id,
                isActive: true,
            });
        }

        return res.status(201).json({
            serviceRecord: saved,
            appointment,
            touchupAppointment
        });
    } catch (error) {
        console.error('Error al completar turno:', error);
        return res.status(500).json({ error: 'Error interno del servidor al completar el turno' });
    }
};

export const getPendingRegistration = async (req: Request, res: Response) => {
    try {
        const inactiveIds = await getInactiveClientIds(req.tenantId); // UX-99
        const appointments = await Appointment.find({
            tenantId: req.tenantId,
            client: { $nin: inactiveIds },
            isActive: true,
            status: 'completed',
            _id: { $nin: await ServiceRecord.find({ tenantId: req.tenantId }).distinct('appointment') }
        })
            .populate('client', 'firstName lastName')
            .populate('service', 'name')
            .sort({ startTime: -1 })
            .limit(50); // UX-91: cap defensivo (widget)

        return res.status(200).json(appointments);
    } catch (error) {
        console.error('Error al obtener turnos pendientes de registro:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};

export const cancelAppointment = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { cancelReason } = req.body;

        const updated = await Appointment.findOneAndUpdate(
            { _id: id, tenantId: req.tenantId, isActive: true, status: { $ne: 'cancelled' } },
            {
                $set: {
                    status: 'cancelled',
                    cancelReason: cancelReason || '',
                    cancelledAt: new Date(),
                    cancelledBy: req.adminInfo!._id
                }
            },
            { new: true }
        );

        if (!updated) {
            return res.status(404).json({ error: 'Turno no encontrado o ya cancelado' });
        }

        return res.status(200).json(updated);
    } catch (error) {
        console.error('Error al cancelar el turno:', error);
        return res.status(500).json({ error: 'Error interno del servidor al cancelar el turno' });
    }
};

export const getClientAppointments = async (req: Request, res: Response) => {
    try {
        const { clientId } = req.params;
        const { status } = req.query;

        // UX-99 (P2): la clienta debe existir en el tenant y estar activa; si no, 404.
        const activeClient = await Client.findOne({ _id: clientId, tenantId: req.tenantId, isActive: true });
        if (!activeClient) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        const filter: any = { tenantId: req.tenantId, client: clientId, isActive: true };
        if (status) filter.status = status;

        const appointments = await Appointment.find(filter)
            .populate('service', 'name')
            .populate('professional', 'name color')
            .sort({ startTime: -1 })
            .limit(100); // UX-91: cap defensivo

        return res.status(200).json(appointments);
    } catch (error) {
        console.error('Error al obtener los turnos del cliente:', error);
        return res.status(500).json({ error: 'Error interno del servidor al obtener los turnos del cliente' });
    }
};

export const getUpcomingAppointments = async (req: Request, res: Response) => {
    try {
        const now = new Date();
        const thirtyDaysFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

        const inactiveIds = await getInactiveClientIds(req.tenantId); // UX-99 (antes del limit)
        const appointments = await Appointment.find({
            tenantId: req.tenantId,
            client: { $nin: inactiveIds },
            isActive: true,
            status: { $in: ['pending', 'confirmed'] },
            startTime: { $gte: now, $lte: thirtyDaysFromNow }
        })
            .populate('client', 'firstName lastName phone')
            .populate('service', 'name duration')
            .populate('professional', 'name color')
            .sort({ startTime: 1 })
            .limit(7);

        return res.status(200).json(appointments);
    } catch (error) {
        console.error('Error al obtener próximos turnos:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};

// UX-104: GET /api/turnos/primer-hueco?date=YYYY-MM-DD[&duration=min][&professional=id]
// Solo lectura. Primer horario libre del día (tz del tenant) según horario de atención,
// fechas bloqueadas y turnos activos pending/confirmed (excluye clientas de baja, UX-99).
// Grilla de 30 min; el turno debe terminar antes del cierre; hoy no sugiere horas ya pasadas.
// Con `professional` solo choca con los turnos de esa profesional; sin él, con cualquiera.
const SLOT_STEP_MIN = 30;

export const getFirstFreeSlot = async (req: Request, res: Response) => {
    try {
        const date = String(req.query.date);
        const duration = req.query.duration ? Number(req.query.duration) : 60;
        const professional = req.query.professional ? String(req.query.professional) : undefined;

        const tenant = await Tenant.findById(req.tenantId);
        const tz = tenant?.timezone || 'America/Argentina/Buenos_Aires';
        const schedule: any[] = tenant?.businessHours?.schedule?.length === 7
            ? (tenant.businessHours.schedule as any[])
            : DEFAULT_SCHEDULE;

        const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay();
        const daySchedule = schedule.find((d: any) => d.day === dayOfWeek);
        const isBlocked = (tenant?.businessHours?.blockedDates as any[] | undefined)?.some((bd: any) => bd.date === date);
        if (!daySchedule || !daySchedule.isOpen || isBlocked) {
            return res.status(200).json({ date, time: null });
        }

        const [openHH, openMM] = daySchedule.openTime.split(':').map(Number);
        const [closeHH, closeMM] = daySchedule.closeTime.split(':').map(Number);
        const openMin = openHH * 60 + openMM;
        const closeMin = closeHH * 60 + closeMM;

        const dayStart = zonedTimeToUtc(date, '00:00', tz);
        const dayEnd = new Date(zonedTimeToUtc(date, '23:59', tz).getTime() + 60000);
        const inactiveIds = await getInactiveClientIds(req.tenantId);
        const busy = await Appointment.find({
            tenantId: req.tenantId,
            client: { $nin: inactiveIds },
            isActive: true,
            status: { $in: ['pending', 'confirmed'] },
            startTime: { $lt: dayEnd },
            endTime: { $gt: dayStart },
            ...(professional ? { professional } : {})
        }).select('startTime endTime');

        const now = Date.now();
        const isToday = toLocalDateString(new Date(), tz) === date;
        for (let m = openMin; m + duration <= closeMin; m += SLOT_STEP_MIN) {
            const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
            const start = zonedTimeToUtc(date, hhmm, tz);
            const end = new Date(start.getTime() + duration * 60000);
            if (isToday && start.getTime() <= now) continue;
            const overlaps = busy.some(a => a.startTime < end && a.endTime > start);
            if (!overlaps) return res.status(200).json({ date, time: hhmm });
        }
        return res.status(200).json({ date, time: null });
    } catch (error) {
        console.error('Error al calcular el primer hueco libre:', error);
        return res.status(500).json({ error: 'Error interno del servidor al calcular el primer hueco' });
    }
};
