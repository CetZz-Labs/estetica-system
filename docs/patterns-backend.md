# Catálogo de Patrones de Implementación — Backend (Maison CRM API)

> **Qué es esto:** templates copy-paste extraídos de código ya auditado y de las reglas canónicas de gobernanza. Antes de implementar un listado paginado, un lookup multi-tenant, una ruta validada, un control de stock o una carga masiva, **copiá el patrón de aquí** en vez de reinventarlo o copy-pastear de un controlador cerrado.
>
> **Stack:** Node.js + Express 4.21 + TypeScript + Mongoose 9.6 + Clerk Express. Sandbox: `apps/server/`.
>
> **Fuente canónica de las reglas:** los *porqués* y mandatos de seguridad viven en [`governance-rules.md`](governance-rules.md). Este archivo solo da el **cómo** (código de referencia). Ante contradicción, manda `governance-rules.md` + `CHECKPOINTS.md`.

**Índice:**
- [P1 — Listado paginado con multi-tenancy](#p1--listado-paginado-con-multi-tenancy)
- [P2 — Lookup tenant-scoped (anti-IDOR)](#p2--lookup-tenant-scoped-anti-idor)
- [P3 — Ruta validada con express-validator](#p3--ruta-validada-con-express-validator)
- [P4 — Control de stock seguro](#p4--control-de-stock-seguro)
- [P5 — Carga masiva con upsert](#p5--carga-masiva-con-upsert)
- [P6 — Registro de visita con auto-retoque](#p6--registro-de-visita-con-auto-retoque)
- [P7 — Controller con manejo de errores](#p7--controller-con-manejo-de-errores)
- [P10 — Validación de fecha no pasada, día calendario del tenant](#p10--validación-de-fecha-no-pasada-día-calendario-del-tenant)
- [P17 — Reconciliación de stock por delta (edición con side-effects)](#p17--reconciliación-de-stock-por-delta-edición-con-side-effects)

---

## P1 — Listado paginado con multi-tenancy

> **Gate de rechazo:** el `reviewer` rechaza cualquier endpoint que devuelva una colección de filas de negocio **potencialmente ilimitada** (clientes, visitas, productos, turnos) como array plano sin `skip`/`limit`. Ver `CHECKPOINTS.md` C3 → "Paginación Obligatoria".

**Mandato:** todo listado de negocio pagina a **7 ítems/página** (page-size estándar). El filtrado y la búsqueda se resuelven **en el servidor** (Mongo query), nunca delegados al cliente. El `total` se calcula sobre el dataset filtrado **y por tenant**.

**Contrato de salida:** `{ data: T[], meta: { total, page, limit, totalPages } }`.

```typescript
// controllers/productController.ts — implementación real (UX-91)
import { parsePagination, buildPaginationMeta } from '../utils/pagination';

export const getProducts = async (req: Request, res: Response) => {
    try {
        // parsePagination: page >= 1, limit 1..100 (default 7). NUNCA parsear a mano.
        const { page, limit, skip } = parsePagination(req.query);
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

        // Filtro SIEMPRE scopeado por tenant + soft-delete. Búsqueda server-side con regex ESCAPADO.
        const filter: Record<string, unknown> = { tenantId: req.tenantId, isActive: true };
        if (search) {
            const regex = new RegExp(escapeRegex(search), 'i');
            filter.$or = [{ name: regex }, { brand: regex }];
        }

        const [data, total] = await Promise.all([
            Product.find(filter).sort({ brand: 1, name: 1 }).skip(skip).limit(limit),
            Product.countDocuments(filter),
        ]);

        return res.status(200).json({ data, meta: buildPaginationMeta(total, page, limit) });
    } catch (error) {
        console.error('Error al obtener productos:', error);
        return res.status(500).json({ error: 'Error al obtener productos' });
    }
};
```

En la ruta, validar `page`/`limit`/`search` con `express-validator` (`limit` entero 1..100). **Todo GET de colección tiene tope**: o paginación como arriba, o `.limit(N)` fijo documentado como exención (CHECKPOINTS C3 "Tope en Todo GET de Colección").

**Endpoints auxiliares que acompañan a un listado paginado (UX-91):** el cliente ya no tiene la lista completa, así que los KPIs y los selects salen de endpoints propios, declarados ANTES de `/:id`:
- `GET /recurso/stats` → agregaciones con `countDocuments` tenant-scoped (ej. `{ total, lowStock, outOfStock }`).
- `GET /recurso/opciones?search=&limit=` → proyección slim para pickers, `limit` ≤ 20, búsqueda server-side. Con `?ids=a,b,c` (≤ 50, ObjectId de 24 hex) resuelve los items ya guardados en un registro sin depender de la lista.

**Exenciones explícitas (NO paginar):**
- **Widgets de dashboard** con `limit` fijo de diseño (`getRecentRecords` → 10, próximos retoques → N fijo).
- **Catálogos acotados** (≤ 50 filas esperadas: servicios, profesionales) — aun así llevan `.limit(100)` defensivo.
- **Rankings / top-N** que no son tablas navegables: array plano ordenado con `.limit(N)` fijo, renderizado sin controles de paginación.
- **Agregaciones / KPIs** que no devuelven filas (`dashboard/stats`).
- **Vistas acotadas a un día calendario** (ej. `/recordatorios` de UX-79, agenda diaria): el filtro de fecha (`startDate`/`endDate` = hoy) ya acota el dataset a un tamaño naturalmente pequeño, mismo criterio que los widgets de dashboard — no aplica P1 aunque la UI sea una tabla/lista navegable.

---

## P2 — Lookup tenant-scoped (anti-IDOR)

> **Regla canónica:** [`governance-rules.md#gov-tenant`](governance-rules.md#gov-tenant--aislamiento-multi-tenant) mandato 3. **Gate SEC-B** en `CHECKPOINTS.md` C7.

**Mandato:** ningún endpoint busca un recurso por `_id` sin filtrar también por `tenantId`. Un `_id` de otro tenant retorna **404 Not Found** (nunca 403 — no revelar existencia). Prohibido `findById` / `findByIdAndUpdate` / `findByIdAndDelete` directos en modelos de negocio.

```typescript
// ❌ Prohibido — fuga cross-tenant (IDOR)
const client = await Client.findById(req.params.id);

// ✅ Correcto — scopeado por tenant
export const getClientById = async (req: Request, res: Response) => {
    try {
        const client = await Client.findOne({ _id: req.params.id, tenantId: req.tenantId });
        if (!client) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }
        return res.status(200).json(client);
    } catch (error) {
        console.error('Error al obtener cliente:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};

// ✅ Update — whitelist explícita de campos editables (anti mass-assignment de tenantId)
export const updateClient = async (req: Request, res: Response) => {
    try {
        const { firstName, lastName, phone, medicalNotes } = req.body;
        const client = await Client.findOneAndUpdate(
            { _id: req.params.id, tenantId: req.tenantId },
            { $set: { firstName, lastName, phone, medicalNotes } },
            { new: true, runValidators: true },
        );
        if (!client) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }
        return res.status(200).json(client);
    } catch (error) {
        console.error('Error al actualizar cliente:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};
```

**Referencias del body** (ej. `client`, `service`, `product` al crear un servicerecord) DEBEN validarse contra el tenant del request antes de usarse — ver P6.

---

## P3 — Ruta validada con express-validator

> **Regla canónica:** [`governance-rules.md#gov-auth`](governance-rules.md#gov-auth--autenticación-y-control-de-acceso) + validación de DTOs. **Gate SEC-A / SEC-D** en `CHECKPOINTS.md` C7.

**Mandato:** todo router protegido aplica `checkAdminAccess` y `checkTenantAccess` (Fase 2+) a nivel de router. Todo POST/PUT valida el body con `express-validator` en array inline, con `validateRequest` como **último** elemento. Los query params numéricos se validan también (no confiar en coerción implícita).

```typescript
// routes/clientRoutes.ts
import { Router } from 'express';
import { body, param, query } from 'express-validator';
import { checkAdminAccess } from '../middlewares/authMiddleware';
import { checkTenantAccess } from '../middlewares/tenantMiddleware';
import { validateRequest } from '../middlewares/validateRequest';
import { getClients, getClientById, createClient, updateClient, deleteClient } from '../controllers/clientController';

const router: Router = Router();

// Toda la superficie protegida: auth + tenant resolver
router.use(checkAdminAccess);
router.use(checkTenantAccess);

router.get(
    '/',
    [
        query('page').optional().isInt({ min: 1 }),
        query('limit').optional().isInt({ min: 1, max: 100 }),
        validateRequest,
    ],
    getClients,
);

router.get('/:id', [param('id').isMongoId(), validateRequest], getClientById);

router.post(
    '/',
    [
        body('firstName').trim().notEmpty().withMessage('El nombre es obligatorio'),
        body('lastName').trim().notEmpty().withMessage('El apellido es obligatorio'),
        body('phone').optional().trim(),
        body('medicalNotes').optional().trim(),
        validateRequest,
    ],
    createClient,
);

router.put('/:id', [param('id').isMongoId(), body('firstName').optional().trim().notEmpty(), validateRequest], updateClient);
router.delete('/:id', [param('id').isMongoId(), validateRequest], deleteClient);

export default router;
```

Montaje en `server.ts`: `app.use('/api/clientes', clientRoutes)`.

---

## P4 — Control de stock seguro

> **Regla canónica:** [`governance-rules.md#gov-stock`](governance-rules.md#gov-stock--control-de-inventario-y-stock). **Gate** en `CHECKPOINTS.md` C3 → "Control de Stock".

**Mandato:** validación Mongoose `min: [0, ...]` en el campo `stock`. Toda operación de egreso valida stock suficiente **antes** de descontar. El egreso usa `$inc` negativo dentro de un lookup tenant-scoped.

```typescript
// controllers/productController.ts
export const adjustStock = async (req: Request, res: Response) => {
    try {
        const { type, quantity } = req.body as { type: 'in' | 'out'; quantity: number };

        const product = await Product.findOne({ _id: req.params.id, tenantId: req.tenantId });
        if (!product) {
            return res.status(404).json({ error: 'Producto no encontrado' });
        }

        // Regla de negocio: el stock nunca queda negativo. Rechazar el egreso, no clampear.
        if (type === 'out' && product.stock - quantity < 0) {
            return res.status(400).json({
                error: `Stock insuficiente. Disponible: ${product.stock}, solicitado: ${quantity}`,
            });
        }

        const delta = type === 'in' ? quantity : -quantity;
        product.stock += delta;
        await product.save(); // dispara validación min: 0 como red de seguridad

        return res.status(200).json(product);
    } catch (error) {
        console.error('Error al ajustar stock:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};
```

> **Envase abierto (UX-94):** si el item trae `usedExistingUnit: true`, validar además `remainingLevel <= product.currentUnitLevel` (400 si no) antes de mutar nada, tanto en create como en la fase de validación pura del update.

---

## P5 — Carga masiva con upsert

> **Regla canónica:** [`governance-rules.md#gov-stock`](governance-rules.md#gov-stock--control-de-inventario-y-stock) mandato 4.

**Mandato:** identificar producto por `tenantId + name + brand` (case-insensitive) para upsert. En `bulkWrite`, `tenantId` va en el **`filter`** Y en **`$setOnInsert`**. Si el producto existe, se **suma** el stock con `$inc`; si no, se crea.

```typescript
// controllers/productController.ts
export const createBulkProducts = async (req: Request, res: Response) => {
    try {
        const rows = req.body.products as { name: string; brand: string; stock: number; description?: string }[];

        const operations = rows.map((row) => ({
            updateOne: {
                filter: {
                    tenantId: req.tenantId,
                    name: row.name.trim(),
                    brand: row.brand.trim(),
                },
                update: {
                    $inc: { stock: row.stock },
                    $setOnInsert: {
                        tenantId: req.tenantId,
                        name: row.name.trim(),
                        brand: row.brand.trim(),
                        description: row.description?.trim(),
                        isActive: true,
                    },
                },
                upsert: true,
            },
        }));

        const result = await Product.bulkWrite(operations);
        return res.status(200).json({
            created: result.upsertedCount,
            updated: result.modifiedCount,
        });
    } catch (error) {
        console.error('Error en carga masiva:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};
```

---

## P6 — Registro de visita con auto-retoque

> **Regla canónica:** [`governance-rules.md#gov-visit`](governance-rules.md#gov-visit--registro-de-visitas-y-retoques) + [`#gov-stock`](governance-rules.md#gov-stock--control-de-inventario-y-stock).

**Mandato (orden estricto):**
1. Validar que `client`, `service` y cada `product` del body pertenecen al tenant del request (anti-IDOR cruzado).
2. Calcular `nextTouchupDate = serviceDate + service.defaultTouchupDays` (si `> 0` y no se provee manualmente).
3. Descontar stock de cada insumo (validando suficiente — ver P4).
4. Cerrar por visita de origen (UX-101) con `closeSupersededTouchups` de `utils/touchups.ts`: pending del mismo `tenantId + client + service` con `serviceDate` anterior a la nueva → `completed` (sin mirar `nextTouchupDate`).
5. Crear el servicerecord nuevo con `resolveInitialTouchupStatus`: `pending` solo si tiene `nextTouchupDate` y no hay visita posterior del mismo par; si no, `completed`.

```typescript
// controllers/serviceRecordController.ts
export const createServiceRecord = async (req: Request, res: Response) => {
    try {
        const { client, service, serviceDate, notes, productsUsed = [], nextTouchupDate } = req.body;

        // 1. Validar referencias contra el tenant (anti-IDOR cruzado)
        const [clientDoc, serviceDoc] = await Promise.all([
            Client.findOne({ _id: client, tenantId: req.tenantId }),
            Service.findOne({ _id: service, tenantId: req.tenantId }),
        ]);
        if (!clientDoc || !serviceDoc) {
            return res.status(400).json({ error: 'Cliente o servicio inválido para este negocio' });
        }

        // 2. Cálculo de próximo retoque (manual prevalece sobre automático)
        let touchupDate: Date | undefined = nextTouchupDate ? new Date(nextTouchupDate) : undefined;
        if (!touchupDate && serviceDoc.defaultTouchupDays > 0) {
            touchupDate = new Date(serviceDate);
            touchupDate.setDate(touchupDate.getDate() + serviceDoc.defaultTouchupDays);
        }

        // 3. Descontar stock (validar suficiencia antes)
        for (const item of productsUsed) {
            const product = await Product.findOne({ _id: item.product, tenantId: req.tenantId });
            if (!product) {
                return res.status(400).json({ error: 'Insumo inválido para este negocio' });
            }
            if (product.stock - item.quantity < 0) {
                return res.status(400).json({ error: `Stock insuficiente de ${product.name}` });
            }
            product.stock -= item.quantity;
            await product.save();
        }

        // 4. Cerrar por visita de origen (helper compartido con completeAppointment)
        const scope = { tenantId: req.tenantId!, client, service, serviceDate };
        await closeSupersededTouchups(scope);
        const touchupStatus = await resolveInitialTouchupStatus(scope, touchupDate);

        // 5. Crear el nuevo registro
        const record = await ServiceRecord.create({
            tenantId: req.tenantId,
            client,
            service,
            serviceDate,
            notes,
            productsUsed,
            nextTouchupDate: touchupDate,
            touchupStatus,
        });

        return res.status(201).json(record);
    } catch (error) {
        console.error('Error al crear registro de servicio:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};
```

> **Nota de atomicidad:** MongoDB sin réplica no soporta transacciones multi-documento. El orden (validar → descontar → crear) minimiza el riesgo de estado inconsistente. Si en el futuro se habilita un replica set, envolver los pasos 3–5 en una sesión transaccional (`session.withTransaction`).

---

## P7 — Controller con manejo de errores

> **Regla canónica:** `docs/conventions.md` → "Patrones de Error (Backend)". No existe middleware global de errores: **cada controller maneja los suyos**.

**Mandato:** cada controller envuelve su lógica en `try/catch`. En el catch: `console.error('Contexto:', error)` + `res.status(500).json({ error: '...' })`. Los errores de negocio retornan 400 con mensaje descriptivo. Los stack traces de Mongoose **nunca** se propagan al cliente.

```typescript
export const someController = async (req: Request, res: Response) => {
    try {
        // Regla de negocio violada → 400 descriptivo
        if (/* condición inválida */ false) {
            return res.status(400).json({ error: 'Mensaje claro de la regla violada' });
        }
        const result = await SomeModel.find({ tenantId: req.tenantId });
        return res.status(200).json(result);
    } catch (error) {
        console.error('Contexto del error:', error);
        return res.status(500).json({ error: 'Error interno del servidor' });
    }
};
```

**Códigos HTTP canónicos:** 200 (GET/PUT/DELETE), 201 (POST), 400 (validación/negocio), 401 (no autenticado), 403 (no autorizado), 404 (no encontrado), 500 (interno). Formato de error siempre `{ error: 'mensaje descriptivo' }`.

---

## P8 — Middleware de autorización por rol (RBAC)

> **Regla canónica:** [`governance-rules.md#gov-auth`](governance-rules.md#gov-auth--autenticación-y-control-de-acceso). Implementado en EP-12.

**Mandato:** `requireRole` es un middleware factory que corre **siempre después de `checkAdminAccess`** (que inyecta `req.adminInfo`). Devuelve 403 si el rol no está en la lista permitida. Se aplica a handlers individuales dentro del route file (no al router completo) para permitir granularidad por verbo HTTP.

```typescript
// middlewares/authMiddleware.ts
export type AdminRole = 'ADMIN' | 'PROFESSIONAL' | 'RECEPTIONIST';

export const requireRole = (...roles: AdminRole[]) => {
    return (req: Request, res: Response, next: NextFunction) => {
        const role = req.adminInfo?.role as AdminRole | undefined;
        if (!role || !roles.includes(role)) {
            return res.status(403).json({ error: 'No tienes permisos para realizar esta acción.' });
        }
        next();
    };
};

// routes/clientRoutes.ts — ejemplo de uso por verbo
router.delete(
    '/:id',
    [
        requireRole('ADMIN'),          // ← primero, antes de validators
        param('id').isMongoId()...,
        validateRequest
    ],
    deleteClient
);

// server.ts — uso en mount global de ruta completa
app.use('/api/negocio', checkAdminAccess, checkTenantAccess, requireRole('ADMIN'), tenantRoutes);
```

**Gotcha — double middleware:** si una ruta aplica `checkAdminAccess + checkTenantAccess` en `server.ts` Y el route file también los aplica con `router.use(...)`, cada request corre dos queries Mongo. Patrón canónico: el middleware de auth va **solo en el route file** (`router.use(checkAdminAccess)`); `server.ts` monta la ruta sin middleware (`app.use('/api/ruta', routes)`). La excepción es cuando se necesita `requireRole` a nivel de ruta entera — ahí sí va en `server.ts` en la cadena de montaje.

---

## P9 — Flujo de invitación por token (incorporación a tenant existente)

> **Regla canónica:** [`governance-rules.md#gov-tenant`](governance-rules.md#gov-tenant--aislamiento-multi-tenant). Implementado en UX-05.

**Mandato:** cuando un usuario externo debe unirse a un tenant existente sin crear uno nuevo (a diferencia del onboarding), usar el patrón token + expiración en el documento destino. La ruta de aceptación es **semi-pública**: `clerkMiddleware()` global activo, pero sin `checkAdminAccess` (el invitado no tiene `Admin` en MongoDB todavía). Patrón de excepción idéntico al de `onboardingRoutes`.

**Modelo — campos del token (en el documento destino, no en una colección separada):**
```typescript
// models/Professional.ts — añadir a interfaz y schema
pendingInviteEmail?: string | null;
inviteToken?: string | null;       // { type: String, index: true, sparse: true, default: null }
inviteTokenExpiry?: Date | null;

// Razón del índice sparse: permite lookup eficiente por token sin indexar los null.
```

**Controller — generar e invalidar el token:**
```typescript
import { randomBytes } from 'crypto';
import { clerkClient } from '@clerk/express';

// Generar token criptográficamente seguro + expiración de 7 días
const token = randomBytes(32).toString('hex'); // 64 chars hex — NO usar Math.random
const expiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

// Guardar ANTES de llamar a Clerk (si Clerk falla, el doc existe para reintentar)
await Document.create({ ..., inviteToken: token, inviteTokenExpiry: expiry, pendingInviteEmail: emailLower });

// Llamada a Clerk con degradación graceful
try {
    await clerkClient.invitations.createInvitation({
        emailAddress: emailLower,
        redirectUrl: `${process.env.FRONTEND_URL}/unirse?token=${token}`,
    });
} catch (inviteError) {
    console.error('Error al enviar invitación Clerk:', inviteError);
    // No revertir la creación — el admin puede reintentar desde el panel
    return res.status(201).json({ ...saved, _inviteWarning: 'Profesional creada, pero no se pudo enviar el mail.' });
}
```

**Controller — aceptar invitación (semi-público):**
```typescript
import { getAuth, clerkClient } from '@clerk/express';

export const acceptInvitation = async (req: Request, res: Response) => {
    try {
        const { userId } = getAuth(req);
        if (!userId) return res.status(401).json({ error: 'Debés iniciar sesión.' });

        const { token } = req.body;
        const doc = await Document.findOne({ inviteToken: token, inviteTokenExpiry: { $gt: new Date() } });
        if (!doc) return res.status(404).json({ error: 'Invitación no válida o expirada.' });

        // Email desde Clerk (nunca del body) — previene suplantación
        const clerkUser = await clerkClient.users.getUser(userId);
        const primary = clerkUser.emailAddresses.find(a => a.id === clerkUser.primaryEmailAddressId);
        const email = primary!.emailAddress.toLowerCase().trim();

        if (email !== doc.pendingInviteEmail) {
            return res.status(403).json({ error: `Invitación enviada a ${doc.pendingInviteEmail}.` });
        }

        // Idempotencia: segunda llamada → 200
        const existing = await Admin.findOne({ externalId: userId });
        if (existing) return res.status(200).json({ message: 'Ya formas parte del equipo.', admin: existing });

        // Crear Admin en el tenant EXISTENTE (sin crear Tenant nuevo)
        const admin = await Admin.create({ externalId: userId, email, tenantId: doc.tenantId, role: 'PROFESSIONAL' });

        // Limpiar token — atomicidad: hacer en el mismo save que el vínculo
        doc.linkedAdmin = admin._id;
        doc.inviteToken = null;
        doc.inviteTokenExpiry = null;
        doc.pendingInviteEmail = null;
        await doc.save();

        return res.status(201).json({ message: 'Te uniste al equipo.', admin });
    } catch (error) {
        console.error('Error al aceptar invitación:', error);
        return res.status(500).json({ error: 'Error interno del servidor.' });
    }
};
```

**Route — excepción de auth documentada:**
```typescript
// routes/invitationRoutes.ts
// EXCEPCIÓN: sin checkAdminAccess — el invitado no tiene Admin en MongoDB todavía.
// clerkMiddleware() global sigue activo; la lógica del controller verifica userId.
const router: Router = Router();
router.get('/validate', [query('token').notEmpty(), validateRequest], validateInvitation);
router.post('/aceptar', [body('token').notEmpty(), validateRequest], acceptInvitation);
export default router;

// server.ts — montar sin checkAdminAccess en la cadena
app.use('/api/invitacion', invitationRoutes);
```

**Gotcha — email comparación:** almacenar `pendingInviteEmail` siempre en lowercase (`emailLower`). En `acceptInvitation`, normalizar el email de Clerk con `.toLowerCase().trim()` antes de comparar — Clerk puede devolver el email con capitalización original.

**Gotcha — proyección en listados:** el campo `inviteToken` queda en el documento MongoDB. En endpoints de listado (admin-accesibles), considerar `select('-inviteToken -inviteTokenExpiry')` para no exponer el token de invitación activo, aunque solo sea accesible a admins autenticados del mismo tenant.

---

## P10 — Validación de fecha no pasada, día calendario del tenant

> **Regla canónica:** [`governance-rules.md#gov-tenant`](governance-rules.md#gov-tenant--aislamiento-multi-tenant) (consistencia de reglas de negocio por tenant). Implementado en UX-27 (segunda ronda, tras `CHANGES_REQUESTED` por bug de timezone en la primera).

**Mandato:** cuando una validación de negocio compara una fecha contra "hoy" con tolerancia de **día calendario** (ej. "no puede ser anterior a hoy, pero si cae hoy es válido aunque la hora ya haya pasado"), el "hoy" **nunca** se calcula con `new Date(); setHours(0,0,0,0)`. Ese patrón ancla el día calendario a la **zona horaria del proceso Node** (típicamente UTC en producción — Vercel, contenedores, etc.), no a la del negocio. Durante la ventana horaria en la que el reloj del proceso ya cruzó la medianoche pero el del tenant no (aprox. 21:00–23:59 en `America/Argentina/Buenos_Aires`, UTC-3), esa comparación rechaza incorrectamente fechas que son "hoy" para el tenant.

**Gotcha diagnosticado:** este es el mismo bug de raíz que corrigió `checkBusinessHours` en `appointmentController.ts` para el chequeo de horario de atención — usar `toLocaleDateString('en-CA', { timeZone })` para derivar el día calendario en la TZ correcta, en vez de manipular instantes `Date`/`setHours`. La primera implementación de UX-27 no reutilizó ese patrón ya establecido en el mismo archivo y reintrodujo el bug en un chequeo nuevo.

**Util puro reutilizable — `utils/dateUtils.ts`:**
```typescript
// Sin dependencias de Express/Mongoose — cumple la convención de src/utils/ (backend.md §2).
export const toLocalDateString = (date: Date, timezone: string): string => {
    return date.toLocaleDateString('en-CA', { timeZone: timezone }); // 'YYYY-MM-DD'
};

// Compara días calendario como strings, nunca instantes Date.
export const isBeforeCalendarDay = (date: Date, referenceDate: Date, timezone: string): boolean => {
    const dateStr = toLocalDateString(date, timezone);
    const referenceStr = toLocalDateString(referenceDate, timezone);
    return dateStr < referenceStr;
};
```

**Uso en el controller (resolver `tenant.timezone` solo dentro del branch condicional, para no pagar el costo de la query cuando el campo opcional está ausente):**
```typescript
if (finalNextTouchupDate) {
    const tenant = await Tenant.findById(tenantId); // no duplicar si ya hay un `tenant` en scope
    const tz = tenant?.timezone || 'America/Argentina/Buenos_Aires'; // mismo fallback que checkBusinessHours
    if (isBeforeCalendarDay(new Date(finalNextTouchupDate), new Date(), tz)) {
        return res.status(400).json({ error: 'La fecha de próximo retoque no puede ser anterior al día de hoy' });
    }
}
```

**Gotcha de verificación:** este bug es **no determinístico entre entornos** — no se reproduce corriendo el proceso Node con la TZ del desarrollador (ej. Argentina), solo se manifiesta cuando el proceso corre en una TZ distinta a la del tenant (el caso típico de un deploy serverless en UTC). Para auditar este tipo de validación, reproducir explícitamente con `TZ=UTC node script.js` simulando la hora local límite del tenant (21:00–23:59 ART), no confiar en que "funciona en dev local".

---

## P17 — Reconciliación de stock por delta (edición con side-effects)

> **Regla canónica:** [`governance-rules.md#gov-stock`](governance-rules.md#gov-stock--control-de-inventario-y-stock) + [`#gov-tenant`](governance-rules.md#gov-tenant--aislamiento-multi-tenant). Implementado en UX-67 (2026-07-31). Distinto de P4/P6: aquellos cubren el descuento **puro** al crear; este cubre el caso **mixto** (restaurar + descontar) al **editar** un recurso que ya generó side-effects de stock.

**Cuándo aplica:** un endpoint de update permite modificar una lista de ítems que ya descontaron stock en su creación (ej. `productsUsed` de un `ServiceRecord`). Cambiar cantidades, agregar o quitar ítems requiere reconciliar el stock contra el estado **anterior** del documento, no solo aplicar el estado nuevo a ciegas.

**Mandato (orden estricto, sin `session.withTransaction` disponible — ver nota de atomicidad de P6):**
1. **Fetch previo del documento** (`findOne({ _id, tenantId })`) ANTES de tocar cualquier stock — da el 404 temprano y el estado "viejo" para calcular deltas.
2. **Guard de "no tocar" vs. "vaciar explícitamente":** si el campo llega en el body, `undefined` significa "no reconciliar nada" (preserva el comportamiento previo a la feature); un array `[]` explícito significa "vaciar todo y restaurar el 100% del stock". Usar **siempre** `campo !== undefined`, nunca un chequeo de truthiness/longitud (`campo && campo.length > 0`) — ese último trataría `[]` como "no hacer nada" y dejaría stock huérfano sin restaurar.
3. **Rechazar duplicados** dentro del array nuevo antes de leer stock (400 temprano, sin I/O de más).
4. **`oldMap`/`newMap`/`unionIds`:** mapear id→cantidad del estado viejo y del nuevo; la unión de ambos conjuntos de ids es el universo a reconciliar.
5. **Una sola query** `Model.find({ _id: { $in: unionIds }, tenantId })` (sin filtrar `isActive` — un ítem soft-deleted sigue siendo válido para restaurar/ajustar si ya estaba referenciado). Si `results.length !== unionIds.length` → 400 (no 404: es una referencia embebida en el body, no el `:id` de la ruta — mismo criterio anti-IDOR que P6).
6. **Fase de validación pura (solo lectura):** por cada id, `delta = (newMap.get(id) ?? 0) - (oldMap.get(id) ?? 0)`. Si `delta > 0` (se necesita más del recurso), comprobar que alcance el stock disponible; si no, 400 descriptivo y `return` **inmediato sin haber mutado nada**.
7. **Fase de escritura (solo si la fase 6 completa sin cortar):** recién ahí, por cada id con `delta !== 0`, `stock -= delta; await save()`. La misma fórmula sirve para ambos signos: `delta` positivo resta, `delta` negativo (restauración) suma.
8. Normalizar el campo a `{ ref, quantity }[]` explícito antes del `findOneAndUpdate` final — nunca persistir objetos poblados.

```typescript
// controllers/serviceRecordController.ts — updateServiceRecord (fragmento, ver código completo para el resto del handler)
const existingRecord = await ServiceRecord.findOne({ _id: id, tenantId: req.tenantId });
if (!existingRecord) return res.status(404).json({ error: 'Registro no encontrado' });

const { productsUsed } = req.body; // resto de la whitelist omitido en este fragmento

if (productsUsed !== undefined) { // no truthiness/longitud — [] es "vaciar", no "no tocar"
    const seenIds = new Set<string>();
    for (const item of productsUsed) {
        const idStr = String(item.product);
        if (seenIds.has(idStr)) return res.status(400).json({ error: 'Producto duplicado en la lista de insumos' });
        seenIds.add(idStr);
    }

    const oldMap = new Map(existingRecord.productsUsed.map(i => [i.product.toString(), i.quantity]));
    const newMap = new Map(productsUsed.map((i: { product: string; quantity: number }) => [String(i.product), i.quantity]));
    const unionIds = [...new Set([...oldMap.keys(), ...newMap.keys()])];

    if (unionIds.length > 0) {
        const products = await Product.find({ _id: { $in: unionIds }, tenantId: req.tenantId });
        if (products.length !== unionIds.length) {
            return res.status(400).json({ error: 'Uno o más insumos no son válidos para este negocio' });
        }
        const byId = new Map(products.map(p => [p._id.toString(), p]));

        // Fase 1 — validación pura, sin mutar nada todavía
        for (const id of unionIds) {
            const delta = (newMap.get(id) ?? 0) - (oldMap.get(id) ?? 0);
            if (delta > 0 && byId.get(id)!.stock < delta) {
                return res.status(400).json({ error: `Stock insuficiente para ${byId.get(id)!.name}` });
            }
        }
        // Fase 2 — escritura, recién con toda la validación superada
        for (const id of unionIds) {
            const delta = (newMap.get(id) ?? 0) - (oldMap.get(id) ?? 0);
            if (delta !== 0) {
                const p = byId.get(id)!;
                p.stock -= delta;
                await p.save();
            }
        }
    }
}
```

**Riesgo aceptado — TOCTOU entre requests concurrentes:** el patrón read-check-save (fases 6-7) no es atómico entre dos requests simultáneos que tocan el mismo producto — ambos pueden leer el mismo `stock` antes de que cualquiera escriba. Es la misma limitación preexistente de P4/P6 (no introducida por este patrón); el segundo `.save()` cae en la validación Mongoose `min: 0` como red de seguridad final, propagándose como 500 en vez de un 400 descriptivo. Mitigación disponible pero **no aplicada por defecto** (evaluar caso a caso si el volumen de escritura concurrente lo justifica): reemplazar el `save()` de la fase de escritura por `findOneAndUpdate({ _id, tenantId, stock: { $gte: delta } }, { $inc: { stock: -delta } })` atómico para los deltas positivos (los negativos/restauración no tienen riesgo de negativo, un `$inc` simple alcanza).

**Extensión — "cantidad efectiva" distinta de la cantidad nominal (UX-83, 2026-09-29):** si un ítem tiene un flag que determina si ese ítem toca stock en absoluto (ej. `usedExistingUnit: boolean` — "reutilizar un envase ya abierto" no descuenta nada, porque esa unidad ya se descontó la primera vez), `oldMap`/`newMap` (mandato 4) NO deben indexar la `quantity` cruda sino la **cantidad efectiva para stock**: `0` cuando el flag indica "no toca stock", `quantity` en caso contrario. El resto del mecanismo (unionIds, fase de validación pura, fase de escritura, fórmula `stock -= delta`) no cambia — el delta sigue representando el movimiento real de stock, ahora correcto también cuando un ítem cambia de "tocaba stock" a "no lo toca" (o viceversa) entre el estado viejo y el nuevo. Mismo criterio debe aplicarse al restaurar stock al borrar el documento completo (`deleteServiceRecord` u homólogo): excluir del restore los ítems cuyo flag indica que nunca descontaron nada.

---

## P18 — Reportes con `aggregate` y zona horaria (REP-1)

Reportes = agregaciones de solo lectura, exentas de paginación (CHECKPOINTS C3), pero con rango acotado (máx 366 días) y `$limit` fijo en rankings.

- **tenantId como ObjectId:** `aggregate` NO castea; en el `$match` usar `new mongoose.Types.ObjectId(req.tenantId)`.
- **Zona horaria según el tipo de fecha:** campos instante (`Appointment.startTime`) → `timezone: tenant.timezone` en `$dateToString`/`$isoDayOfWeek`/`$hour`, y límites del rango = medianoche local del tenant (no UTC). Campos date-only (`ServiceRecord.serviceDate`, ancla UTC) → agrupar con `timezone: 'UTC'`, o el día corre uno hacia atrás.
- **Series completas:** rellenar con ceros los días/buckets sin datos en el servidor (el frontend no debe inferirlos) y devolver siempre todos los buckets fijos (ej. 7 días de la semana, `$isoDayOfWeek` 1=Lunes..7=Domingo).
- **RBAC:** `requireRole('ADMIN')` (P8) — los reportes no se abren a PROFESSIONAL/RECEPTIONIST.

Referencia: `utils/reportRange.ts`, `controllers/reportController.ts`.

---

> **Cómo extender este catálogo:** cuando una feature cerrada produzca un patrón, gotcha o workaround genuinamente nuevo y reutilizable (no cubierto aquí ni en `architecture.md`/`conventions.md`), el `leader` lo promueve a este archivo durante el cierre de sesión. No duplicar patrones que solo reafirman una convención ya documentada.

---

## P19 — Excluir registros de una entidad dada de baja (soft delete) sin `$lookup` (UX-99)

**Cuándo:** listados, conteos, reportes o schedulers de entidades que referencian a otra con soft delete (ej. visitas/turnos de una clienta `isActive:false`).

**Patrón:** helper `utils/activeClients.ts` → `getInactiveClientIds(tenantId)` (`Client.find({tenantId,isActive:false}).distinct('_id')`, indexado por `{tenantId,isActive,lastName}`) y filtro `client: { $nin: ids }` en `find`/`countDocuments`/`$match` de aggregates (tenantId como ObjectId, ver P18).

**Reglas:**
- Aplicar el filtro **antes** de `limit()` en widgets top-N.
- No usar `$lookup` (rompe `skip/limit` + `countDocuments` de P1) ni exigir que exista el doc referenciado.
- Con filtro por id puntual + exclusión: `{ $eq: id, $nin: ids }` en el mismo campo.
- Rutas por entidad (`/cliente/:id`): guard P2 con `isActive:true` → 404.
- Schedulers: llamar al helper una vez por tenant.
