import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const authState = vi.hoisted(() => ({ userId: null as string | null }));
const sendMock = vi.hoisted(() => vi.fn());
const mailMock = vi.hoisted(() => vi.fn());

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
    default: { setVapidDetails: vi.fn(), sendNotification: sendMock }
}));

vi.mock('../services/mailService', () => ({
    sendAppointmentReminder: mailMock
}));

import app from '../server';
import { Tenant } from '../models/Tenant';
import { Admin } from '../models/Admin';
import { Client } from '../models/Client';
import { Service } from '../models/Service';
import { Professional } from '../models/Professional';
import { Product } from '../models/Product';
import { ServiceRecord } from '../models/ServiceRecord';
import { Appointment } from '../models/Appointment';
import { PushSubscription } from '../models/PushSubscription';
import { getInactiveClientIds } from '../utils/activeClients';
import { runReminderCheck } from '../services/reminderScheduler';
import { runPushReminderCheck } from '../services/pushReminderScheduler';

const asUser = (userId: string | null) => {
    authState.userId = userId;
};

const USER_A = 'user_ux99_a';
type Oid = mongoose.Types.ObjectId;

let mongod: MongoMemoryServer;
let tenantA: Oid;
let tenantB: Oid;
let adminA: Oid;
let serviceA: Oid;
let activeClient: Oid;
let inactiveClient: Oid;

const mkClient = async (tenantId: Oid, firstName: string, isActive = true, extra: Record<string, unknown> = {}) =>
    (await Client.create({ tenantId, firstName, lastName: 'Test', isActive, ...extra }))._id as Oid;

const mkVisit = (tenantId: Oid, client: Oid, extra: Record<string, unknown> = {}) =>
    ServiceRecord.create({
        tenantId,
        service: serviceA,
        client,
        serviceDate: new Date('2026-03-10T00:00:00.000Z'),
        productsUsed: [],
        ...extra
    });

const mkAppt = (tenantId: Oid, client: Oid, extra: Record<string, unknown> = {}) =>
    Appointment.create({
        tenantId,
        client,
        service: serviceA,
        startTime: new Date('2026-03-10T13:00:00.000Z'),
        endTime: new Date('2026-03-10T14:00:00.000Z'),
        createdBy: adminA,
        isActive: true,
        status: 'pending',
        ...extra
    });

const inDays = (days: number, hour = 12) => {
    const d = new Date(Date.now() + days * 24 * 3600 * 1000);
    d.setUTCHours(hour, 0, 0, 0);
    return d;
};

