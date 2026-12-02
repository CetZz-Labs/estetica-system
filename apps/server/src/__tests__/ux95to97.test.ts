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
import { Tenant } from '../models/Tenant';
import { Admin } from '../models/Admin';
import { Client } from '../models/Client';
import { Product } from '../models/Product';
import { buildPushPayload } from '../services/pushReminderScheduler';

const USER_ID = 'user_ux95_test';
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
    await Promise.all([Tenant.deleteMany({}), Admin.deleteMany({}), Client.deleteMany({}), Product.deleteMany({})]);
    const tenant = await Tenant.create({ name: 'Test' });
    tenantId = tenant._id as mongoose.Types.ObjectId;
    await Admin.create({ externalId: USER_ID, tenantId, email: 'a@test.com', role: 'ADMIN' });
    authState.userId = USER_ID;
});

describe('UX-95 — birthDate del cliente', () => {
    it('POST con fecha la persiste como medianoche UTC', async () => {
        const res = await request(app).post('/api/clientes').send({ firstName: 'Ana', lastName: 'Paz', birthDate: '1990-05-17' });
        expect(res.status).toBe(201);
        expect(res.body.birthDate).toBe('1990-05-17T00:00:00.000Z');
    });

    it('POST con birthDate vacío crea sin fecha', async () => {
        const res = await request(app).post('/api/clientes').send({ firstName: 'Ana', lastName: 'Paz', birthDate: '' });
        expect(res.status).toBe(201);
        expect(res.body.birthDate).toBeUndefined();
    });

    it('PUT setea y luego borra con ""', async () => {
        const created = await Client.create({ tenantId, firstName: 'Ana', lastName: 'Paz' });
        const set = await request(app).put(`/api/clientes/${created._id}`).send({ birthDate: '1985-01-02' });
        expect(set.status).toBe(200);
        expect(set.body.birthDate).toBe('1985-01-02T00:00:00.000Z');

        const cleared = await request(app).put(`/api/clientes/${created._id}`).send({ birthDate: '' });
        expect(cleared.status).toBe(200);
        expect(cleared.body.birthDate).toBeUndefined();
        const inDb = await Client.findById(created._id).lean();
        expect(inDb?.birthDate).toBeUndefined();
    });

    it('PUT sin birthDate no la toca', async () => {
        const created = await Client.create({ tenantId, firstName: 'Ana', lastName: 'Paz', birthDate: new Date('1985-01-02') });
        const res = await request(app).put(`/api/clientes/${created._id}`).send({ phone: '1155551234' });
        expect(res.status).toBe(200);
        expect(res.body.birthDate).toBe('1985-01-02T00:00:00.000Z');
    });

    it('fecha inválida -> 400', async () => {
        const post = await request(app).post('/api/clientes').send({ firstName: 'Ana', lastName: 'Paz', birthDate: 'no-es-fecha' });
        expect(post.status).toBe(400);
        const created = await Client.create({ tenantId, firstName: 'Ana', lastName: 'Paz' });
        const put = await request(app).put(`/api/clientes/${created._id}`).send({ birthDate: 'xx' });
        expect(put.status).toBe(400);
    });
});

describe('UX-96 — GET /api/productos/opciones', () => {
    it('devuelve hasta 50 ítems y el total en X-Total-Count', async () => {
        await Product.insertMany(
            Array.from({ length: 60 }, (_, i) => ({ tenantId, name: `P${String(i).padStart(2, '0')}`, brand: 'B', stock: 1, isActive: true }))
        );
        const res = await request(app).get('/api/productos/opciones');
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(res.body).toHaveLength(50);
        expect(res.headers['x-total-count']).toBe('60');
    });

    it('total respeta la búsqueda y rechaza limit > 50', async () => {
        await Product.insertMany([
            { tenantId, name: 'Serum', brand: 'X', stock: 1, isActive: true },
            { tenantId, name: 'Crema', brand: 'X', stock: 1, isActive: true }
        ]);
        const res = await request(app).get('/api/productos/opciones?search=serum');
        expect(res.body).toHaveLength(1);
        expect(res.headers['x-total-count']).toBe('1');
        const bad = await request(app).get('/api/productos/opciones?limit=51');
        expect(bad.status).toBe(400);
    });
});

describe('UX-97 — payload de push', () => {
    it('incluye title, body y data.url=/recordatorios', () => {
        expect(JSON.parse(buildPushPayload('Mi Negocio', 'Turnos hoy:\nAna'))).toEqual({
            title: 'Mi Negocio',
            body: 'Turnos hoy:\nAna',
            data: { url: '/recordatorios' }
        });
    });
});
