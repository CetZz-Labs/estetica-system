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

import app from '../server';
import { Tenant } from '../models/Tenant';
import { Admin } from '../models/Admin';
import { Client } from '../models/Client';
import { getBirthdayMonthDays, findBirthdayClients, isLeapYear } from '../services/birthdayService';

const USER_ID = 'user_ux98_test';
const TZ = 'America/Argentina/Buenos_Aires';
let mongod: MongoMemoryServer;
let tenantId: mongoose.Types.ObjectId;

beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
});

beforeEach(async () => {
    await Promise.all([Tenant.deleteMany({}), Admin.deleteMany({}), Client.deleteMany({})]);
    const tenant = await Tenant.create({ name: 'Test' });
    tenantId = tenant._id as mongoose.Types.ObjectId;
    await Admin.create({ externalId: USER_ID, tenantId, email: 'a@test.com', role: 'ADMIN' });
    authState.userId = USER_ID;
});

afterEach(() => {
    vi.useRealTimers();
});

const mk = (firstName: string, birthDate?: string, extra: Record<string, unknown> = {}) =>
    Client.create({ tenantId, firstName, lastName: 'X', ...(birthDate ? { birthDate: new Date(birthDate) } : {}), ...extra });

describe('UX-98 — getBirthdayMonthDays (pura)', () => {
    it('detecta años bisiestos', () => {
        expect(isLeapYear(2024)).toBe(true);
        expect(isLeapYear(2026)).toBe(false);
        expect(isLeapYear(1900)).toBe(false);
        expect(isLeapYear(2000)).toBe(true);
    });

    it('día normal devuelve solo ese mes/día', () => {
        expect(getBirthdayMonthDays('2026-11-03')).toEqual([{ month: 11, day: 3 }]);
    });

    it('28-feb en año no bisiesto incluye 29-feb', () => {
        expect(getBirthdayMonthDays('2026-02-28')).toEqual([{ month: 2, day: 28 }, { month: 2, day: 29 }]);
    });

    it('28-feb en año bisiesto NO incluye 29-feb', () => {
        expect(getBirthdayMonthDays('2028-02-28')).toEqual([{ month: 2, day: 28 }]);
    });

    it('29-feb en año bisiesto devuelve 29-feb', () => {
        expect(getBirthdayMonthDays('2028-02-29')).toEqual([{ month: 2, day: 29 }]);
    });
});

describe('UX-98 — findBirthdayClients', () => {
    it('29-feb se saluda el 28-feb en año no bisiesto, y el 29 en bisiesto', async () => {
        await mk('Leap', '2000-02-29');
        await mk('Feb28', '1990-02-28');
        const nonLeap = await findBirthdayClients(tenantId, new Date('2026-02-28T15:00:00Z'), TZ);
        expect(nonLeap.map((c) => c.firstName).sort()).toEqual(['Feb28', 'Leap']);

        const leap28 = await findBirthdayClients(tenantId, new Date('2028-02-28T15:00:00Z'), TZ);
        expect(leap28.map((c) => c.firstName)).toEqual(['Feb28']);

        const leap29 = await findBirthdayClients(tenantId, new Date('2028-02-29T15:00:00Z'), TZ);
        expect(leap29.map((c) => c.firstName)).toEqual(['Leap']);
    });

    it('usa el día calendario de la timezone del tenant, no UTC', async () => {
        await mk('Nov3', '1990-11-03');
        // 02:00Z del 4-nov es todavía 3-nov en Buenos Aires (UTC-3)
        const res = await findBirthdayClients(tenantId, new Date('2026-11-04T02:00:00Z'), TZ);
        expect(res.map((c) => c.firstName)).toEqual(['Nov3']);
    });

    it('excluye inactivos y clientes sin birthDate', async () => {
        await mk('Activo', '1990-11-03');
        await mk('Inactivo', '1990-11-03', { isActive: false });
        await mk('SinFecha');
        const res = await findBirthdayClients(tenantId, new Date('2026-11-03T15:00:00Z'), TZ);
        expect(res.map((c) => c.firstName)).toEqual(['Activo']);
    });

    it('aísla por tenant', async () => {
        const other = await Tenant.create({ name: 'Otro' });
        await Client.create({ tenantId: other._id, firstName: 'Ajeno', lastName: 'Y', birthDate: new Date('1990-11-03') });
        await mk('Propio', '1990-11-03');
        const res = await findBirthdayClients(tenantId, new Date('2026-11-03T15:00:00Z'), TZ);
        expect(res.map((c) => c.firstName)).toEqual(['Propio']);
    });
});

describe('UX-98 — GET /api/clientes/cumpleanos-hoy', () => {
    it('devuelve solo cumpleañeros del tenant, con campos slim y orden por nombre', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-03T15:00:00Z'));
        const other = await Tenant.create({ name: 'Otro' });
        await Client.create({ tenantId: other._id, firstName: 'Ajeno', lastName: 'Y', birthDate: new Date('1990-11-03') });
        await mk('Zoe', '1991-11-03', { phone: '123', medicalNotes: 'secreto' });
        await mk('Ana', '1985-11-03');
        await mk('Otro', '1985-11-04');

        const res = await request(app).get('/api/clientes/cumpleanos-hoy');
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(res.body.map((c: { firstName: string }) => c.firstName)).toEqual(['Ana', 'Zoe']);
        expect(res.body[1].phone).toBe('123');
        expect(res.body[1].medicalNotes).toBeUndefined();
        expect(res.body[1].tenantId).toBeUndefined();
    });

    it('devuelve [] si nadie cumple años', async () => {
        const res = await request(app).get('/api/clientes/cumpleanos-hoy');
        expect(res.status).toBe(200);
        expect(res.body).toEqual([]);
    });
});
