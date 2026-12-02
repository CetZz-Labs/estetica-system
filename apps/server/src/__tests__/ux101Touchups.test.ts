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
import { Professional } from '../models/Professional';
import { ServiceRecord } from '../models/ServiceRecord';
import { Appointment } from '../models/Appointment';

const USER_A = 'user_ux101_a';
type Oid = mongoose.Types.ObjectId;

let mongod: MongoMemoryServer;
let tenantA: Oid;
let tenantB: Oid;
let adminA: Oid;
let serviceA: Oid;
let serviceB: Oid;
let serviceTenantB: Oid;
let clientA: Oid;
let clientOther: Oid;
let clientTenantB: Oid;
let pro: Oid;

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const future = (days: number) => {
    const x = new Date(Date.now() + days * 24 * 3600 * 1000);
    x.setUTCHours(15, 0, 0, 0);
    return x;
};

const mkVisit = (tenantId: Oid, client: Oid, service: Oid, serviceDate: string, extra: Record<string, unknown> = {}) =>
    ServiceRecord.create({ tenantId, client, service, serviceDate: d(serviceDate), productsUsed: [], touchupStatus: 'pending', ...extra });

const statusOf = async (id: unknown) => (await ServiceRecord.findById(id))!.touchupStatus;

const postBackfill = (serviceDate: string, extra: Record<string, unknown> = {}) =>
    request(app).post('/api/registros').send({
        client: String(clientA), service: String(serviceA), professional: String(pro),
        serviceDate, isBackfill: true, ...extra
    });

describe('UX-101 — cierre de retoques por visita de origen', () => {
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
            Appointment.deleteMany({}), Service.deleteMany({}), Professional.deleteMany({})
        ]);
        tenantA = (await Tenant.create({ name: 'A' }))._id as Oid;
        tenantB = (await Tenant.create({ name: 'B' }))._id as Oid;
        adminA = (await Admin.create({ externalId: USER_A, email: 'a@test.com', tenantId: tenantA, role: 'ADMIN' }))._id as Oid;
        serviceA = (await Service.create({ tenantId: tenantA, name: 'Corte', duration: 60 }))._id as Oid;
        serviceB = (await Service.create({ tenantId: tenantA, name: 'Color', duration: 60 }))._id as Oid;
        serviceTenantB = (await Service.create({ tenantId: tenantB, name: 'Corte', duration: 60 }))._id as Oid;
        clientA = (await Client.create({ tenantId: tenantA, firstName: 'Ana', lastName: 'T' }))._id as Oid;
        clientOther = (await Client.create({ tenantId: tenantA, firstName: 'Otra', lastName: 'T' }))._id as Oid;
        clientTenantB = (await Client.create({ tenantId: tenantB, firstName: 'Ana', lastName: 'B' }))._id as Oid;
        pro = (await Professional.create({ tenantId: tenantA, name: 'Pro', color: '#112233', isActive: true }))._id as Oid;
        authState.userId = USER_A;
    });

    it('caso del reporte: visitas 2/10 y 15/10 con retoques 15/10, 16/10, 27/10 quedan completed al registrar una visita nueva', async () => {
        const v1 = await mkVisit(tenantA, clientA, serviceA, '2026-10-02', { nextTouchupDate: d('2026-10-15') });
        const v1b = await mkVisit(tenantA, clientA, serviceA, '2026-10-02', { nextTouchupDate: d('2026-10-16') });
        const v2 = await mkVisit(tenantA, clientA, serviceA, '2026-10-15', { nextTouchupDate: d('2026-10-27') });

        const res = await postBackfill('2026-11-20', { nextTouchupDate: future(10).toISOString() });
        expect(res.status).toBe(201);

        expect(await statusOf(v1._id)).toBe('completed');
        expect(await statusOf(v1b._id)).toBe('completed');
        expect(await statusOf(v2._id)).toBe('completed');
        // la visita nueva conserva su propio retoque futuro
        expect(res.body.touchupStatus).toBe('pending');
    });

    it('no toca otro servicio, otra clienta ni otro tenant', async () => {
        const otherService = await mkVisit(tenantA, clientA, serviceB, '2026-10-02', { nextTouchupDate: d('2026-10-15') });
        const otherClient = await mkVisit(tenantA, clientOther, serviceA, '2026-10-02', { nextTouchupDate: d('2026-10-15') });
        const otherTenant = await mkVisit(tenantB, clientTenantB, serviceTenantB, '2026-10-02', { nextTouchupDate: d('2026-10-15') });

        const res = await postBackfill('2026-11-20', { nextTouchupDate: future(10).toISOString() });
        expect(res.status).toBe(201);

        expect(await statusOf(otherService._id)).toBe('pending');
        expect(await statusOf(otherClient._id)).toBe('pending');
        expect(await statusOf(otherTenant._id)).toBe('pending');
    });

    it('una visita del mismo dia no se cierra (serviceDate estrictamente anterior)', async () => {
        const sameDay = await mkVisit(tenantA, clientA, serviceA, '2026-11-20', { nextTouchupDate: future(5) });
        const res = await postBackfill('2026-11-20', { nextTouchupDate: future(10).toISOString() });
        expect(res.status).toBe(201);
        expect(await statusOf(sameDay._id)).toBe('pending');
    });

    it('visita backdated con una visita posterior existente nace completed y no toca la posterior', async () => {
        const later = await mkVisit(tenantA, clientA, serviceA, '2026-11-10', { nextTouchupDate: future(10) });
        const res = await postBackfill('2026-10-05', { nextTouchupDate: future(10).toISOString() });
        expect(res.status).toBe(201);
        expect(res.body.touchupStatus).toBe('completed');
        expect(await statusOf(later._id)).toBe('pending');
    });

    it('visita sin nextTouchupDate nace completed', async () => {
        const res = await postBackfill('2026-11-20');
        expect(res.status).toBe(201);
        expect(res.body.touchupStatus).toBe('completed');
    });

    it('completeAppointment cierra por visita de origen y la nueva nace pending con retoque', async () => {
        const prev = await mkVisit(tenantA, clientA, serviceA, '2026-10-02', { nextTouchupDate: d('2026-10-27') });
        const other = await mkVisit(tenantA, clientA, serviceB, '2026-10-02', { nextTouchupDate: d('2026-10-27') });
        const appt = await Appointment.create({
            tenantId: tenantA, client: clientA, service: serviceA, professional: pro,
            startTime: new Date('2026-11-20T13:00:00.000Z'), endTime: new Date('2026-11-20T14:00:00.000Z'),
            createdBy: adminA, isActive: true, status: 'pending'
        });
        const res = await request(app).post(`/api/turnos/${appt._id}/complete`).send({ nextTouchupDate: future(10).toISOString() });
        expect(res.status).toBe(201);
        expect(await statusOf(prev._id)).toBe('completed');
        expect(await statusOf(other._id)).toBe('pending');
        const created = await ServiceRecord.findOne({ appointment: appt._id });
        expect(created!.touchupStatus).toBe('pending');
    });
});
