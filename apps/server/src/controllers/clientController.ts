import { Request, Response } from 'express';
import { Client } from '../models/Client';
import { Tenant } from '../models/Tenant';
import { findBirthdayClients } from '../services/birthdayService';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { escapeRegex } from '../utils/regex';
import { isBlankPhone, normalizeArPhone, PHONE_ERROR_MESSAGE } from '../utils/phone';

// UX-103: el teléfono se guarda normalizado (+549...), así que "11 5555-1234" no matchea por
// regex literal. Si el término parece un teléfono (≥ 3 dígitos), también se busca por sus dígitos.
const phoneSearchConditions = (search: string) => {
    const conditions: Record<string, unknown>[] = [{ phone: new RegExp(escapeRegex(search), 'i') }];
    if (/^[\d\s\-().+]+$/.test(search)) {
        const digits = search.replace(/\D/g, '').replace(/^0/, '');
        if (digits.length >= 3) conditions.push({ phone: new RegExp(escapeRegex(digits)) });
    }
    return conditions;
};

// 1. Create (POST /api/clientes)
export const createClient = async (req: Request, res: Response) => {
    try {
        const { firstName, lastName, phone, email, medicalNotes, birthDate } = req.body;

        const newClient = new Client({
            tenantId: req.tenantId,
            firstName,
            lastName,
            phone: isBlankPhone(phone) ? undefined : normalizeArPhone(phone),
            email,
            medicalNotes,
            birthDate: birthDate || undefined,
            isActive: true
        });

        const savedClient = await newClient.save();
        
        // Retornamos 201 Created
        return res.status(201).json(savedClient);
    } catch (error) {
        console.error('Error al crear el cliente:', error);
        return res.status(500).json({ error: 'Error interno del servidor al crear el cliente' });
    }
};

// 2. Read All (GET /api/clientes)
export const getClients = async (req: Request, res: Response) => {
    try {
        const { page, limit, skip } = parsePagination(req.query);
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

        // Filtrar por tenant y solo los activos; búsqueda server-side con regex escapado
        const filter: Record<string, unknown> = { tenantId: req.tenantId, isActive: true };
        if (search) {
            const regex = new RegExp(escapeRegex(search), 'i');
            filter.$or = [{ firstName: regex }, { lastName: regex }, ...phoneSearchConditions(search)];
        }

        const [data, total] = await Promise.all([
            Client.find(filter).sort({ lastName: 1, firstName: 1 }).skip(skip).limit(limit),
            Client.countDocuments(filter)
        ]);

        return res.status(200).json({ data, meta: buildPaginationMeta(total, page, limit) });
    } catch (error) {
        console.error('Error al obtener los clientes:', error);
        return res.status(500).json({ error: 'Error interno del servidor al obtener los clientes' });
    }
};

// GET /api/clientes/cumpleanos-hoy — UX-98. Widget con límite fijo (50), exento de paginación.
// "Hoy" se calcula en tenant.timezone.
export const getBirthdaysToday = async (req: Request, res: Response) => {
    try {
        const tenant = await Tenant.findById(req.tenantId).select('timezone');
        const timezone = tenant?.timezone || 'America/Argentina/Buenos_Aires';
        const clients = await findBirthdayClients(req.tenantId!, new Date(), timezone);
        return res.status(200).json(clients);
    } catch (error) {
        console.error('Error al obtener cumpleaños de hoy:', error);
        return res.status(500).json({ error: 'Error al obtener cumpleaños de hoy' });
    }
};

// GET /api/clientes/opciones — picker slim. Con `ids` resuelve clientes ya registrados
// (sin filtrar isActive, para no perder clientes dados de baja posteriormente).
export const getClientOptions = async (req: Request, res: Response) => {
    try {
        const { limit } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 20 });
        const idsParam = typeof req.query.ids === 'string' ? req.query.ids : '';
        const ids = idsParam.split(',').map(id => id.trim()).filter(Boolean);
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
        const projection = '_id firstName lastName phone';

        if (ids.length > 0) {
            const clients = await Client.find({ tenantId: req.tenantId, _id: { $in: ids } }).select(projection);
            return res.status(200).json(clients);
        }

        const filter: Record<string, unknown> = { tenantId: req.tenantId, isActive: true };
        if (search) {
            const regex = new RegExp(escapeRegex(search), 'i');
            filter.$or = [{ firstName: regex }, { lastName: regex }, ...phoneSearchConditions(search)];
        }
        const clients = await Client.find(filter).select(projection).sort({ lastName: 1, firstName: 1 }).limit(limit);
        return res.status(200).json(clients);
    } catch (error) {
        console.error('Error al obtener opciones de clientes:', error);
        return res.status(500).json({ error: 'Error al obtener opciones de clientes' });
    }
};

// 3. Read One (GET /api/clientes/:id)
export const getClientById = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        const client = await Client.findOne({ _id: id, tenantId: req.tenantId });

        // Si no existe o no está activo, devolvemos 404 Not Found
        if (!client || !client.isActive) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        return res.status(200).json(client);
    } catch (error) {
        console.error('Error al obtener el cliente por ID:', error);
        return res.status(500).json({ error: 'Error interno del servidor al obtener el cliente' });
    }
};

