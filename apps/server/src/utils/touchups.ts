import mongoose from 'mongoose';
import { ServiceRecord } from '../models/ServiceRecord';

type IdLike = mongoose.Types.ObjectId | string;

interface TouchupScope {
    tenantId: IdLike;
    client: IdLike;
    service: IdLike;
    serviceDate: Date | string;
}

/**
 * UX-101: cierre de retoques por visita de origen.
 * Al registrar una visita con fecha D, toda visita pendiente del mismo
 * tenant + client + service con serviceDate < D queda 'completed'
 * (la clienta ya volvió por ese servicio). No mira nextTouchupDate.
 * La visita nueva (serviceDate === D) nunca se cierra a sí misma.
 */
export const closeSupersededTouchups = async ({ tenantId, client, service, serviceDate }: TouchupScope): Promise<number> => {
    const result = await ServiceRecord.updateMany(
        {
            tenantId,
            client,
            service,
            touchupStatus: 'pending',
            serviceDate: { $lt: new Date(serviceDate) }
        },
        { $set: { touchupStatus: 'completed' } }
    );
    return result.modifiedCount;
};

/** ¿Existe una visita posterior (serviceDate > D) del mismo tenant + client + service? */
export const hasLaterVisit = async ({ tenantId, client, service, serviceDate }: TouchupScope): Promise<boolean> => {
    const later = await ServiceRecord.exists({
        tenantId,
        client,
        service,
        serviceDate: { $gt: new Date(serviceDate) }
    });
    return !!later;
};

/**
 * Estado inicial de la visita nueva: 'pending' solo si tiene retoque programado
 * y no existe una visita posterior del mismo servicio (carga retroactiva).
 */
export const resolveInitialTouchupStatus = async (
    scope: TouchupScope,
    nextTouchupDate?: Date | string | null
): Promise<'pending' | 'completed'> => {
    if (!nextTouchupDate) return 'completed';
    return (await hasLaterVisit(scope)) ? 'completed' : 'pending';
};
