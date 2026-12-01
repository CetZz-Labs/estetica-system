import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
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

vi.mock('../config/pushConfig', () => ({
    pushConfig: { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:test@test.com' }
}));

vi.mock('web-push', () => ({
    default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() }
}));

vi.mock('../services/mailService', () => ({
    sendAppointmentReminder: vi.fn()
}));

import app from '../server';
import { Tenant } from '../models/Tenant';
import { Admin } from '../models/Admin';
import { Client } from '../models/Client';
import { Service } from '../models/Service';
import { Product } from '../models/Product';
import { Professional } from '../models/Professional';
import { ServiceRecord } from '../models/ServiceRecord';
import { Appointment } from '../models/Appointment';

const USER = 'user_ux102';
type Oid = mongoose.Types.ObjectId;

let mongod: MongoMemoryServer;
let tenantId: Oid;
let adminId: Oid;
let clientId: Oid;
let serviceId: Oid;
let proId: Oid;
let productId: Oid;

// "Ahora" fijo: 2026-12-01 15:00 UTC = 12:00 ART del 1/12.
const NOW = '2026-12-01T15:00:00Z';

const mkAppt = (startTime: string) =>
    Appointment.create({
        tenantId, client: clientId, service: serviceId, professional: proId,
        startTime: new Date(startTime), endTime: new Date(new Date(startTime).getTime() + 3600000),
        status: 'pending', createdBy: adminId, isActive: true
    });

const complete = (id: unknown, body: Record<string, unknown> = {}) =>
    request(app).post(`/api/turnos/${id}/complete`).send(body);

const postRecord = (serviceDate: string, extra: Record<string, unknown> = {}) =>
    request(app).post('/api/registros').send({
        client: String(clientId), service: String(serviceId), professional: String(proId), serviceDate, ...extra
    });

