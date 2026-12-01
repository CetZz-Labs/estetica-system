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
import { normalizeArPhone, isBlankPhone } from '../utils/phone';

const USER = 'user_ux103';
const PHONE_ERROR = 'Teléfono inválido. Ingresá código de área y número (ej. 11 5555-1234)';

describe('UX-103 — normalizeArPhone (unit)', () => {
    const valid: [string, string][] = [
        ['11 5555-1234', '+5491155551234'],
        ['1155551234', '+5491155551234'],
        ['(11) 5555.1234', '+5491155551234'],
        ['011 5555-1234', '+5491155551234'],
        ['+54 9 11 5555-1234', '+5491155551234'],
        ['+5491155551234', '+5491155551234'],
        ['54 11 5555 1234', '+5491155551234'],
        ['011 15 5555-1234', '+5491155551234'],
        ['0351 15 555-1234', '+5493515551234'],
        ['351 555-1234', '+5493515551234'],
        ['+54 351 555-1234', '+5493515551234'],
        ['+598 99 123 456', '+59899123456'],
        ['+34 612 345 678', '+34612345678']
    ];
    it.each(valid)('acepta %s -> %s', (input, expected) => {
        expect(normalizeArPhone(input)).toBe(expected);
    });

    it('es idempotente sobre su propia salida', () => {
        for (const [, out] of valid) expect(normalizeArPhone(out)).toBe(out);
    });

    const invalid: string[] = [
        'abc123', '11 5555-12ab', '5555-1234', '15 5555-1234', '555-1234', '123',
        '11 5555-123', '11 5555-12345', '+54 9 11 5555-123', '1155551234 ext 5',
        '+1', '+123456', '++5491155551234', '5491+155551234', '411555512345', '', '   '
    ];
    it.each(invalid)('rechaza "%s"', (input) => {
        expect(normalizeArPhone(input)).toBeNull();
    });

    it('rechaza ambiguos (varias posiciones posibles de 15 infijo)', () => {
        // 3 dígitos de área (2xx/3xx) con "15" también en la posición 4: 341 15 15 1234 -> ambiguo
        expect(normalizeArPhone('34115151234')).toBeNull();
    });

    it('no-strings -> null; isBlankPhone detecta vacío', () => {
        expect(normalizeArPhone(null)).toBeNull();
        expect(normalizeArPhone(1155551234)).toBeNull();
        expect(isBlankPhone('  ')).toBe(true);
        expect(isBlankPhone(undefined)).toBe(true);
        expect(isBlankPhone(null)).toBe(true);
        expect(isBlankPhone('11')).toBe(false);
    });
});

