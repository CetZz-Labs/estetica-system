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
import { Professional } from '../models/Professional';
import { Appointment } from '../models/Appointment';

const USER = 'user_ux104';
type Oid = mongoose.Types.ObjectId;

let mongod: MongoMemoryServer;
let tenantId: Oid;
let adminId: Oid;
let clientId: Oid;
let proId: Oid;
let otherProId: Oid;

// Martes 2026-12-01, 12:00 ART. Horario por defecto: lun-vie 09-18, sáb 09-14, dom cerrado.
const NOW = '2026-12-01T15:00:00Z';

// Los horarios se dan en hora ART (UTC-3).
const mkAppt = (date: string, from: string, to: string, extra: Record<string, unknown> = {}) =>
    Appointment.create({
        tenantId, client: clientId, professional: proId,
        startTime: new Date(`${date}T${from}:00-03:00`), endTime: new Date(`${date}T${to}:00-03:00`),
        status: 'pending', createdBy: adminId, isActive: true, ...extra
    });

const slot = (query: Record<string, string>) => request(app).get('/api/turnos/primer-hueco').query(query);

describe('UX-104 — GET /api/turnos/primer-hueco', () => {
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
        await Promise.all([Tenant.deleteMany({}), Admin.deleteMany({}), Client.deleteMany({}), Professional.deleteMany({}), Appointment.deleteMany({})]);
        tenantId = (await Tenant.create({ name: 'A' }))._id as Oid;
        adminId = (await Admin.create({ externalId: USER, email: 'a@test.com', tenantId, role: 'ADMIN' }))._id as Oid;
        clientId = (await Client.create({ tenantId, firstName: 'Ana', lastName: 'T' }))._id as Oid;
        proId = (await Professional.create({ tenantId, name: 'Pro', color: '#112233', isActive: true }))._id as Oid;
        otherProId = (await Professional.create({ tenantId, name: 'Otra', color: '#332211', isActive: true }))._id as Oid;
        authState.userId = USER;
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('día libre futuro -> apertura del día', async () => {
        const res = await slot({ date: '2026-12-02' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ date: '2026-12-02', time: '09:00' });
    });

    it('salta turnos existentes (primer hueco tras la ocupación)', async () => {
        await mkAppt('2026-12-02', '09:00', '10:00');
        await mkAppt('2026-12-02', '10:00', '11:30');
        const res = await slot({ date: '2026-12-02' });
        expect(res.body.time).toBe('11:30');
    });

    it('ignora turnos cancelados y de clientas dadas de baja', async () => {
        await mkAppt('2026-12-02', '09:00', '10:00', { status: 'cancelled' });
        const baja = await Client.create({ tenantId, firstName: 'Baja', lastName: 'X', isActive: false });
        await mkAppt('2026-12-02', '10:00', '11:00', { client: baja._id });
        const res = await slot({ date: '2026-12-02' });
        expect(res.body.time).toBe('09:00');
    });

    it('con professional solo choca con esa profesional; sin él, con cualquiera', async () => {
        await mkAppt('2026-12-02', '09:00', '10:00', { professional: otherProId });
        expect((await slot({ date: '2026-12-02', professional: String(proId) })).body.time).toBe('09:00');
        expect((await slot({ date: '2026-12-02', professional: String(otherProId) })).body.time).toBe('10:00');
        expect((await slot({ date: '2026-12-02' })).body.time).toBe('10:00');
    });

    it('respeta duration: debe entrar antes del cierre', async () => {
        await mkAppt('2026-12-05', '09:00', '13:00'); // sábado 09-14
        expect((await slot({ date: '2026-12-05', duration: '60' })).body.time).toBe('13:00');
        expect((await slot({ date: '2026-12-05', duration: '90' })).body.time).toBeNull();
    });

    it('día cerrado (domingo), fecha bloqueada o agenda llena -> null', async () => {
        expect((await slot({ date: '2026-12-06' })).body).toEqual({ date: '2026-12-06', time: null });

        await Tenant.updateOne({ _id: tenantId }, { $set: { 'businessHours.blockedDates': [{ date: '2026-12-03' }] } });
        // con schedule incompleto se usa el horario por defecto, pero la fecha bloqueada igual aplica
        expect((await slot({ date: '2026-12-03' })).body.time).toBeNull();

        await mkAppt('2026-12-04', '09:00', '18:00');
        expect((await slot({ date: '2026-12-04' })).body.time).toBeNull();
    });

    it('hoy no sugiere horas pasadas (ahora = 12:00 ART -> 12:30)', async () => {
        const res = await slot({ date: '2026-12-01' });
        expect(res.body.time).toBe('12:30');
    });

    it('borde de tz: a las 22:00 ART del 1/12 (01:00Z del 2/12) hoy ya no tiene hueco y el 2/12 es futuro', async () => {
        vi.setSystemTime(new Date('2026-12-02T01:00:00Z'));
        expect((await slot({ date: '2026-12-01' })).body.time).toBeNull();
        expect((await slot({ date: '2026-12-02' })).body.time).toBe('09:00');
    });

    it('valida la query (400)', async () => {
        expect((await slot({})).status).toBe(400);
        expect((await slot({ date: '02/12/2026' })).status).toBe(400);
        expect((await slot({ date: '2026-13-45' })).status).toBe(400);
        expect((await slot({ date: '2026-12-02', duration: '1' })).status).toBe(400);
        expect((await slot({ date: '2026-12-02', professional: 'nope' })).status).toBe(400);
    });

    it('es tenant-scoped: los turnos de otro tenant no ocupan', async () => {
        const other = await Tenant.create({ name: 'B' });
        const otherClient = await Client.create({ tenantId: other._id, firstName: 'Z', lastName: 'Z' });
        await Appointment.create({
            tenantId: other._id, client: otherClient._id,
            startTime: new Date('2026-12-02T09:00:00-03:00'), endTime: new Date('2026-12-02T10:00:00-03:00'),
            status: 'pending', createdBy: adminId, isActive: true
        });
        expect((await slot({ date: '2026-12-02' })).body.time).toBe('09:00');
    });
});