describe('UX-99 / UX-100', () => {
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
            Tenant.deleteMany({}), Admin.deleteMany({}), ServiceRecord.deleteMany({}), Client.deleteMany({}),
            Appointment.deleteMany({}), Service.deleteMany({}), Professional.deleteMany({}),
            Product.deleteMany({}), PushSubscription.deleteMany({})
        ]);
        sendMock.mockReset();
        mailMock.mockReset();
        const a = await Tenant.create({ name: 'A' });
        const b = await Tenant.create({ name: 'B' });
        tenantA = a._id as Oid;
        tenantB = b._id as Oid;
        const admin = await Admin.create({ externalId: USER_A, email: 'a@test.com', tenantId: tenantA, role: 'ADMIN' });
        adminA = admin._id as Oid;
        serviceA = (await Service.create({ tenantId: tenantA, name: 'Corte', duration: 60 }))._id as Oid;
        activeClient = await mkClient(tenantA, 'Activa', true, { email: 'act@test.com' });
        inactiveClient = await mkClient(tenantA, 'Baja', false, { email: 'baja@test.com' });
        asUser(USER_A);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('UX-99 — helper', () => {
        it('devuelve solo ids inactivos del tenant pedido', async () => {
            const otherInactive = await mkClient(tenantB, 'OtraBaja', false);
            const idsA = (await getInactiveClientIds(tenantA)).map(String);
            expect(idsA).toEqual([String(inactiveClient)]);
            const idsB = (await getInactiveClientIds(tenantB)).map(String);
            expect(idsB).toEqual([String(otherInactive)]);
        });
    });

    describe('UX-99 — registros', () => {
        it('GET /api/registros excluye visitas de clientas de baja y ajusta meta.total', async () => {
            await mkVisit(tenantA, activeClient);
            await mkVisit(tenantA, inactiveClient);
            const res = await request(app).get('/api/registros');
            expect(res.status).toBe(200);
            expect(res.body.meta.total).toBe(1);
            expect(res.body.data).toHaveLength(1);
            expect(String(res.body.data[0].client._id)).toBe(String(activeClient));
        });

        it('GET /api/registros?clientId=<baja> devuelve vacio', async () => {
            await mkVisit(tenantA, inactiveClient);
            const res = await request(app).get(`/api/registros?clientId=${inactiveClient}`);
            expect(res.status).toBe(200);
            expect(res.body.meta.total).toBe(0);
        });

        it('GET /api/registros/cliente/:id -> 404 si baja o de otro tenant, 200 si activa', async () => {
            await mkVisit(tenantA, activeClient);
            const otherTenantClient = await mkClient(tenantB, 'Ajena');
            expect((await request(app).get(`/api/registros/cliente/${inactiveClient}`)).status).toBe(404);
            expect((await request(app).get(`/api/registros/cliente/${otherTenantClient}`)).status).toBe(404);
            const ok = await request(app).get(`/api/registros/cliente/${activeClient}`);
            expect(ok.status).toBe(200);
            expect(ok.body.meta.total).toBe(1);
        });

        it('GET /api/registros/retoques filtra antes del limit(7)', async () => {
            for (let i = 0; i < 8; i++) {
                await mkVisit(tenantA, inactiveClient, { nextTouchupDate: inDays(1 + i), touchupStatus: 'pending' });
            }
            await mkVisit(tenantA, activeClient, { nextTouchupDate: inDays(30), touchupStatus: 'pending' });
            const res = await request(app).get('/api/registros/retoques');
            expect(res.status).toBe(200);
            expect(res.body).toHaveLength(1);
            expect(String(res.body[0].client._id)).toBe(String(activeClient));
        });

        it('GET /api/registros/recientes excluye clientas de baja', async () => {
            await mkVisit(tenantA, activeClient);
            await mkVisit(tenantA, inactiveClient);
            const res = await request(app).get('/api/registros/recientes');
            expect(res.status).toBe(200);
            expect(res.body).toHaveLength(1);
        });
    });

    describe('UX-99 — dashboard', () => {
        it('stats cuenta solo clientas activas y sus visitas', async () => {
            await mkVisit(tenantA, activeClient, { touchupStatus: 'pending' });
            await mkVisit(tenantA, inactiveClient, { touchupStatus: 'pending' });
            const res = await request(app).get('/api/dashboard/stats');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ totalClients: 1, servicesDone: 1, upcomingTouchups: 1 });
        });
    });

    describe('UX-99 — turnos', () => {
        it('GET /api/turnos excluye turnos de clientas de baja', async () => {
            await mkAppt(tenantA, activeClient);
            await mkAppt(tenantA, inactiveClient);
            const res = await request(app).get('/api/turnos');
            expect(res.status).toBe(200);
            expect(res.body).toHaveLength(1);
            expect(String(res.body[0].client._id)).toBe(String(activeClient));
        });

        it('GET /api/turnos/proximos filtra antes del limit(7)', async () => {
            for (let i = 0; i < 8; i++) {
                await mkAppt(tenantA, inactiveClient, { startTime: inDays(1, 8 + i), endTime: inDays(1, 9 + i) });
            }
            await mkAppt(tenantA, activeClient, { startTime: inDays(5), endTime: inDays(5, 13) });
            const res = await request(app).get('/api/turnos/proximos');
            expect(res.status).toBe(200);
            expect(res.body).toHaveLength(1);
        });

        it('GET /api/turnos/pending-registration excluye clientas de baja', async () => {
            await mkAppt(tenantA, activeClient, { status: 'completed' });
            await mkAppt(tenantA, inactiveClient, { status: 'completed' });
            const res = await request(app).get('/api/turnos/pending-registration');
            expect(res.status).toBe(200);
            expect(res.body).toHaveLength(1);
        });

        it('GET /api/turnos/client/:id -> 404 si baja, 200 si activa', async () => {
            await mkAppt(tenantA, activeClient);
            expect((await request(app).get(`/api/turnos/client/${inactiveClient}`)).status).toBe(404);
            const ok = await request(app).get(`/api/turnos/client/${activeClient}`);
            expect(ok.status).toBe(200);
            expect(ok.body).toHaveLength(1);
        });

        it('el turno de una clienta de baja ya no bloquea el horario de la profesional', async () => {
            const pro = await Professional.create({ tenantId: tenantA, name: 'Pro', color: '#112233' });
            const start = inDays(3, 15);
            await mkAppt(tenantA, inactiveClient, {
                professional: pro._id, startTime: start, endTime: new Date(start.getTime() + 3600000)
            });
            const res = await request(app).post('/api/turnos').send({
                client: String(activeClient), professional: String(pro._id), startTime: start.toISOString()
            });
            expect(res.status).toBe(201);
        });
    });

    describe('UX-99 — reportes', () => {
        it('REP-1 turnos, REP-2 ocupación, servicios, productos y clientes excluyen clientas de baja', async () => {
            const product = await Product.create({ tenantId: tenantA, name: 'Tinte', brand: 'X', stock: 10 });
            const productsUsed = [{ product: product._id, quantity: 2, usedExistingUnit: false }];
            await mkAppt(tenantA, activeClient);
            await mkAppt(tenantA, inactiveClient);
            await mkVisit(tenantA, activeClient, { productsUsed });
            await mkVisit(tenantA, inactiveClient, { productsUsed });
            const range = 'from=2026-03-01&to=2026-03-31';

            const turnos = await request(app).get(`/api/reportes/turnos?${range}`);
            expect(turnos.body.totals.total).toBe(1);

            const ocupacion = await request(app).get(`/api/reportes/ocupacion?${range}`);
            expect(ocupacion.body.total).toBe(1);

            const servicios = await request(app).get(`/api/reportes/servicios?${range}`);
            expect(servicios.body.totals).toEqual({ visits: 1, clientsServed: 1 });

            const productos = await request(app).get(`/api/reportes/productos?${range}`);
            expect(productos.body.totals.usages).toBe(1);
            expect(productos.body.totals.unitsConsumed).toBe(2);

            const clientes = await request(app).get(`/api/reportes/clientes?${range}`);
            expect(clientes.body.totals.clientsServed).toBe(1);
        });
    });

    describe('UX-99 — schedulers', () => {
        it('runReminderCheck no envía mail a clientas de baja', async () => {
            const soon = new Date(Date.now() + 2 * 3600 * 1000);
            const later = new Date(soon.getTime() + 3600000);
            await mkAppt(tenantA, activeClient, { startTime: soon, endTime: later, reminderSent: false });
            await mkAppt(tenantA, inactiveClient, { startTime: soon, endTime: later, reminderSent: false });
            await runReminderCheck();
            expect(mailMock).toHaveBeenCalledTimes(1);
            expect(mailMock.mock.calls[0][1].client.email).toBe('act@test.com');
        });

        it('runPushReminderCheck no incluye turnos ni retoques de clientas de baja', async () => {
            const now = new Date();
            const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0);
            const end = new Date(start.getTime() + 3600000);
            await mkAppt(tenantA, inactiveClient, { startTime: start, endTime: end });
            await mkVisit(tenantA, inactiveClient, { touchupStatus: 'pending', nextTouchupDate: start });
            await PushSubscription.create({
                tenantId: tenantA, adminId: adminA, endpoint: 'https://push.test/1', keys: { p256dh: 'p', auth: 'a' }
            });

            await runPushReminderCheck();
            expect(sendMock).not.toHaveBeenCalled();

            await mkAppt(tenantA, activeClient, { startTime: start, endTime: end });
            await runPushReminderCheck();
            expect(sendMock).toHaveBeenCalledTimes(1);
            const payload = JSON.parse(sendMock.mock.calls[0][1] as string);
            expect(payload.body).toContain('Activa');
            expect(payload.body).not.toContain('Baja');
        });
    });

    describe('UX-100 — turno <-> visita', () => {
        const completeAppt = async (appointmentId: string, body: Record<string, unknown> = {}) =>
            request(app).post(`/api/turnos/${appointmentId}/complete`).send(body);

        it('completar persiste professional en la visita (bugfix)', async () => {
            const pro = await Professional.create({ tenantId: tenantA, name: 'Pro', color: '#112233' });
            const appt = await mkAppt(tenantA, activeClient, { professional: pro._id });
            const res = await completeAppt(String(appt._id));
            expect(res.status).toBe(201);
            const record = await ServiceRecord.findOne({ appointment: appt._id });
            expect(String(record!.professional)).toBe(String(pro._id));
        });

        it('borrar la visita devuelve el turno a pending y sale de pending-registration', async () => {
            const appt = await mkAppt(tenantA, activeClient);
            const res = await completeAppt(String(appt._id));
            expect(res.status).toBe(201);
            const recordId = res.body.serviceRecord._id;
            expect((await request(app).get('/api/turnos/pending-registration')).body).toHaveLength(0);

            const del = await request(app).delete(`/api/registros/${recordId}`);
            expect(del.status).toBe(200);
            const after = await Appointment.findById(appt._id);
            expect(after!.status).toBe('pending');
            expect((await request(app).get('/api/turnos/pending-registration')).body).toHaveLength(0);
        });

        it('borrar la visita cancela el turno-retoque auto-creado', async () => {
            const appt = await mkAppt(tenantA, activeClient);
            const touchup = inDays(20).toISOString();
            const res = await completeAppt(String(appt._id), { nextTouchupDate: touchup });
            expect(res.status).toBe(201);
            const touchupId = res.body.touchupAppointment._id;
            const other = await mkAppt(tenantA, activeClient, { notes: 'otro', startTime: new Date(touchup), endTime: new Date(touchup) });

            await request(app).delete(`/api/registros/${res.body.serviceRecord._id}`);
            expect((await Appointment.findById(touchupId))!.status).toBe('cancelled');
            expect((await Appointment.findById(other._id))!.status).toBe('pending');
        });

        it('borrar una visita sin turno no falla', async () => {
            const record = await mkVisit(tenantA, activeClient);
            const del = await request(app).delete(`/api/registros/${record._id}`);
            expect(del.status).toBe(200);
        });

        it('borrar la visita de otro tenant -> 404 y no toca turnos', async () => {
            const otherClient = await mkClient(tenantB, 'Ajena');
            const otherAppt = await mkAppt(tenantB, otherClient, { status: 'completed' });
            const otherRecord = await mkVisit(tenantB, otherClient, { appointment: otherAppt._id });
            const del = await request(app).delete(`/api/registros/${otherRecord._id}`);
            expect(del.status).toBe(404);
            expect((await Appointment.findById(otherAppt._id))!.status).toBe('completed');
            expect(await ServiceRecord.countDocuments({ _id: otherRecord._id })).toBe(1);
        });
    });
});
