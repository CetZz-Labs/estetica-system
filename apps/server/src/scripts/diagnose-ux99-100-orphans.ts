/**
 * Diagnóstico UX-99 / UX-100 — SOLO LECTURA (no borra ni actualiza nada).
 *
 * Reporta por tenant:
 *   (a) Clientas con isActive:false y cuántas visitas / turnos pendientes-confirmados futuros /
 *       retoques pendientes conservan (datos que UX-99 oculta de listados, KPIs y reportes).
 *   (b) Turnos 'completed' activos cuya _id no figura en ServiceRecord.appointment (los mismos
 *       que getPendingRegistration; puede incluir turnos marcados completed a mano, no solo
 *       huérfanos de un borrado de visita).
 *   (c) Visitas con appointment seteado y sin professional (backfill posible desde Appointment.professional).
 *
 * La reparación se hace aparte, con confirmación del usuario.
 *
 * Ejecutar (desde la raíz del monorepo):
 *   pnpm --filter @estetica/server exec ts-node src/scripts/diagnose-ux99-100-orphans.ts
 *
 * Requiere DATABASE_URL en el entorno (apps/server/.env).
 */

import mongoose from 'mongoose';
import { Tenant } from '../models/Tenant';
import { Client } from '../models/Client';
import { ServiceRecord } from '../models/ServiceRecord';
import { Appointment } from '../models/Appointment';

const run = async () => {
    if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
        process.loadEnvFile();
    }

    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
        console.error('[diagnose-ux99-100] Falta DATABASE_URL en el entorno. Abortando.');
        process.exit(1);
    }

    await mongoose.connect(dbUrl);
    console.log('[diagnose-ux99-100] Conectado a MongoDB (solo lectura).');

    const now = new Date();
    const tenants = await Tenant.find({}).select('_id name').lean();

    for (const tenant of tenants) {
        const tenantId = tenant._id;
        console.log(`\n=== Tenant ${tenantId} (${tenant.name}) ===`);

        // (a) Clientas de baja con datos remanentes
        const inactiveClients = await Client.find({ tenantId, isActive: false }).select('firstName lastName').lean();
        console.log(`(a) Clientas de baja: ${inactiveClients.length}`);
        for (const c of inactiveClients) {
            const [visits, futureAppts, pendingTouchups] = await Promise.all([
                ServiceRecord.countDocuments({ tenantId, client: c._id }),
                Appointment.countDocuments({
                    tenantId, client: c._id, isActive: true,
                    status: { $in: ['pending', 'confirmed'] }, startTime: { $gte: now }
                }),
                ServiceRecord.countDocuments({ tenantId, client: c._id, touchupStatus: 'pending' })
            ]);
            console.log(`    - ${c._id} ${c.firstName} ${c.lastName}: visitas=${visits}, turnos futuros=${futureAppts}, retoques pendientes=${pendingTouchups}`);
        }

        // (b) Turnos completados sin visita vinculada
        const linkedIds = await ServiceRecord.find({ tenantId }).distinct('appointment');
        const orphanAppts = await Appointment.find({
            tenantId, isActive: true, status: 'completed', _id: { $nin: linkedIds }
        }).select('client startTime').lean();
        console.log(`(b) Turnos completados sin visita vinculada: ${orphanAppts.length}`);
        for (const a of orphanAppts) {
            console.log(`    - turno ${a._id} cliente=${a.client} inicio=${a.startTime.toISOString()}`);
        }

        // (c) Visitas de turno sin profesional
        const noPro = await ServiceRecord.countDocuments({
            tenantId, appointment: { $ne: null }, professional: { $exists: false }
        });
        console.log(`(c) Visitas con turno vinculado y sin profesional: ${noPro}`);
    }

    await mongoose.disconnect();
    console.log('\n[diagnose-ux99-100] Desconectado. Diagnóstico finalizado (nada fue modificado).');
    process.exit(0);
};

run().catch(async (error) => {
    console.error('[diagnose-ux99-100] Error durante el diagnóstico:', error);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
});