// 4. Update (PUT /api/clientes/:id)
export const updateClient = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { firstName, lastName, phone, email, medicalNotes, birthDate } = req.body;

        // UX-95: '' o null borran la fecha ($unset); string válido la setea; undefined no la toca
        const clearBirthDate = birthDate === '' || birthDate === null;

        // UX-103: '' o null borran el teléfono ($unset); con contenido se normaliza (ya validado en la ruta).
        const clearPhone = phone !== undefined && isBlankPhone(phone);
        const normalizedPhone = phone !== undefined && !clearPhone ? normalizeArPhone(phone) : undefined;
        if (phone !== undefined && !clearPhone && normalizedPhone === null) {
            return res.status(400).json({ error: PHONE_ERROR_MESSAGE });
        }

        // Actualizamos buscando por ID dentro del tenant y asegurándonos de que esté activo
        const updatedClient = await Client.findOneAndUpdate(
            { _id: id, tenantId: req.tenantId, isActive: true },
            {
                $set: {
                    ...(firstName !== undefined && { firstName }),
                    ...(lastName !== undefined && { lastName }),
                    ...(normalizedPhone && { phone: normalizedPhone }),
                    ...(email !== undefined && { email }),
                    ...(medicalNotes !== undefined && { medicalNotes }),
                    ...(birthDate && { birthDate })
                },
                ...((clearBirthDate || clearPhone) && {
                    $unset: { ...(clearBirthDate && { birthDate: 1 }), ...(clearPhone && { phone: 1 }) }
                })
            },
            { new: true, runValidators: true } // new: true devuelve el doc actualizado
        );

        if (!updatedClient) {
            return res.status(404).json({ error: 'Cliente no encontrado o inactivo' });
        }

        return res.status(200).json(updatedClient);
    } catch (error) {
        console.error('Error al actualizar el cliente:', error);
        return res.status(500).json({ error: 'Error interno del servidor al actualizar el cliente' });
    }
};

// 5. Delete (DELETE /api/clientes/:id) - Soft Delete
export const deleteClient = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        // IMPORTANTE: Soft Delete, solo actualizamos isActive a false
        const deletedClient = await Client.findOneAndUpdate(
            { _id: id, tenantId: req.tenantId, isActive: true },
            { $set: { isActive: false } },
            { new: true }
        );

        if (!deletedClient) {
            return res.status(404).json({ error: 'Cliente no encontrado o ya ha sido eliminado' });
        }

        return res.status(200).json({
            message: 'Cliente eliminado correctamente',
            client: deletedClient
        });
    } catch (error) {
        console.error('Error al eliminar el cliente:', error);
        return res.status(500).json({ error: 'Error interno del servidor al eliminar el cliente' });
    }
};

// 6. Bulk Create (POST /api/clientes/carga-masiva)
export const createBulkClients = async (req: Request, res: Response) => {
    try {
        const clients = req.body;

        if (!Array.isArray(clients) || clients.length === 0) {
            return res.status(400).json({ error: 'Se esperaba un array de clientes' });
        }

        let created = 0;
        let skipped = 0;
        let invalidPhones = 0;

        for (const cli of clients) {
            const firstName = String(cli.firstName || '').trim();
            const lastName = String(cli.lastName || '').trim();

            if (!firstName || !lastName) {
                skipped++;
                continue;
            }

            // Dedup case-insensitive por (firstName + lastName) dentro del tenant
            const existing = await Client.findOne({
                tenantId: req.tenantId,
                firstName: { $regex: new RegExp(`^${firstName.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&')}$`, 'i') },
                lastName:  { $regex: new RegExp(`^${lastName.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&')}$`, 'i') },
                isActive: true
            });

            if (existing) {
                skipped++;
                continue;
            }

            // UX-103: teléfono inválido no rechaza el lote: la fila se crea SIN teléfono y se informa.
            let phone: string | undefined;
            const rawPhone = cli.phone === undefined || cli.phone === null ? '' : String(cli.phone);
            if (!isBlankPhone(rawPhone)) {
                phone = normalizeArPhone(rawPhone) ?? undefined;
                if (!phone) invalidPhones++;
            }

            await Client.create({
                tenantId: req.tenantId,
                firstName,
                lastName,
                phone,
                email: String(cli.email || '').trim() || undefined,
                medicalNotes: String(cli.medicalNotes || '').trim() || undefined,
                isActive: true
            });
            created++;
        }

        return res.status(200).json({
            message: `Carga completada: ${created} cliente${created !== 1 ? 's' : ''} creado${created !== 1 ? 's' : ''}, ${skipped} omitido${skipped !== 1 ? 's' : ''} (ya existían o faltaban datos).${invalidPhones > 0 ? ` ${invalidPhones} cliente${invalidPhones !== 1 ? 's quedaron' : ' quedó'} sin teléfono por tener un teléfono inválido.` : ''}`,
            invalidPhones
        });
    } catch (error: any) {
        console.error('Error en carga masiva de clientes:', error);
        return res.status(500).json({ error: 'Error al procesar la carga masiva de clientes' });
    }
};
