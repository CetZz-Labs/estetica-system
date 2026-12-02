import { Request, Response } from 'express';
import { ServiceRecord } from '../models/ServiceRecord';
import { Service } from '../models/Service';
import { Product } from '../models/Product';
import { Client } from '../models/Client';
import { Appointment } from '../models/Appointment';
import { closeSupersededTouchups, resolveInitialTouchupStatus } from '../utils/touchups';
import { Professional } from '../models/Professional';
import { Tenant } from '../models/Tenant';
import { isBeforeCalendarDay, toLocalDateString, calendarDayOf, zonedTimeToUtc } from '../utils/dateUtils';
import { isFutureDateConfirmed, respondFutureDateConfirmation } from '../utils/futureDate';
import { getInactiveClientIds } from '../utils/activeClients';

// 1. Create (POST /api/registros)
export const createServiceRecord = async (req: Request, res: Response) => {
    try {
        const { client, service, professional, serviceDate, notes, productsUsed, nextTouchupDate, isBackfill, confirmFutureDate } = req.body;
        const tenantId = req.tenantId;

        // 0. VALIDACIÓN MULTI-TENANT: el cliente del body debe pertenecer al tenant autenticado
        const foundClient = await Client.findOne({ _id: client, tenantId });
        if (!foundClient) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        // 0.b. El servicio referenciado también debe pertenecer al tenant
        const foundService = await Service.findOne({ _id: service, tenantId });
        if (!foundService) {
            return res.status(404).json({ error: 'Servicio no encontrado' });
        }

        // 0.c. EP-11: la profesional es requerida en visitas nuevas y debe pertenecer
        // al tenant + estar activa (legacy queda sin professional, ver schema).
        if (!professional) {
            return res.status(400).json({ error: 'La profesional (professional) es obligatoria' });
        }
        const foundProfessional = await Professional.findOne({ _id: professional, tenantId, isActive: true });
        if (!foundProfessional) {
            return res.status(400).json({ error: 'Profesional no válida para este negocio' });
        }

        // 1. Lógica de fecha de retoque — el usuario tiene control total: no hay auto-cálculo.
        const finalNextTouchupDate = nextTouchupDate;

        // Resolución única del tenant/tz, reusada por el guard de serviceDate (UX-69) y el de
        // nextTouchupDate (UX-27) para evitar una segunda query a Tenant.
        const tenant = await Tenant.findById(tenantId);
        const tz = tenant?.timezone || 'America/Argentina/Buenos_Aires';

        // UX-69: por defecto (isBackfill falso/ausente) serviceDate no puede ser una fecha pasada
        // — flujo normal de registro del día. Con isBackfill=true el usuario declara explícitamente
        // que está cargando una visita pasada, y en ese caso serviceDate DEBE ser estrictamente
        // anterior a hoy (no tendría sentido de negocio usar el flag para hoy/futuro). Mismo
        // criterio de "día calendario" en zona horaria del tenant que el guard de nextTouchupDate.
        // Comparación estricta contra `true` (mismo patrón que `confirm` en professionalController.ts):
        // el validator `isBoolean()` de express-validator también acepta strings como 'false' sin
        // convertirlas, y `!isBackfill` trataría un string 'false' truthy como si fuera true.
        //
        // UX-74: serviceDate llega SIEMPRE como string date-only 'YYYY-MM-DD' (input type="date").
        // A diferencia de nextTouchupDate (que sí trae hora/offset real), `new Date(serviceDate)`
        // ancla a medianoche UTC y, al reformatear en `tz` (ej. Argentina UTC-3), retrocede un día
        // calendario — por eso NO se usa isBeforeCalendarDay acá: se compara el string directamente
        // contra el día de hoy en la timezone del tenant.
        const backfillFlag = isBackfill === true || isBackfill === 'true';
        const todayLocalStr = toLocalDateString(new Date(), tz);
        const serviceDateStr = String(serviceDate);
        if (!backfillFlag) {
            if (serviceDateStr < todayLocalStr) {
                return res.status(400).json({ error: 'La fecha del servicio no puede ser anterior al día de hoy' });
            }
        } else {
            if (!(serviceDateStr < todayLocalStr)) {
                return res.status(400).json({ error: 'Una visita pasada debe tener una fecha anterior a hoy' });
            }
        }

        // UX-27: nextTouchupDate no puede ser una fecha ya pasada. Se compara contra el día
        // calendario actual (no el instante exacto): si cae hoy, es válido aunque la hora ya
        // haya pasado. El "hoy" se calcula en la zona horaria del tenant (no la del proceso
        // servidor), mismo patrón que `checkBusinessHours` en appointmentController.ts.
        if (finalNextTouchupDate) {
            if (isBeforeCalendarDay(new Date(finalNextTouchupDate), new Date(), tz)) {
                return res.status(400).json({ error: 'La fecha de próximo retoque no puede ser anterior al día de hoy' });
            }
        }

        // UX-102: el modo normal permite fecha futura (UX-69) pero exige confirmación explícita.
        // 409 antes de tocar stock/retoques. El modo backfill ya exige fecha pasada.
        if (!backfillFlag && serviceDateStr > todayLocalStr && !isFutureDateConfirmed(confirmFutureDate)) {
            return respondFutureDateConfirmation(res);
        }

        // 2. LÓGICA DE DESCUENTO DE STOCK (solo productos del tenant)
        if (productsUsed && Array.isArray(productsUsed) && productsUsed.length > 0) {
            for (const item of productsUsed) {
                const product = await Product.findOne({ _id: item.product, tenantId });

                if (!product) {
                    return res.status(404).json({ error: `Producto con ID ${item.product} no encontrado` });
                }

                // UX-83: "usar envase ya abierto" nunca toca stock — defensa en profundidad,
                // no cae silenciosamente a "abrir nuevo" si no hay envase abierto conocido.
                if (item.usedExistingUnit === true) {
                    if (product.currentUnitLevel === undefined || product.currentUnitLevel === null) {
                        return res.status(400).json({ error: 'No hay un envase abierto registrado para ese producto; elegí abrir uno nuevo.' });
                    }
                    // UX-94: el nivel restante no puede superar el nivel actual del envase abierto.
                    if (item.remainingLevel !== undefined && item.remainingLevel !== null && item.remainingLevel > product.currentUnitLevel) {
                        return res.status(400).json({
                            error: `El nivel restante (${item.remainingLevel}%) no puede superar el nivel actual del envase abierto de ${product.name} (${product.currentUnitLevel}%).`
                        });
                    }
                } else {
                    if (product.stock < item.quantity) {
                        const hint = product.currentUnitLevel !== undefined && product.currentUnitLevel !== null
                            ? ' Podés usar el envase abierto.'
                            : '';
                        return res.status(400).json({
                            error: `Stock insuficiente para ${product.name}. Disponible: ${product.stock}, Requerido: ${item.quantity}.${hint}`
                        });
                    }

                    // Descontamos el stock
                    product.stock -= item.quantity;
                    await product.save();
                }

                // UX-81: espejo informativo, fuera de la aritmética de stock recién auditada
                // arriba (queda fuera del if/else de usedExistingUnit — se actualiza en ambos
                // casos). remainingLevel es opcional; undefined/null significa "sin dato".
                if (item.remainingLevel !== undefined && item.remainingLevel !== null) {
                    await Product.updateOne(
                        { _id: item.product, tenantId },
                        { $set: { currentUnitLevel: item.remainingLevel } }
                    );
                }
            }
        }

        // 3. Auto-completado de retoques (UX-101): se cierran por visita de origen — toda visita
        // pendiente del mismo tenant+client+service con serviceDate anterior a esta. Reemplaza
        // el criterio UX-13 (comparaba nextTouchupDate). Corre antes de crear la nueva.
        const touchupScope = { tenantId: tenantId!, client, service, serviceDate };
        await closeSupersededTouchups(touchupScope);
        // Nace 'completed' si no tiene retoque programado o si ya existe una visita posterior
        // (carga retroactiva); 'pending' solo cuando representa un retoque futuro vigente.
        const initialTouchupStatus = await resolveInitialTouchupStatus(touchupScope, finalNextTouchupDate);

        // 4. Crear el registro con la nueva estructura de productos
        const newRecord = new ServiceRecord({
            tenantId,
            client,
            service,
            professional,
            serviceDate,
            notes,
            productsUsed,
            nextTouchupDate: finalNextTouchupDate,
            touchupStatus: initialTouchupStatus
        });

        const savedRecord = await newRecord.save();

        // Auto-create next touchup appointment in calendar
        if (finalNextTouchupDate) {
            const touchupStart = new Date(finalNextTouchupDate);

            const duration = foundService.duration || 60;
            const touchupEnd = new Date(touchupStart.getTime() + duration * 60000);

            await Appointment.create({
                tenantId,
                client,
                service,
                professional,
                startTime: touchupStart,
                endTime: touchupEnd,
                status: 'pending',
                notes: 'Retoque programado automáticamente',
                createdBy: req.adminInfo!._id,
                isActive: true,
            });
        }

        return res.status(201).json(savedRecord);

    } catch (error) {
        console.error('Error al crear el registro:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};

// 1.b Read - Listado general paginado con filtros combinados (GET /api/registros)
const DEFAULT_PAGE = 1;
const PAGE_SIZE = 7; // page-size estándar de negocio (P1)

export const getServiceRecords = async (req: Request, res: Response) => {
    try {
        const page = Math.max(DEFAULT_PAGE, Number(req.query.page) || DEFAULT_PAGE);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || PAGE_SIZE));

        const { clientId, serviceId, professionalId, dateFrom, dateTo } = req.query;

        // Filtro SIEMPRE scopeado por tenant. Filtros combinados server-side.
        // UX-99: excluir visitas de clientas dadas de baja (también si se filtra por clientId).
        const inactiveIds = await getInactiveClientIds(req.tenantId);
        const filter: Record<string, unknown> = { tenantId: req.tenantId };
        filter.client = clientId ? { $eq: clientId, $nin: inactiveIds } : { $nin: inactiveIds };
        if (serviceId) filter.service = serviceId;
        if (professionalId) filter.professional = professionalId;
        if (dateFrom || dateTo) {
            const serviceDateFilter: Record<string, Date> = {};
            if (dateFrom) serviceDateFilter.$gte = new Date(dateFrom as string);
            if (dateTo) serviceDateFilter.$lte = new Date(dateTo as string);
            filter.serviceDate = serviceDateFilter;
        }

        const [data, total] = await Promise.all([
            ServiceRecord.find(filter)
                .populate('client', 'firstName lastName phone')
                .populate('service', 'name')
                .populate('professional', 'name color')
                .populate('productsUsed.product', 'name')
                .sort({ serviceDate: -1 })
                .skip((page - 1) * limit)
                .limit(limit),
            ServiceRecord.countDocuments(filter),
        ]);

        return res.status(200).json({
            data,
            meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
        });
    } catch (error) {
        console.error('Error al listar los registros de servicio:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};

// 2. Read - Historial por Cliente, paginado con filtros de fecha (GET /api/registros/cliente/:clientId)
export const getClientRecords = async (req: Request, res: Response) => {
    try {
        const { clientId } = req.params;
        const page = Math.max(DEFAULT_PAGE, Number(req.query.page) || DEFAULT_PAGE);
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || PAGE_SIZE));
        const { dateFrom, dateTo } = req.query;

        // UX-99 (P2): la clienta debe existir en el tenant y estar activa; si no, 404.
        const activeClient = await Client.findOne({ _id: clientId, tenantId: req.tenantId, isActive: true });
        if (!activeClient) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        const filter: Record<string, unknown> = { tenantId: req.tenantId, client: clientId };
        if (dateFrom || dateTo) {
            const serviceDateFilter: Record<string, Date> = {};
            if (dateFrom) serviceDateFilter.$gte = new Date(dateFrom as string);
            if (dateTo) serviceDateFilter.$lte = new Date(dateTo as string);
            filter.serviceDate = serviceDateFilter;
        }

        const [data, total] = await Promise.all([
            ServiceRecord.find(filter)
                .populate('service', 'name') // Solo traemos el nombre del servicio
                .populate('professional', 'name color')
                .populate('productsUsed.product', 'name')
                .sort({ serviceDate: -1 }) // El más reciente primero (descendente)
                .skip((page - 1) * limit)
                .limit(limit),
            ServiceRecord.countDocuments(filter),
        ]);

        return res.status(200).json({
            data,
            meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
        });
    } catch (error) {
        console.error('Error al obtener el historial del cliente:', error);
        return res.status(500).json({ error: 'Error interno del servidor al obtener el historial' });
    }
};

// 3. Read - Próximos Retoques / Dashboard (GET /api/registros/retoques)
export const getUpcomingTouchups = async (req: Request, res: Response) => {
    try {
        // Buscamos los que están pendientes. También nos aseguramos de que tengan una fecha programada.
        // UX-99: excluir clientas de baja ANTES del limit.
        const inactiveIds = await getInactiveClientIds(req.tenantId);
        const records = await ServiceRecord.find({
            tenantId: req.tenantId,
            client: { $nin: inactiveIds },
            touchupStatus: 'pending',
            nextTouchupDate: { $ne: null }
        })
            .populate('client', 'firstName lastName phone')
            .populate('service', 'name')
            .populate('professional', 'name color')
            .populate('productsUsed.product', 'name')
            .sort({ nextTouchupDate: 1 }) // Ascendente: los más urgentes (fechas más tempranas) primero
            .limit(7);

        return res.status(200).json(records);
    } catch (error) {
        console.error('Error al obtener los próximos retoques:', error);
        return res.status(500).json({ error: 'Error interno del servidor al obtener los retoques' });
    }
};

// UX-106: tope fijo por grupo del widget de recordatorios (exento de paginación, P1).
const REMINDER_GROUP_LIMIT = 50;
const DEFAULT_TZ = 'America/Argentina/Buenos_Aires';

// Suma días a un 'YYYY-MM-DD' sin pasar por la tz del proceso.
const addDaysToDayString = (day: string, days: number): string => {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

// 3.b Read - Retoques para Recordatorios (GET /api/registros/retoques/recordatorios)
// Devuelve { overdue, thisWeek }: vencidos (antes de hoy) y de hoy a hoy+7 días corridos,
// ambos medidos por día calendario en la tz del tenant. Máx 50 por grupo, orden asc.
export const getTouchupReminders = async (req: Request, res: Response) => {
    try {
        const tenant = await Tenant.findById(req.tenantId);
        const tz = tenant?.timezone || DEFAULT_TZ;

        const today = toLocalDateString(new Date(), tz);
        const startOfToday = zonedTimeToUtc(today, '00:00', tz);
        const endOfWindow = zonedTimeToUtc(addDaysToDayString(today, 8), '00:00', tz); // exclusivo

        const inactiveIds = await getInactiveClientIds(req.tenantId);
        const baseFilter = {
            tenantId: req.tenantId,
            client: { $nin: inactiveIds },
            touchupStatus: 'pending' as const
        };
        const fetchGroup = (range: Record<string, Date>) =>
            ServiceRecord.find({ ...baseFilter, nextTouchupDate: range })
                .select('serviceDate nextTouchupDate touchupNotifiedAt client service')
                .populate('client', 'firstName lastName phone')
                .populate('service', 'name')
                .sort({ nextTouchupDate: 1 })
                .limit(REMINDER_GROUP_LIMIT)
                .lean();

        const [overdue, thisWeek] = await Promise.all([
            fetchGroup({ $lt: startOfToday }),
            fetchGroup({ $gte: startOfToday, $lt: endOfWindow })
        ]);

        return res.status(200).json({ overdue, thisWeek });
    } catch (error) {
        console.error('Error al obtener los retoques para recordatorios:', error);
        return res.status(500).json({ error: 'Error interno del servidor al obtener los recordatorios de retoques' });
    }
};

// 3.c Marcar retoque como avisado por WhatsApp (PATCH /api/registros/:id/aviso-whatsapp)
export const markTouchupNotified = async (req: Request, res: Response) => {
    try {
        const record = await ServiceRecord.findOne({ _id: req.params.id, tenantId: req.tenantId });
        if (!record) {
            return res.status(404).json({ error: 'Registro no encontrado' });
        }
        if (record.touchupStatus !== 'pending' || !record.nextTouchupDate) {
            return res.status(400).json({ error: 'Solo se puede avisar un retoque pendiente con fecha programada' });
        }

        record.touchupNotifiedAt = new Date();
        await record.save();

        return res.status(200).json(record);
    } catch (error) {
        console.error('Error al marcar el aviso de retoque:', error);
        return res.status(500).json({ error: 'Error interno del servidor al marcar el aviso' });
    }
};

// 4. Update (PUT /api/registros/:id)
export const updateServiceRecord = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        // Paso 0 (UX-67): fetch previo del registro ANTES de tocar cualquier stock.
        // Garantiza el 404 temprano (registro inexistente / de otro tenant) y nos da
        // acceso a productsUsed viejo, necesario para calcular deltas en la reconciliación.
        const existingRecord = await ServiceRecord.findOne({ _id: id, tenantId: req.tenantId });
        if (!existingRecord) {
            return res.status(404).json({ error: 'Registro no encontrado' });
        }

        // Whitelist explícita de campos editables (anti mass-assignment).
        // tenantId, client y service NO son editables vía PUT.
        // productsUsed SÍ es editable (UX-67) vía reconciliación de stock por delta (ver abajo).
        const { serviceDate, notes, nextTouchupDate, touchupStatus, productsUsed, confirmFutureDate } = req.body;

        // Resolución única del tenant/tz (guards UX-27 y UX-102), solo si algún guard aplica.
        const needsTz = (nextTouchupDate !== undefined && nextTouchupDate !== null) || serviceDate !== undefined;
        const tenant = needsTz ? await Tenant.findById(req.tenantId) : null;
        const tz = tenant?.timezone || 'America/Argentina/Buenos_Aires';

        // UX-27: nextTouchupDate no puede ser una fecha ya pasada. Se compara contra el día
        // calendario actual (no el instante exacto): si cae hoy, es válido aunque la hora ya
        // haya pasado. El "hoy" se calcula en la zona horaria del tenant (no la del proceso
        // servidor), mismo patrón que `checkBusinessHours` en appointmentController.ts.
        if (nextTouchupDate !== undefined && nextTouchupDate !== null) {
            if (isBeforeCalendarDay(new Date(nextTouchupDate), new Date(), tz)) {
                return res.status(400).json({ error: 'La fecha de próximo retoque no puede ser anterior al día de hoy' });
            }
        }

        // UX-102: solo si serviceDate CAMBIA a un día calendario futuro (tz del tenant) se exige
        // confirmación; reenviar la misma fecha futura ya confirmada no la repite. Antes de mutar stock.
        if (serviceDate !== undefined && !isFutureDateConfirmed(confirmFutureDate)) {
            const newDay = calendarDayOf(serviceDate, tz);
            const currentDay = existingRecord.serviceDate.toISOString().slice(0, 10);
            if (newDay > toLocalDateString(new Date(), tz) && newDay !== currentDay) {
                return respondFutureDateConfirmation(res);
            }
        }

        const updateData: Record<string, unknown> = {};
        if (serviceDate !== undefined) updateData.serviceDate = serviceDate;
        if (notes !== undefined) updateData.notes = notes;
        if (nextTouchupDate !== undefined) updateData.nextTouchupDate = nextTouchupDate;
        if (touchupStatus !== undefined) updateData.touchupStatus = touchupStatus;

        // UX-67: reconciliación de stock por delta. undefined = "no tocar productos"
        // (comportamiento preexistente preservado); [] explícito = "vaciar todos los
        // insumos y restaurar el 100% del stock consumido". Por eso el guard es
        // estrictamente `!== undefined`, nunca un chequeo de truthiness/longitud.
        if (productsUsed !== undefined) {
            if (!Array.isArray(productsUsed)) {
                return res.status(400).json({ error: 'productsUsed debe ser una lista (array)' });
            }

            // 1. Rechazar duplicados dentro del nuevo array antes de leer stock.
            const seenIds = new Set<string>();
            for (const item of productsUsed) {
                const productIdStr = String(item.product);
                if (seenIds.has(productIdStr)) {
                    return res.status(400).json({ error: 'Producto duplicado en la lista de insumos' });
                }
                seenIds.add(productIdStr);
            }

            // 2-4. oldMap (registro previo) / newMap (body) / unionIds. UX-83: indexan la
            // cantidad EFECTIVA de stock (0 si el item usó el envase ya abierto, la quantity
            // normal si abrió uno nuevo) — no la quantity nominal cruda. El resto de la mecánica
            // de delta (unionIds, fases 6-7 más abajo) no cambia: sigue siendo correcta porque
            // el delta ahora representa el movimiento de stock real.
            const oldMap = new Map<string, number>();
            for (const item of existingRecord.productsUsed) {
                oldMap.set(item.product.toString(), item.usedExistingUnit === true ? 0 : item.quantity);
            }

            const newMap = new Map<string, number>();
            for (const item of productsUsed) {
                newMap.set(String(item.product), item.usedExistingUnit === true ? 0 : item.quantity);
            }

            const unionIds = [...new Set([...oldMap.keys(), ...newMap.keys()])];

            if (unionIds.length > 0) {
                // 5. Una sola query, sin filtrar isActive (misma convención que createServiceRecord).
                const products = await Product.find({ _id: { $in: unionIds }, tenantId: req.tenantId });

                if (products.length !== unionIds.length) {
                    // Anti-IDOR: referencia embebida en el body (no el :id de la ruta) → 400, no 404.
                    return res.status(400).json({ error: 'Uno o más insumos no son válidos para este negocio' });
                }

                const productsById = new Map(products.map(p => [p._id.toString(), p]));

                // 6.a Fase de validación pura (solo lectura) — UX-83: todo item NUEVO del body
                // que declara usar el envase ya abierto debe tener currentUnitLevel conocido.
                // Misma defensa en profundidad que createServiceRecord, aplicada ANTES de mutar
                // cualquier stock. Solo se revisan los items del body nuevo (no los viejos: ya
                // pasaron esta validación en su momento).
                for (const item of productsUsed as { product: string; usedExistingUnit?: boolean; remainingLevel?: number }[]) {
                    if (item.usedExistingUnit === true) {
                        const product = productsById.get(String(item.product))!;
                        if (product.currentUnitLevel === undefined || product.currentUnitLevel === null) {
                            return res.status(400).json({ error: 'No hay un envase abierto registrado para ese producto; elegí abrir uno nuevo.' });
                        }
                        // UX-94: el nivel restante no puede superar el nivel actual del envase abierto.
                        if (item.remainingLevel !== undefined && item.remainingLevel !== null && item.remainingLevel > product.currentUnitLevel) {
                            return res.status(400).json({
                                error: `El nivel restante (${item.remainingLevel}%) no puede superar el nivel actual del envase abierto de ${product.name} (${product.currentUnitLevel}%).`
                            });
                        }
                    }
                }

                // 6.b Fase de validación pura (solo lectura): comprobar suficiencia de stock
                // para cada delta positivo. Si falla, cortar sin haber mutado nada todavía.
                for (const productId of unionIds) {
                    const delta = (newMap.get(productId) ?? 0) - (oldMap.get(productId) ?? 0);
                    if (delta > 0) {
                        const product = productsById.get(productId)!;
                        if (product.stock < delta) {
                            const hint = product.currentUnitLevel !== undefined && product.currentUnitLevel !== null
                                ? ' Podés usar el envase abierto.'
                                : '';
                            return res.status(400).json({
                                error: `Stock insuficiente para ${product.name}. Disponible: ${product.stock}, Requerido adicional: ${delta}.${hint}`
                            });
                        }
                    }
                }

                // 7. Fase de escritura: recién ahora, con toda la validación superada, aplicar
                // los deltas. Misma fórmula para ambos signos: delta positivo resta stock,
                // delta negativo (restauración) lo suma.
                for (const productId of unionIds) {
                    const delta = (newMap.get(productId) ?? 0) - (oldMap.get(productId) ?? 0);
                    if (delta !== 0) {
                        const product = productsById.get(productId)!;
                        product.stock -= delta;
                        await product.save();
                    }
                }

                // UX-81: reconciliación del espejo informativo Product.currentUnitLevel.
                // Independiente de los deltas de stock recién aplicados arriba (no altera esa
                // lógica) — permite editar retroactivamente el % reportado sin tocar quantity.
                // Los `product` de este loop ya fueron validados como pertenecientes al tenant
                // en el fetch de la unión (paso 5), por eso el $set puede ir directo sin
                // repetir el findOne; se reafirma tenantId en el filtro por defensa en profundidad.
                for (const item of productsUsed as { product: string; quantity: number; remainingLevel?: number }[]) {
                    if (item.remainingLevel !== undefined && item.remainingLevel !== null) {
                        await Product.updateOne(
                            { _id: item.product, tenantId: req.tenantId },
                            { $set: { currentUnitLevel: item.remainingLevel } }
                        );
                    }
                }
            }

            // 8. Normalizado a { product, quantity, remainingLevel, usedExistingUnit }[], nunca
            // objetos poblados. UX-83: usedExistingUnit se persiste booleano explícito
            // (=== true, no spread condicional) — a diferencia de remainingLevel, el estado
            // histórico exacto es obligatorio para la próxima reconciliación por delta.
            updateData.productsUsed = productsUsed.map((item: { product: string; quantity: number; remainingLevel?: number; usedExistingUnit?: boolean }) => ({
                product: item.product,
                quantity: item.quantity,
                ...(item.remainingLevel !== undefined && item.remainingLevel !== null ? { remainingLevel: item.remainingLevel } : {}),
                usedExistingUnit: item.usedExistingUnit === true
            }));
        }

        // UX-105: reprogramar el retoque (nextTouchupDate distinta a la guardada) resetea el aviso.
        const update: Record<string, unknown> = { $set: updateData };
        if (nextTouchupDate !== undefined && existingRecord.touchupNotifiedAt) {
            const newTime = nextTouchupDate ? new Date(nextTouchupDate).getTime() : null;
            const oldTime = existingRecord.nextTouchupDate ? existingRecord.nextTouchupDate.getTime() : null;
            if (newTime !== oldTime) update.$unset = { touchupNotifiedAt: '' };
        }

        const updatedRecord = await ServiceRecord.findOneAndUpdate(
            { _id: id, tenantId: req.tenantId },
            update,
            { new: true, runValidators: true }
        );

        if (!updatedRecord) {
            return res.status(404).json({ error: 'Registro no encontrado' });
        }

        return res.status(200).json(updatedRecord);
    } catch (error) {
        console.error('Error al actualizar el registro:', error);
        return res.status(500).json({ error: 'Error interno del servidor al actualizar el registro' });
    }
};

// 5. Delete (DELETE /api/registros/:id)
export const deleteServiceRecord = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        // Paso 0 (UX-72): fetch previo tenant-scoped para leer productsUsed antes de borrar.
        // 404 temprano si el registro no existe o pertenece a otro tenant.
        const existingRecord = await ServiceRecord.findOne({ _id: id, tenantId: req.tenantId });
        if (!existingRecord) {
            return res.status(404).json({ error: 'Registro no encontrado' });
        }

        // UX-72: restaurar el stock consumido por esta visita antes de borrar el registro.
        // Si un producto referenciado ya no existe (fue borrado en el ínterin), se ignora ese
        // item — nunca debe quedar un registro imposible de eliminar por un producto huérfano.
        // UX-83: un item con usedExistingUnit:true nunca descontó stock al crearse/editarse —
        // restaurarlo aquí inflaría el stock con una unidad fantasma, así que se excluye.
        for (const item of existingRecord.productsUsed) {
            if (item.usedExistingUnit === true) continue;
            await Product.updateOne(
                { _id: item.product, tenantId: req.tenantId },
                { $inc: { stock: item.quantity } }
            );
        }

        // IMPORTANTE: Borrado físico como fue requerido para casos de error de carga (acotado al tenant)
        const deletedRecord = await ServiceRecord.findOneAndDelete({ _id: id, tenantId: req.tenantId });

        if (!deletedRecord) {
            return res.status(404).json({ error: 'Registro no encontrado' });
        }

        // UX-100: si la visita venía de un turno completado, el turno vuelve a 'pending'
        // para no quedar trabado en "completado sin visita".
        if (deletedRecord.appointment) {
            await Appointment.updateOne(
                { _id: deletedRecord.appointment, tenantId: req.tenantId, status: 'completed' },
                { $set: { status: 'pending' } }
            );
        }

        // UX-100: cancelar el turno-retoque auto-creado por esta visita (heurística sin vínculo:
        // mismo tenant/clienta/servicio/fecha de retoque, nota automática y aún pendiente).
        if (deletedRecord.nextTouchupDate) {
            await Appointment.updateMany(
                {
                    tenantId: req.tenantId,
                    client: deletedRecord.client,
                    service: deletedRecord.service,
                    startTime: deletedRecord.nextTouchupDate,
                    notes: 'Retoque programado automáticamente',
                    status: 'pending',
                },
                { $set: { status: 'cancelled', cancelReason: 'Visita de origen eliminada' } }
            );
        }

        return res.status(200).json({
            message: 'Registro eliminado físicamente de forma exitosa',
            record: deletedRecord
        });
    } catch (error) {
        console.error('Error al eliminar el registro:', error);
        return res.status(500).json({ error: 'Error interno del servidor al eliminar el registro' });
    }
};

// Read - Últimos Movimientos (GET /api/registros/recientes)
export const getRecentRecords = async (req: Request, res: Response) => {
    try {
        // Traemos los últimos 10 servicios registrados del tenant, sin importar el estado del retoque
        const inactiveIds = await getInactiveClientIds(req.tenantId); // UX-99
        const records = await ServiceRecord.find({ tenantId: req.tenantId, client: { $nin: inactiveIds } })
            .populate('client', 'firstName lastName')
            .populate('service', 'name')
            .sort({ createdAt: -1 }) // Los creados más recientemente primero
            .limit(10);

        return res.status(200).json(records);
    } catch (error) {
        console.error('Error al obtener movimientos recientes:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};
