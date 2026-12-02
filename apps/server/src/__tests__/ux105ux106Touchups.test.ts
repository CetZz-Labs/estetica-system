import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const authState = vi.hoisted(() => ({ userId: null as string | null }));

vi.mock('@clerk/express', () => ({
    getAuth: () => ({ userId: authState.userId }),
    clerkMiddleware: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    requireAuth: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    clerkClient: { users: { getUser: vi.fn() } }
}));

vi.mock('../config/db', () => ({
    connectDB: vi.fn()
}));

import app from '../server';
import { Tenant, DEFAULT_TOUCHUP_TEMPLATE } from '../models/Tenant';
import { Admin } from '../models/Admin';
import { Client } from '../models/Client';
import { Service } from '../models/Service';
import { ServiceRecord } from '../models/ServiceRecord';
import { toLocalDateString, zonedTimeToUtc } from '../utils/dateUtils';

const USER_ADMIN = 'user_ux105_admin';
const USER_PRO = 'user_ux105_pro';
const TZ = 'America/Argentina/Buenos_Aires';
type Oid = mongoose.Types.ObjectId;

let mongod: MongoMemoryServer;
let tenantA: Oid;
let tenantB: Oid;
let serviceA: Oid;
let activeClient: Oid;
let inactiveClient: Oid;

const asUser = (userId: string | null) => {
    authState.userId = userId;
};

const mkClient = async (tenantId: Oid, firstName: string, isActive = true) =>
    (await Client.create({ tenantId, firstName, lastName: 'Test', isActive, phone: '+5491155551234' }))._id as Oid;

const mkVisit = (tenantId: Oid, client: Oid, extra: Record<string, unknown> = {}) =>
    ServiceRecord.create({
        tenantId,
        service: serviceA,
        client,
        serviceDate: new Date('2026-03-10T00:00:00.000Z'),
        productsUsed: [],
        touchupStatus: 'pending',
        ...extra
    });

// Instante a las `hour`:00 (hora local del tenant) del día de hoy + offset en días.
const localDay = (offsetDays: number, hour = 12) => {
    const [y, m, d] = toLocalDateString(new Date(), TZ).split('-').map(Number);
    const day = new Date(Date.UTC(y, m - 1, d + offsetDays)).toISOString().slice(0, 10);
    return zonedTimeToUtc(day, `${String(hour).padStart(2, '0')}:00`, TZ);
};