describe('UX-103 — endpoints de clientes', () => {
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
        tenantId = (await Tenant.create({ name: 'A' }))._id as mongoose.Types.ObjectId;
        await Admin.create({ externalId: USER, email: 'a@test.com', tenantId, role: 'ADMIN' });
        authState.userId = USER;
    });

    it('POST normaliza el teléfono antes de guardar', async () => {
        const res = await request(app).post('/api/clientes').send({ firstName: 'Ana', lastName: 'P', phone: '011 15 5555-1234' });
        expect(res.status).toBe(201);
        expect(res.body.phone).toBe('+5491155551234');
    });

    it('POST acepta E.164 extranjero tal cual y vacío / ausente = sin teléfono', async () => {
        const foreign = await request(app).post('/api/clientes').send({ firstName: 'Ana', lastName: 'P', phone: '+598 99 123 456' });
        expect(foreign.status).toBe(201);
        expect(foreign.body.phone).toBe('+59899123456');
        const blank = await request(app).post('/api/clientes').send({ firstName: 'Bea', lastName: 'P', phone: '  ' });
        expect(blank.status).toBe(201);
        expect(blank.body.phone).toBeUndefined();
        const absent = await request(app).post('/api/clientes').send({ firstName: 'Cora', lastName: 'P' });
        expect(absent.status).toBe(201);
        expect(absent.body.phone).toBeUndefined();
    });

    it('POST con teléfono inválido -> 400 con mensaje claro y no crea', async () => {
        const res = await request(app).post('/api/clientes').send({ firstName: 'Ana', lastName: 'P', phone: 'abc123' });
        expect(res.status).toBe(400);
        expect(JSON.stringify(res.body)).toContain(PHONE_ERROR);
        expect(await Client.countDocuments({})).toBe(0);
    });

    it('PUT normaliza, rechaza inválidos (400) y borra con "" ($unset)', async () => {
        const c = await Client.create({ tenantId, firstName: 'Ana', lastName: 'P', phone: '+5491155551234' });

        const set = await request(app).put(`/api/clientes/${c._id}`).send({ phone: '0351 15 555-1234' });
        expect(set.status).toBe(200);
        expect(set.body.phone).toBe('+5493515551234');

        const bad = await request(app).put(`/api/clientes/${c._id}`).send({ phone: '123' });
        expect(bad.status).toBe(400);
        expect(JSON.stringify(bad.body)).toContain(PHONE_ERROR);
        expect((await Client.findById(c._id))!.phone).toBe('+5493515551234');

        const cleared = await request(app).put(`/api/clientes/${c._id}`).send({ phone: '' });
        expect(cleared.status).toBe(200);
        expect(cleared.body.phone).toBeUndefined();
        expect((await Client.findById(c._id).lean())!.phone).toBeUndefined();
    });

    it('PUT con phone null también borra, y sin phone no lo toca', async () => {
        const c = await Client.create({ tenantId, firstName: 'Ana', lastName: 'P', phone: '+5491155551234' });
        const untouched = await request(app).put(`/api/clientes/${c._id}`).send({ firstName: 'Anita' });
        expect(untouched.body.phone).toBe('+5491155551234');
        const nulled = await request(app).put(`/api/clientes/${c._id}`).send({ phone: null });
        expect(nulled.status).toBe(200);
        expect((await Client.findById(c._id).lean())!.phone).toBeUndefined();
    });

    it('carga masiva: normaliza, crea sin teléfono la fila inválida (no 400) e informa cuántas', async () => {
        const res = await request(app).post('/api/clientes/carga-masiva').send([
            { firstName: 'Ok', lastName: 'Uno', phone: '11 5555-1234' },
            { firstName: 'Mal', lastName: 'Dos', phone: 'abc123' },
            { firstName: 'Sin', lastName: 'Tres' }
        ]);
        expect(res.status).toBe(200);
        expect(res.body.invalidPhones).toBe(1);
        expect(res.body.message).toMatch(/3 clientes creados/);
        expect(res.body.message).toMatch(/1 cliente quedó sin teléfono/);
        expect((await Client.findOne({ firstName: 'Ok' }))!.phone).toBe('+5491155551234');
        const mal = await Client.findOne({ firstName: 'Mal' }).lean();
        expect(mal).not.toBeNull();
        expect(mal!.phone).toBeUndefined();
    });

    it('la búsqueda por teléfono con formato humano encuentra el teléfono normalizado', async () => {
        await Client.create({ tenantId, firstName: 'Ana', lastName: 'P', phone: '+5491155551234' });
        await Client.create({ tenantId, firstName: 'Bea', lastName: 'P', phone: '+5493515551234' });
        const byHuman = await request(app).get('/api/clientes').query({ search: '11 5555' });
        expect(byHuman.body.data.map((c: { firstName: string }) => c.firstName)).toEqual(['Ana']);
        const byDigits = await request(app).get('/api/clientes').query({ search: '5551234' });
        expect(byDigits.body.meta.total).toBe(2);
        const opts = await request(app).get('/api/clientes/opciones').query({ search: '011 5555' });
        expect(opts.body.map((c: { firstName: string }) => c.firstName)).toEqual(['Ana']);
    });
});
