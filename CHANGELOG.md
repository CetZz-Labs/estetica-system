# CHANGELOG — Maison CRM

Registro de cambios, deprecations y breaking changes siguiendo [Keep a Changelog](https://keepachangelog.com/) y [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- EP-01 a EP-07 (Fase 1): Autenticación Clerk, CRUD de clientes, servicios, productos, registro de visitas, retoques y dashboard.
- EP-16: Configuración de disponibilidad del negocio. Nuevos endpoints `GET /api/disponibilidad` y `PUT /api/disponibilidad` (requiere rol ADMIN). Almacena horario semanal (7 días, apertura/cierre, abierto/cerrado) y fechas no laborables en el modelo `Tenant`. `POST /api/turnos` y `PUT /api/turnos/:id` validan automáticamente contra el horario configurado (400 si fuera de horario o día cerrado). El calendario de turnos refleja el horario de atención visualmente vía `businessHours` prop de FullCalendar.
- EP-11: Gestión de Profesionales agendables. Nueva entidad `Professional` (nombre, color, estado activa/inactiva, vínculo opcional `linkedAdmin`) desacoplada del login. Nuevos endpoints `GET/POST/PUT/DELETE /api/profesionales` y `GET /api/profesionales/linkable-admins`. La baja (`DELETE`) devuelve `409 { futureAppointments }` si la profesional tiene turnos futuros y no se envía `confirm: true`. Script de migración idempotente `scripts/migrate-ep11-professionals.ts`.
- UX-68: Notificaciones push (PWA) de turnos/retoques. Nueva entidad `PushSubscription` (tenantId, adminId, endpoint único, keys.p256dh/auth — sin soft delete, es un token de dispositivo). Nuevos endpoints `POST`/`DELETE /api/notificaciones/push-subscription` (cualquier rol autenticado, resuelve tenantId/adminId server-side). Cron diario (`0 8 * * *`) que envía un push resumen ("Hoy: N turnos, M retoques pendientes") por admin suscripto cuando hay actividad del día, con limpieza automática de suscripciones caducadas (410/404). Requiere variables de entorno nuevas `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`/`VAPID_SUBJECT` (backend) y `VITE_VAPID_PUBLIC_KEY` (frontend) — ver `apps/server/.env.example`. UI de opt-in explícito en Configuración → Mi Negocio (`/configuracion/negocio`). Limitación conocida: en iOS Safari requiere instalar la PWA a la pantalla de inicio.
- UX-95: Fecha de nacimiento opcional del cliente. `POST`/`PUT /api/clientes` aceptan `birthDate` (ISO 8601 `YYYY-MM-DD`); en `PUT`, `''` o `null` la borra. La carga masiva Excel no la incluye.
- UX-96: `GET /api/productos/opciones` sube el tope de resultados de 20 a 50 (default 50) y devuelve el total del dataset filtrado en el header `X-Total-Count` (expuesto por CORS) sin cambiar el shape de la respuesta.
- UX-97: El push diario de recordatorios incluye `data.url = '/recordatorios'` en el payload para abrir la vista manual de recordatorios.
- UX-98 (backend): Saludo de cumpleaños. Nuevo endpoint `GET /api/clientes/cumpleanos-hoy` (array plano `[{ _id, firstName, lastName, phone }]`, máx 50, exento de paginación) con los clientes activos del tenant que cumplen años hoy según `tenant.timezone`; el 29-feb se saluda el 28-feb en años no bisiestos. El push diario suma la sección "Cumpleaños hoy:" y se envía aunque solo haya cumpleaños. Lógica compartida en `services/birthdayService.ts`.
- REP-1: Reportes de turnos (primer tramo de EP-18). Nuevo endpoint `GET /api/reportes/turnos?from&to` (solo ADMIN, rango máx 366 días, zona horaria del tenant) con totales por estado, turnos por día y por día de la semana. Nueva vista `/reportes` (solo ADMIN) con gráficos y tabla alternativa. Nueva dependencia frontend: `recharts`.
- REP-2: Reportes de ocupación y servicios (segundo tramo de EP-18). Nuevos endpoints `GET /api/reportes/ocupacion` (mapa de calor día × hora y hora pico, sin turnos cancelados, tz del tenant) y `GET /api/reportes/servicios` (visitas, clientes atendidos, top 10 de servicios y visitas por profesional), ambos solo ADMIN. Nuevas secciones en `/reportes` con tabla alternativa.
- REP-3: Reportes de productos (EP-20). Nuevo endpoint `GET /api/reportes/productos?from&to` (solo ADMIN): top 10 de productos por usos y unidades consumidas del período (los envases abiertos reutilizados cuentan como uso pero no como unidad consumida) y lista de productos con stock bajo (hasta 20, con total real). Nueva sección Productos en `/reportes` con tabla alternativa y exportación a Excel (.xlsx, 2 hojas). El umbral de stock bajo pasa a `utils/stock.ts` (mismo valor, sin cambio de comportamiento en `/productos`).
- REP-4: Reportes de retención de clientes (EP-21). Nuevo endpoint `GET /api/reportes/clientes?from&to` (solo ADMIN): clientes atendidos, nuevos vs. recurrentes (nuevo = sin visitas previas al período), tasa de retorno, frecuencia promedio entre visitas y lista de clientes inactivos (más de 90 días sin visita, independiente del período, hasta 20 con total real). Nueva sección Clientes en `/reportes` con tabla alternativa y exportación de inactivos a Excel.

- `[ADDED]` **UX-105** (backend): avisos de retoque por WhatsApp. `Tenant.whatsappTemplates.touchup` (plantilla única, default en el schema, máx 500) editable con `PUT /api/negocio` y devuelta por `GET /api/negocio` (solo ADMIN). `ServiceRecord.touchupNotifiedAt` + `PATCH /api/registros/:id/aviso-whatsapp` (solo ADMIN, tenant-scoped, 404 cross-tenant, 400 si el retoque no está `pending` o no tiene fecha) que marca el aviso con la fecha actual. `PUT /api/registros/:id` elimina `touchupNotifiedAt` si cambia `nextTouchupDate`. Sin migración.
- `[ADDED]` **UX-106** (backend): `GET /api/registros/retoques/recordatorios` (solo ADMIN) devuelve `{ overdue, thisWeek }` (máx 50 c/u, orden por `nextTouchupDate` asc, sin clientas de baja): vencidos = antes de hoy; semana = de hoy a hoy+7 días corridos, por día calendario en la tz del tenant. Item: `_id`, `serviceDate`, `nextTouchupDate`, `touchupNotifiedAt`, `client { _id, firstName, lastName, phone }`, `service { _id, name }`.

### Changed

- `[CHANGED]` **UX-102** (backend): confirmación de fechas futuras. `POST /api/turnos/:id/complete`, `POST /api/registros` (modo normal) y `PUT /api/registros/:id` (solo si `serviceDate` cambia) responden `409 { error, code: 'FUTURE_DATE_CONFIRMATION_REQUIRED' }` cuando la fecha es de un día calendario futuro en la tz del tenant y el body no trae `confirmFutureDate: true`; el 409 se responde antes de mutar stock/turno/visita. Un turno de hoy con hora futura no requiere confirmación.
- `[CHANGED]` **UX-103** (backend): `Client.phone` se valida y normaliza al guardar (`utils/phone.ts`): AR -> `+549` + 10 dígitos; E.164 extranjero válido tal cual; vacío = sin teléfono. `POST`/`PUT /api/clientes` devuelven 400 `Teléfono inválido. Ingresá código de área y número (ej. 11 5555-1234)` si es inválido o ambiguo (en `PUT`, `''`/`null` borran el teléfono). `POST /api/clientes/carga-masiva` crea la fila sin teléfono si es inválido y lo informa (`invalidPhones` + mensaje). La búsqueda de clientes por teléfono también matchea por dígitos. Datos existentes: `scripts/normalize-client-phones.ts` (dry-run por defecto, `--apply`).
- `[ADDED]` **UX-104** (backend): `GET /api/turnos/primer-hueco?date=YYYY-MM-DD[&duration=min][&professional=id]` (solo lectura, tenant-scoped) devuelve `{ date, time: 'HH:mm' | null }` con el primer horario libre del día según horario de atención y turnos activos.

- `[CHANGED]` **UX-101** (backend): los retoques pendientes se cierran por visita de origen. Al registrar una visita (`POST /api/registros` o completar un turno) toda visita `pending` anterior del mismo cliente+servicio pasa a `completed`, sin comparar `nextTouchupDate` (reemplaza el criterio UX-13). Una visita nace `completed` si no tiene retoque programado o si ya existe una visita posterior del mismo cliente+servicio (carga retroactiva). Helper `utils/touchups.ts`. Limpieza de datos existentes: `scripts/diagnose-ux101-stale-touchups.ts` (dry-run por defecto, `--apply` para aplicar).
- `[CHANGED]` **UX-94** (backend): `POST /api/registros` y `PUT /api/registros/:id` devuelven 400 si un insumo con `usedExistingUnit: true` trae `remainingLevel` mayor que `currentUnitLevel` del producto; el 400 por stock insuficiente sugiere usar el envase abierto cuando existe.
- EP-12: `Admin.role` enum cambiado de `ADMIN | MANAGER | SUPERADMIN` → `ADMIN | PROFESSIONAL | RECEPTIONIST` (SRS §6.2). El campo `role` de `GET /api/admin` devuelve ahora únicamente uno de los tres nuevos valores. Los valores `MANAGER` y `SUPERADMIN` nunca se usaron en producción (default siempre fue `ADMIN`).
- EP-12: `checkAdminAccess` ahora filtra `isActive: true`. Admins desactivados reciben 403 en todas las rutas protegidas.
- EP-12: Nuevo middleware `requireRole(...roles)` aplicado a endpoints específicos según SRS §6.2 (ver tabla de permisos por rol).
- `[CHANGED]` **UX-73**: `lastName` de `Client` pasa a ser **opcional** (antes requerido). Afecta `POST /api/clientes`, `PUT /api/clientes/:id` y `POST /api/clientes/carga-masiva` — ya no rechazan con 400 si `lastName` viene vacío o ausente; solo `firstName` sigue siendo obligatorio. Los clientes existentes no se migran (no hace falta, el campo ya estaba poblado).

- `[BREAKING]` (permitido — feature `in_progress`) **`POST /api/turnos`**: `professional` (MongoId de `Professional`) pasa a ser **requerido**. Antes el backend lo derivaba de `req.adminInfo._id`; los clientes ahora DEBEN enviarlo. Ver `docs/migration-guides/professional-from-admin-to-ep11.md`.
- `[BREAKING]` (permitido — feature `in_progress`) **`POST /api/registros`**: `professional` (MongoId de `Professional`) pasa a ser **requerido**. Se persiste en el `ServiceRecord` y se propaga al turno de retoque auto-creado.
- `[BREAKING]` (permitido — feature `in_progress`) **Forma de respuesta de `professional`**: el populate cambió de `{ _id, email }` a `{ _id, name, color }` en `GET /api/turnos`, `GET /api/turnos/:id`, `GET /api/turnos/client/:clientId`. Además `GET /api/registros/cliente/:clientId` ahora incluye `professional { _id, name, color }` (poblado; ausente en registros legacy).
- `[CHANGED]` **UX-10**: `POST /api/turnos` — `service` y `professional` pasan a ser **opcionales** (antes requeridos según EP-11). `GET /api/turnos` y `GET /api/turnos/:id` pueden retornar appointments sin `service` ni `professional` poblados (campos ausentes cuando el turno fue creado sin ellos). `PATCH /api/turnos/:id/complete` ahora acepta `service` y `professional` del body como override cuando el turno no los tiene.
- `Appointment.professional` y `ServiceRecord.professional` referencian ahora `Professional` (antes `Appointment.professional` era `ref: 'Admin'`). `ServiceRecord.professional` es opcional en el schema (registros legacy) pero requerido al crear.
- **UX-16**: `GET /api/registros/retoques` (`getUpcomingTouchups`) ahora popula `professional { _id, name, color }` y `productsUsed[].product { _id, name }` (antes `ObjectId` crudo), mismo patrón ya usado en `GET /api/registros/cliente/:clientId`.
- `[BREAKING]` (permitido — feature `in_progress`) **EP-17-b**: `GET`/`PUT /api/notificaciones` dejan de exponer/aceptar `smtpHost`, `smtpPort`, `smtpSecure`, `smtpUser`, `fromEmail`, `fromName` y `hasSmtpPassword` — la forma de request/response queda reducida a `{ reminderHoursBefore }`. El envío de mails de recordatorio (EP-17) pasa de usar credenciales SMTP configuradas por-tenant a una única cuenta SMTP de la aplicación, leída desde variables de entorno (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL` en `.env`). `reminderScheduler.ts` ya no filtra tenants por tener SMTP propio configurado — todos los tenants activos (`isActive: true`) reciben recordatorios automáticamente. El `fromName` del mail sigue siendo el nombre del negocio (`tenant.name`), personalizado por tenant sobre el SMTP único de la app.
- `[BREAKING]` (permitido — feature `in_progress`) **UX-69**: `GET /api/registros/cliente/:clientId` deja de devolver un array plano de `ServiceRecord[]` y pasa a devolver `{ data: ServiceRecord[], meta: { total, page, limit, totalPages } }` (page-size 7), agregando query params opcionales `page`, `limit`, `dateFrom`, `dateTo`. `POST /api/registros` acepta un nuevo body opcional `isBackfill: boolean` (no persistido en `ServiceRecord`): en `false`/ausente exige `serviceDate >= hoy`; en `true` exige `serviceDate` estrictamente anterior a hoy (habilita registrar una visita pasada olvidada, solo desde la ficha del cliente).

- `[BREAKING]` (permitido — feature `in_progress`) **UX-91**: `GET /api/productos` deja de devolver un array plano y pasa a `{ data: Product[], meta: { total, page, limit, totalPages } }` (page-size 7, `limit` máx 100), con query params `page`, `limit`, `search` (nombre/marca) y `lowStock`. Nuevos endpoints `GET /api/productos/stats` (`{ total, lowStock, outOfStock }`) y `GET /api/productos/opciones` (slim `{ _id, name, brand, stock, currentUnitLevel }`, `search`, `limit` ≤ 20, o `ids` hasta 50 para resolver items ya registrados). Topes defensivos (`.limit`) en `GET /api/servicios`, `/api/profesionales`, `/api/profesionales/linkable-admins`, turnos pendientes de registro y turnos por cliente. Frontend migrado en la misma feature (Inventario, Dashboard, modales de registro).

- `[BREAKING]` (permitido — feature `in_progress`) **UX-92**: `GET /api/clientes` deja de devolver un array plano y pasa a `{ data: Client[], meta: { total, page, limit, totalPages } }` (page-size 7, `limit` máx 100) con query params `page`, `limit` y `search` (nombre, apellido y teléfono, server-side). Nuevo `GET /api/clientes/opciones` (slim `{ _id, firstName, lastName, phone }`, `search`, `limit` ≤ 20, o `ids` hasta 50 para resolver clientes ya elegidos). Frontend migrado en la misma feature (Clientes, Registro, Historial, Turnos).

### Deprecated

### Removed

- **EP-17-b**: vista `Notificaciones.tsx` y su ruta/entrada de menú eliminadas (quedaba reducida a un solo campo tras sacar la configuración SMTP). El campo `reminderHoursBefore` se fusionó a la sección "Mi Negocio" (`Negocio.tsx`, EP-10).

### Fixed

- UX-99 (backend): las clientas dadas de baja (`isActive:false`) dejan de aparecer en listados de visitas y turnos, KPIs del dashboard, reportes REP-1..4, recordatorios (mail y push) y solapamientos de agenda (helper `utils/activeClients.ts`, filtro `client: { $nin: inactiveIds }`, sin cascada ni borrado físico). `GET /api/registros/cliente/:id` y `GET /api/turnos/client/:id` devuelven 404 para clientas inactivas o de otro tenant. Efecto en REP-3: el consumo de productos baja al excluir las visitas de clientas de baja aunque el stock ya se haya descontado. Script de diagnóstico de solo lectura `scripts/diagnose-ux99-100-orphans.ts`.
- UX-100 (backend): borrar una visita creada desde un turno devuelve el turno completado a `pending` (ya no queda trabado en "completado sin visita") y cancela el turno-retoque auto-creado (heurística: mismo cliente/servicio/fecha, nota automática, aún pendiente). `completeAppointment` ahora persiste `professional` en la visita.

### Security

- SEC-01: Parcheadas 29 de las 31 vulnerabilidades reportadas por Dependabot/`pnpm audit` (13 high, 16 moderate, 2 low → quedan 2 high). Bumps dentro del rango semver ya declarado, sin librerías nuevas: `apps/server` — `mongoose` `^9.6.0`→`^9.9.3` (fix `GHSA-664h-wqgq-64gw`, prototype pollution en update casting), `express` `4.21.2`→`4.22.2` (arrastra `path-to-regexp@0.1.13`, `qs@6.15.3`, `body-parser@1.20.6` parcheados, sin saltar a Express 5). `apps/client` — `axios` `^1.16.1`→`^1.19.0` (9 CVEs: form-data CRLF, prototype pollution, ReDoS, bypass de `NO_PROXY`, etc.), `react-router` `^7.15.0`→`^7.18.2` (DoS por route matching ineficiente, CSRF bypass, open redirect, XSS), `vite` `^8.0.12`→`^8.2.2` (arrastra `postcss@8.5.26` y `nanoid@3.3.18` parcheados), `eslint` `^10.3.0`→`^10.8.1` + override `pnpm.overrides.brace-expansion` `>=5.0.9` en el `package.json` raíz (dev-only, transitiva de `minimatch` que `eslint` no controla directamente).
- **Riesgo aceptado — `xlsx@0.18.5` (SheetJS):** 2 vulnerabilidades high sin fix publicado en npm — `GHSA-4r6h-8v6p-xvw6` (Prototype Pollution) y `GHSA-5pgg-2g8v-p4x9` (ReDoS). El fix real requiere migrar al CDN de SheetJS (https://cdn.sheetjs.com), fuera de alcance de SEC-01 por decisión de producto. Mitigación parcial: el único punto de import de Excel/CSV que usa `xlsx` (`CargaMasivaClientesModal.tsx`) solo es accesible para usuarios ADMIN autenticados, no expuesto a input no confiable de terceros. Pendiente: migración a CDN de SheetJS en una feature futura dedicada.

---

## [0.1.0-beta] — 2026-06-10

**Estado:** Beta cerrado (Fase 1). Siete épicas completadas + infraestructura de harness multi-agente.

### Added
- EP-01: Autenticación Clerk + middleware `checkAdminAccess`
- EP-02: CRUD de clientes con soft delete y notas médicas
- EP-03: Catálogo de servicios con período de retoque configurable
- EP-04: Inventario con control de stock y carga masiva Excel/CSV
- EP-05: Registro de visitas con descuento automático de stock
- EP-06: Dashboard con KPIs, timeline de retoques y últimos movimientos
- EP-07: Gestión de retoques (auto-completado al registrar nueva visita)
- TECH-01: Monorepo pnpm + Express + React SPA
- TECH-02: Modelos Mongoose (admins, clients, services, products, servicerecords)
- TECH-03: Arnés multi-agente (CLAUDE.md, AGENTS.md, CHECKPOINTS.md)
- TECH-04: Documentación técnica (architecture.md, conventions.md, db-schema.md, design.md)

### Known Issues
- (ninguno registrado)

---

## Política de Versionado

**Fases del proyecto:**
- **Fase 1 (Beta):** `0.1.x-beta` — Validación de concept, features core incompletas.
- **Fases 2-4 (Release Candidato):** `1.0.0-rc.N` — Multi-tenant, agenda, reporting, roles.
- **Fase 5+ (Producción):** `1.0.0+` — Cambios siguen semver (major.minor.patch).

**Deprecation Policy:**
- Todos los breaking changes van en sección `[Unreleased] → Deprecated` primero.
- Minimum deprecation period: **2 sprints (28 días)** antes de remover un field/endpoint.
- Migration guides: en `docs/migration-guides/<change>.md`.
- Notificación a stakeholders: email + release notes en GitHub.

**Release Checklist:**
1. Todos los breaking changes documentados con período de gracia cumplido.
2. Tests en verde contra staging.
3. Actualizar `## [X.Y.Z] — YYYY-MM-DD` y mover `## [Unreleased]` al tope.
4. Crear git tag: `git tag -a vX.Y.Z -m "Release X.Y.Z"`
5. Notificar a equipo + documentar migration guides si aplica.