describe('UX-105 / UX-106 — avisos de retoque por WhatsApp', () => {
    beforeAll(async () => {
        mongod = await MongoMemoryServer.create();
        await mongoose.connect(mongod.getUri());
    });

    afterAll(async () => {
        await mongoose.disconnect();
        await mongod.stop();
    });

    beforeEach(async () => {
        await Promise.all([
            Tenant.deleteMany({}), Admin.deleteMany({}), ServiceRecord.deleteMany({}),
            Client.deleteMany({}), Service.deleteMany({})
        ]);
        tenantA = (await Tenant.create({ name: 'A' }))._id as Oid;
        tenantB = (await Tenant.create({ name: 'B' }))._id as Oid;
        await Admin.create({ externalId: USER_ADMIN, email: 'a@test.com', tenantId: tenantA, role: 'ADMIN' });
        await Admin.create({ externalId: USER_PRO, email: 'p@test.com', tenantId: tenantA, role: 'PROFESSIONAL' });
        serviceA = (await Service.create({ tenantId: tenantA, name: 'Corte', duration: 60 }))._id as Oid;
        activeClient = await mkClient(tenantA, 'Activa');
        inactiveClient = await mkClient(tenantA, 'Baja', false);
        asUser(USER_ADMIN);
    });

    describe('UX-105 — plantilla en /api/negocio', () => {
        it('GET devuelve el default si el tenant no la tiene guardada', async () => {
            await Tenant.collection.updateOne({ _id: tenantA }, { $unset: { whatsappTemplates: '' } });
            const res = await request(app).get('/api/negocio');
            expect(res.status).toBe(200);
            expect(res.body.tenant.whatsappTemplates.touchup).toBe(DEFAULT_TOUCHUP_TEMPLATE);
        });

        it('PUT actualiza la plantilla (trim) y no toca otros campos', async () => {
            const res = await request(app).put('/api/negocio').send({ whatsappTemplates: { touchup: '  Hola {nombre}!  ' } });
            expect(res.status).toBe(200);
            expect(res.body.tenant.whatsappTemplates.touchup).toBe('Hola {nombre}!');
            expect(res.body.tenant.name).toBe('A');
        });

        it('PUT rechaza plantilla vacia o demasiado larga (400)', async () => {
            const empty = await request(app).put('/api/negocio').send({ whatsappTemplates: { touchup: '   ' } });
            expect(empty.status).toBe(400);
            const long = await request(app).put('/api/negocio').send({ whatsappTemplates: { touchup: 'x'.repeat(501) } });
            expect(long.status).toBe(400);
        });

        it('PUT ignora claves desconocidas de whatsappTemplates (400 si no queda nada valido)', async () => {
            const res = await request(app).put('/api/negocio').send({ whatsappTemplates: { otra: 'x' } });
            expect(res.status).toBe(400);
        });

        it('PUT solo ADMIN (PROFESSIONAL -> 403)', async () => {
            asUser(USER_PRO);
            const res = await request(app).put('/api/negocio').send({ whatsappTemplates: { touchup: 'Hola' } });
            expect(res.status).toBe(403);
        });
    });

    describe('UX-105 — PATCH /api/registros/:id/aviso-whatsapp', () => {
        it('marca touchupNotifiedAt en un retoque pendiente', async () => {
            const rec = await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(1) });
            const res = await request(app).patch(`/api/registros/${rec._id}/aviso-whatsapp`);
            expect(res.status).toBe(200);
            expect(res.body.touchupNotifiedAt).toBeTruthy();
            expect((await ServiceRecord.findById(rec._id))!.touchupNotifiedAt).toBeInstanceOf(Date);
        });

        it('404 cross-tenant y no modifica el registro ajeno', async () => {
            const otherClient = await mkClient(tenantB, 'Ajena');
            const rec = await mkVisit(tenantB, otherClient, { nextTouchupDate: localDay(1) });
            const res = await request(app).patch(`/api/registros/${rec._id}/aviso-whatsapp`);
            expect(res.status).toBe(404);
            expect((await ServiceRecord.findById(rec._id))!.touchupNotifiedAt).toBeUndefined();
        });

        it('400 si el retoque no esta pending o no tiene fecha', async () => {
            const done = await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(1), touchupStatus: 'completed' });
            const noDate = await mkVisit(tenantA, activeClient);
            expect((await request(app).patch(`/api/registros/${done._id}/aviso-whatsapp`)).status).toBe(400);
            expect((await request(app).patch(`/api/registros/${noDate._id}/aviso-whatsapp`)).status).toBe(400);
        });

        it('400 con id invalido y 403 para PROFESSIONAL', async () => {
            expect((await request(app).patch('/api/registros/abc/aviso-whatsapp')).status).toBe(400);
            const rec = await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(1) });
            asUser(USER_PRO);
            expect((await request(app).patch(`/api/registros/${rec._id}/aviso-whatsapp`)).status).toBe(403);
        });

        it('PUT con nextTouchupDate distinta resetea el aviso; misma fecha o sin fecha lo conserva', async () => {
            const date = localDay(5);
            const rec = await mkVisit(tenantA, activeClient, { nextTouchupDate: date, touchupNotifiedAt: new Date() });

            const same = await request(app).put(`/api/registros/${rec._id}`).send({ nextTouchupDate: date.toISOString() });
            expect(same.status).toBe(200);
            expect((await ServiceRecord.findById(rec._id))!.touchupNotifiedAt).toBeInstanceOf(Date);

            const notes = await request(app).put(`/api/registros/${rec._id}`).send({ notes: 'x' });
            expect(notes.status).toBe(200);
            expect((await ServiceRecord.findById(rec._id))!.touchupNotifiedAt).toBeInstanceOf(Date);

            const changed = await request(app).put(`/api/registros/${rec._id}`).send({ nextTouchupDate: localDay(8).toISOString() });
            expect(changed.status).toBe(200);
            expect(changed.body.touchupNotifiedAt).toBeUndefined();
            expect((await ServiceRecord.findById(rec._id))!.touchupNotifiedAt).toBeUndefined();
        });

        it('touchupNotifiedAt viaja en GET /retoques y en el historial de la clienta', async () => {
            const rec = await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(2) });
            await request(app).patch(`/api/registros/${rec._id}/aviso-whatsapp`);
            const list = await request(app).get('/api/registros/retoques');
            expect(list.body[0].touchupNotifiedAt).toBeTruthy();
            const hist = await request(app).get(`/api/registros/cliente/${activeClient}`);
            expect(hist.body.data[0].touchupNotifiedAt).toBeTruthy();
        });
    });

    describe('UX-106 — GET /api/registros/retoques/recordatorios', () => {
        it('separa vencidos (antes de hoy) y semana (hoy..hoy+7), ordenados asc, fuera de ventana excluido', async () => {
            const yesterdayLate = await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(-1, 23) });
            const older = await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(-10) });
            const todayEarly = await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(0, 0) });
            const day7Late = await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(7, 23) });
            await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(8, 0) }); // fuera de ventana
            await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(-2), touchupStatus: 'completed' });
            await mkVisit(tenantA, activeClient); // sin fecha

            const res = await request(app).get('/api/registros/retoques/recordatorios');
            expect(res.status).toBe(200);
            expect(res.body.overdue.map((r: { _id: string }) => r._id)).toEqual([String(older._id), String(yesterdayLate._id)]);
            expect(res.body.thisWeek.map((r: { _id: string }) => r._id)).toEqual([String(todayEarly._id), String(day7Late._id)]);
        });

        it('cada item trae los campos del contrato y client/service poblados', async () => {
            const notifiedAt = new Date();
            await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(1), touchupNotifiedAt: notifiedAt });
            const res = await request(app).get('/api/registros/retoques/recordatorios');
            const item = res.body.thisWeek[0];
            expect(item.serviceDate).toBeTruthy();
            expect(item.nextTouchupDate).toBeTruthy();
            expect(item.touchupNotifiedAt).toBeTruthy();
            expect(item.client).toMatchObject({ firstName: 'Activa', lastName: 'Test', phone: '+5491155551234' });
            expect(String(item.client._id)).toBe(String(activeClient));
            expect(item.service).toMatchObject({ name: 'Corte' });
        });

        it('excluye clientas de baja', async () => {
            await mkVisit(tenantA, inactiveClient, { nextTouchupDate: localDay(-3) });
            await mkVisit(tenantA, inactiveClient, { nextTouchupDate: localDay(2) });
            await mkVisit(tenantA, activeClient, { nextTouchupDate: localDay(2) });
            const res = await request(app).get('/api/registros/retoques/recordatorios');
            expect(res.body.overdue).toHaveLength(0);
            expect(res.body.thisWeek).toHaveLength(1);
        });

        it('aislamiento por tenant', async () => {
            const otherClient = await mkClient(tenantB, 'Ajena');
            await mkVisit(tenantB, otherClient, { nextTouchupDate: localDay(-3) });
            await mkVisit(tenantB, otherClient, { nextTouchupDate: localDay(2) });
            const res = await request(app).get('/api/registros/retoques/recordatorios');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ overdue: [], thisWeek: [] });
        });

        it('limita a 50 por grupo', async () => {
            const docs = Array.from({ length: 55 }, (_, i) => ({
                tenantId: tenantA, service: serviceA, client: activeClient,
                serviceDate: new Date('2026-03-10T00:00:00.000Z'), productsUsed: [],
                touchupStatus: 'pending', nextTouchupDate: new Date(localDay(-60).getTime() + i * 3600000)
            }));
            await ServiceRecord.insertMany(docs);
            const res = await request(app).get('/api/registros/retoques/recordatorios');
            expect(res.body.overdue).toHaveLength(50);
        });

        it('solo ADMIN (PROFESSIONAL -> 403)', async () => {
            asUser(USER_PRO);
            const res = await request(app).get('/api/registros/retoques/recordatorios');
            expect(res.status).toBe(403);
        });
    });
});
