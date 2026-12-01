/**
 * Limpieza UX-101 — retoques 'pending' obsoletos.
 *
 * Candidato: ServiceRecord con touchupStatus 'pending' que tiene una visita POSTERIOR
 * (serviceDate mayor) del mismo tenantId + client + service. Esas visitas ya fueron
 * "atendidas" por la visita siguiente (criterio por visita de origen).
 *
 * Por defecto es DRY-RUN (solo lista, agrupado por tenant / clienta / servicio).
 * Con --apply los pasa a 'completed'. Idempotente: tras aplicar no quedan candidatos.
 * Las clientas dadas de baja (isActive:false) se incluyen y se marcan como "[BAJA]".
 *
 * Ejecutar (desde la raíz del monorepo):
 *   pnpm --filter @estetica/server exec ts-node src/scripts/diagnose-ux101-stale-touchups.ts
 *   pnpm --filter @estetica/server exec ts-node src/scripts/diagnose-ux101-stale-touchups.ts --apply
 *
 * Requiere DATABASE_URL en el entorno (apps/server/.env).
 */

import mongoose from 'mongoose';
import { Tenant } from '../models/Tenant';
import { Client } from '../models/Client';
import { ServiceRecord } from '../models/ServiceRecord';

const apply = process.argv.includes('--apply');

const run = async () => {
    if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
        process.loadEnvFile();
    }

    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
        console.error('[diagnose-ux101] Falta DATABASE_URL en el entorno. Abortando.');
        process.exit(1);
    }

    await mongoose.connect(dbUrl);
    console.log(`[diagnose-ux101] Conectado a MongoDB. Modo: ${apply ? 'APPLY (modifica datos)' : 'DRY-RUN (solo lectura)'}.`);

    const tenants = await Tenant.find({}).select('_id name').lean();
    let totalCandidates = 0;
    let totalUpdated = 0;

    for (const tenant of tenants) {
        const tenantId = tenant._id;
        console.log(`\n=== Tenant ${tenantId} (${tenant.name}) ===`);

        const pending = await ServiceRecord.find({ tenantId, touchupStatus: 'pending' })
            .select('client service serviceDate nextTouchupDate')
            .lean();

        // Última visita por (client, service) del tenant (cualquier estado).
        const latestAgg = await ServiceRecord.aggregate<{ _id: { client: mongoose.Types.ObjectId; service: mongoose.Types.ObjectId }; latest: Date }>([
            { $match: { tenantId } },
            { $group: { _id: { client: '$client', service: '$service' }, latest: { $max: '$serviceDate' } } }
        ]);
        const latestByPair = new Map<string, Date>();
        for (const row of latestAgg) {
            latestByPair.set(`${row._id.client}|${row._id.service}`, row.latest);
        }

        const candidates = pending.filter((r) => {
            const latest = latestByPair.get(`${r.client}|${r.service}`);
            return !!latest && latest.getTime() > r.serviceDate.getTime();
        });

        const inactiveIds = new Set(
            (await Client.find({ tenantId, isActive: false }).select('_id').lean()).map((c) => String(c._id))
        );

        const groups = new Map<string, typeof candidates>();
        for (const c of candidates) {
            const key = `${c.client}|${c.service}`;
            groups.set(key, [...(groups.get(key) ?? []), c]);
        }

        console.log(`Candidatos (pending con visita posterior del mismo cliente+servicio): ${candidates.length}`);
        for (const [key, rows] of groups) {
            const [clientId, serviceId] = key.split('|');
            const baja = inactiveIds.has(clientId) ? ' [BAJA]' : '';
            console.log(`  cliente=${clientId}${baja} servicio=${serviceId}: ${rows.length}`);
            for (const r of rows) {
                console.log(`    - visita ${r._id} fecha=${r.serviceDate.toISOString().slice(0, 10)} retoque=${r.nextTouchupDate ? r.nextTouchupDate.toISOString().slice(0, 10) : '-'}`);
            }
        }
        totalCandidates += candidates.length;

        if (apply && candidates.length > 0) {
            // Siempre filtrado por tenantId.
            const result = await ServiceRecord.updateMany(
                { tenantId, touchupStatus: 'pending', _id: { $in: candidates.map((c) => c._id) } },
                { $set: { touchupStatus: 'completed' } }
            );
            totalUpdated += result.modifiedCount;
            console.log(`  -> Actualizados a 'completed': ${result.modifiedCount}`);
        }
    }

    console.log(`\n[diagnose-ux101] Candidatos totales: ${totalCandidates}. ${apply ? `Actualizados: ${totalUpdated}.` : 'Dry-run: nada fue modificado (usar --apply para aplicar).'}`);
    await mongoose.disconnect();
    process.exit(0);
};

run().catch(async (error) => {
    console.error('[diagnose-ux101] Error:', error);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
});
