import { Types } from 'mongoose';
import { Client } from '../models/Client';

/**
 * UX-99: ids de clientas dadas de baja (isActive:false) del tenant.
 * Se usa como `client: { $nin: ids }` para excluir sus visitas/turnos de listados,
 * KPIs y reportes sin cascada ni borrado físico. No exige que exista el doc Client.
 * El conjunto de bajas es chico; el de activas no, por eso se filtra por el complemento.
 */
export const getInactiveClientIds = async (tenantId: Types.ObjectId | undefined): Promise<Types.ObjectId[]> => {
    return Client.find({ tenantId, isActive: false }).distinct('_id');
};