describe('UX-102 — confirmación de fechas futuras (409 FUTURE_DATE_CONFIRMATION_REQUIRED)', () => {
    beforeAll(async () => {
        mongod = await MongoMemoryServer.create();
        await mongoose.connect(mongod.getUri());
    });

    afterAll(async () => {
        await mongoose.disconnect();
        await mongod.stop();
    });

    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(NOW));
        await Promise.all([
            Tenant.deleteMany({}), Admin.deleteMany({}), Client.deleteMany({}), Service.deleteMany({}),
            Product.deleteMany({}), Professional.deleteMany({}), ServiceRecord.deleteMany({}), Appointment.deleteMany({})
        ]);
        tenantId = (await Tenant.create({ name: 'A' }))._id as Oid;
        adminId = (await Admin.create({ externalId: USER, email: 'a@test.com', tenantId, role: 'ADMIN' }))._id as Oid;
        clientId = (await Client.create({ tenantId, firstName: 'Ana', lastName: 'T' }))._id as Oid;
        serviceId = (await Service.create({ tenantId, name: 'Corte', duration: 60 }))._id as Oid;
        proId = (await Professional.create({ tenantId, name: 'Pro', color: '#112233', isActive: true }))._id as Oid;
        productId = (await Product.create({ tenantId, name: 'Tinte', brand: 'X', stock: 5 }))._id as Oid;
        authState.userId = USER;
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('POST /api/turnos/:id/complete', () => {
        it('turno de día futuro sin confirmación -> 409 y no muta nada (turno ni stock ni visita)', async () => {
            const appt = await mkAppt('2026-12-03T15:00:00Z');
            const res = await complete(appt._id, { productsUsed: [{ product: String(productId), quantity: 2 }] });
            expect(res.status).toBe(409);
            expect(res.body).toEqual({
                error: 'La fecha es futura. Confirmá para continuar.',
                code: 'FUTURE_DATE_CONFIRMATION_REQUIRED'
            });
            expect((await Appointment.findById(appt._id))!.status).toBe('pending');
            expect((await Product.findById(productId))!.stock).toBe(5);
            expect(await ServiceRecord.countDocuments({})).toBe(0);
        });

        it('con confirmFutureDate:true procede', async () => {
            const appt = await mkAppt('2026-12-03T15:00:00Z');
            const res = await complete(appt._id, { confirmFutureDate: true });
            expect(res.status).toBe(201);
            expect((await Appointment.findById(appt._id))!.status).toBe('completed');
            expect(await ServiceRecord.countDocuments({})).toBe(1);
        });

        it('confirmFutureDate distinto de true (string "false") no confirma', async () => {
            const appt = await mkAppt('2026-12-03T15:00:00Z');
            const res = await complete(appt._id, { confirmFutureDate: 'false' });
            expect(res.status).toBe(409);
        });

        it('turno de HOY con hora futura se completa sin confirmación', async () => {
            const appt = await mkAppt('2026-12-01T21:00:00Z'); // 18:00 ART de hoy, posterior a "ahora"
            const res = await complete(appt._id);
            expect(res.status).toBe(201);
        });

        it('borde de tz: 2026-12-02T01:00Z = 22:00 ART del 1/12 (hoy) -> sin confirmación', async () => {
            const appt = await mkAppt('2026-12-02T01:00:00Z');
            const res = await complete(appt._id);
            expect(res.status).toBe(201);
        });

        it('borde de tz: 2026-12-02T03:00Z = 00:00 ART del 2/12 (mañana) -> 409', async () => {
            const appt = await mkAppt('2026-12-02T03:00:00Z');
            const res = await complete(appt._id);
            expect(res.status).toBe(409);
        });

        it('turno pasado se completa sin confirmación', async () => {
            const appt = await mkAppt('2026-11-20T15:00:00Z');
            expect((await complete(appt._id)).status).toBe(201);
        });
    });

    describe('POST /api/registros', () => {
        it('fecha futura sin confirmación -> 409 sin tocar stock; con confirmación -> 201', async () => {
            const productsUsed = [{ product: String(productId), quantity: 2 }];
            const denied = await postRecord('2026-12-02', { productsUsed });
            expect(denied.status).toBe(409);
            expect(denied.body.code).toBe('FUTURE_DATE_CONFIRMATION_REQUIRED');
            expect((await Product.findById(productId))!.stock).toBe(5);
            expect(await ServiceRecord.countDocuments({})).toBe(0);

            const ok = await postRecord('2026-12-02', { productsUsed, confirmFutureDate: true });
            expect(ok.status).toBe(201);
            expect((await Product.findById(productId))!.stock).toBe(3);
        });

        it('fecha de hoy -> 201 sin confirmación', async () => {
            expect((await postRecord('2026-12-01')).status).toBe(201);
        });

        it('borde de tz con reloj 2026-12-02T01:00Z (22:00 ART del 1/12): 2026-12-01 es hoy, 2026-12-02 es futuro', async () => {
            vi.setSystemTime(new Date('2026-12-02T01:00:00Z'));
            expect((await postRecord('2026-12-01')).status).toBe(201);
            expect((await postRecord('2026-12-02')).status).toBe(409);
        });

        it('backfill sigue exigiendo fecha pasada (400 si es futura), sin 409', async () => {
            const res = await postRecord('2026-12-05', { isBackfill: true });
            expect(res.status).toBe(400);
        });

        it('confirmFutureDate no booleano -> 400 de validación', async () => {
            const res = await postRecord('2026-12-02', { confirmFutureDate: 'quizas' });
            expect(res.status).toBe(400);
        });
    });

    describe('PUT /api/registros/:id', () => {
        const mkRecord = (serviceDate: string) =>
            ServiceRecord.create({
                tenantId, client: clientId, service: serviceId,
                serviceDate: new Date(`${serviceDate}T00:00:00.000Z`), productsUsed: [], touchupStatus: 'completed'
            });

        it('cambiar a fecha futura sin confirmación -> 409; con confirmación -> 200', async () => {
            const rec = await mkRecord('2026-11-20');
            const denied = await request(app).put(`/api/registros/${rec._id}`).send({ serviceDate: '2026-12-05' });
            expect(denied.status).toBe(409);
            expect(denied.body.code).toBe('FUTURE_DATE_CONFIRMATION_REQUIRED');
            expect((await ServiceRecord.findById(rec._id))!.serviceDate.toISOString()).toBe('2026-11-20T00:00:00.000Z');

            const ok = await request(app).put(`/api/registros/${rec._id}`).send({ serviceDate: '2026-12-05', confirmFutureDate: true });
            expect(ok.status).toBe(200);
        });

        it('fecha pasada o sin cambio no pide confirmación (aunque la actual sea futura)', async () => {
            const rec = await mkRecord('2026-12-05');
            const same = await request(app).put(`/api/registros/${rec._id}`).send({ serviceDate: '2026-12-05', notes: 'x' });
            expect(same.status).toBe(200);
            const past = await request(app).put(`/api/registros/${rec._id}`).send({ serviceDate: '2026-11-01' });
            expect(past.status).toBe(200);
        });

        it('PUT sin serviceDate no exige confirmación', async () => {
            const rec = await mkRecord('2026-11-20');
            expect((await request(app).put(`/api/registros/${rec._id}`).send({ notes: 'ok' })).status).toBe(200);
        });
    });
});
