/**
 * UX-103 — Normalización de teléfonos existentes (Client.phone → +549... / E.164).
 *
 * Por defecto es DRY-RUN (no escribe). Con --apply hace $set de `phone` SOLO en los
 * normalizables; los ambiguos/inválidos se reportan y NO se tocan. Idempotente: los
 * teléfonos ya normalizados no se listan ni se reescriben. Scope por tenant (agrupa por tenantId).
 *
 * Ejecutar (desde la raíz del monorepo):
 *   pnpm --filter @estetica/server exec ts-node src/scripts/normalize-client-phones.ts          (dry-run)
 *   pnpm --filter @estetica/server exec ts-node src/scripts/normalize-client-phones.ts --apply
 *
 * Requiere DATABASE_URL en el entorno (apps/server/.env).
 */

import mongoose from 'mongoose';
import { Tenant } from '../models/Tenant';
import { Client } from '../models/Client';
import { normalizeArPhone } from '../utils/phone';

const run = async () => {
    const apply = process.argv.includes('--apply');

    if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
        process.loadEnvFile();
    }
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
        console.error('[normalize-client-phones] Falta DATABASE_URL en el entorno. Abortando.');
        process.exit(1);
    }

    await mongoose.connect(dbUrl);
    console.log(`[normalize-client-phones] Conectado. Modo: ${apply ? 'APPLY (escribe)' : 'DRY-RUN (solo lectura)'}`);

    const tenants = await Tenant.find({}).select('_id name');
    let totalFix = 0;
    let totalSkip = 0;

    for (const tenant of tenants) {
        const clients = await Client.find({ tenantId: tenant._id, phone: { $exists: true, $nin: [null, ''] } }).select('_id firstName lastName phone');
        const fixes: { id: mongoose.Types.ObjectId; name: string; from: string; to: string }[] = [];
        const skipped: { name: string; phone: string }[] = [];

        for (const c of clients) {
            const phone = c.phone as string;
            const normalized = normalizeArPhone(phone);
            const name = `${c.firstName} ${c.lastName ?? ''}`.trim();
            if (normalized === null) skipped.push({ name, phone });
            else if (normalized !== phone) fixes.push({ id: c._id as mongoose.Types.ObjectId, name, from: phone, to: normalized });
        }

        console.log(`\n== Tenant ${tenant._id} (${tenant.name}) — normalizables: ${fixes.length}, ambiguos/inválidos: ${skipped.length}`);
        fixes.forEach(f => console.log(`  [OK]   ${f.name}: "${f.from}" -> "${f.to}"`));
        skipped.forEach(s => console.log(`  [SKIP] ${s.name}: "${s.phone}" (no se toca)`));

        if (apply) {
            for (const f of fixes) {
                await Client.updateOne({ _id: f.id, tenantId: tenant._id }, { $set: { phone: f.to } });
            }
        }
        totalFix += fixes.length;
        totalSkip += skipped.length;
    }

    console.log(`\n[normalize-client-phones] Total normalizables: ${totalFix}${apply ? ' (aplicados)' : ' (sin aplicar; usar --apply)'}; ambiguos/inválidos sin tocar: ${totalSkip}.`);
    await mongoose.disconnect();
};

run().catch(err => {
    console.error('[normalize-client-phones] Error:', err);
    process.exit(1);
});
