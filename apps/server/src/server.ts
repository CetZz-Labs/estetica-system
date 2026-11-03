import express, { Express } from 'express'
import cors from 'cors'
import { connectDB } from './config/db'
import { clerkMiddleware } from '@clerk/express'
import adminRouter from './routes/adminRouter'
import { checkAdminAccess, checkTenantAccess, requireRole } from './middlewares/authMiddleware'
import clientRoutes from './routes/clientRoutes';
import serviceRoutes from './routes/serviceRoutes';
import productRoutes from './routes/productRoutes';
import serviceRecordRoutes from './routes/serviceRecordRoutes';
import dashboardRoutes from './routes/dashboardRoutes';
import onboardingRoutes from './routes/onboardingRoutes';
import tenantRoutes from './routes/tenantRoutes';
import appointmentRoutes from './routes/appointmentRoutes';
import professionalRoutes from './routes/professionalRoutes';
import invitationRoutes from './routes/invitationRoutes';
import disponibilidadRoutes from './routes/disponibilidadRoutes';
import notificationSettingsRoutes from './routes/notificationSettingsRoutes';
import pushSubscriptionRoutes from './routes/pushSubscriptionRoutes';
import reportRoutes from './routes/reportRoutes';


if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
    process.loadEnvFile()
}

connectDB()

const app: Express = express()

app.use(cors({
    origin: [process.env.FRONTEND_URL!],
    exposedHeaders: ['X-Total-Count'],
    credentials: true
}));

app.use((req, res, next) => {
    if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
        next();
    } else {
        express.json({ limit: '10mb' })(req, res, next);
    }
});
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// OPS-01: healthcheck público, sin ningún middleware de auth ni acceso a Mongoose.
// Solo confirma que el proceso Node está vivo (para que un cron externo evite
// que Render suspenda la instancia en el plan free por inactividad).
app.get('/api/health', (req, res) => {
    res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() })
})

app.use(clerkMiddleware())

app.get('/api', (req, res) => {
    res.send('Hello World!')
})
app.use('/api/admin', checkAdminAccess, checkTenantAccess, adminRouter)
app.use('/api/clientes', clientRoutes);
app.use('/api/servicios', serviceRoutes);
app.use('/api/profesionales', professionalRoutes);
app.use('/api/productos', productRoutes);
app.use('/api/registros', serviceRecordRoutes);
app.use('/api/dashboard', dashboardRoutes);
// Onboarding (EP-09): sin checkAdminAccess/checkTenantAccess — el admin aún no existe (excepción documentada)
app.use('/api/onboarding', onboardingRoutes);
// Invitaciones (UX-05): sin checkAdminAccess — el invitado no tiene Admin todavía (excepción documentada)
app.use('/api/invitacion', invitationRoutes);

// EP-12: /api/negocio restringido solo a rol ADMIN (SRS §6.2)
app.use('/api/negocio', checkAdminAccess, checkTenantAccess, requireRole('ADMIN'), tenantRoutes);
// EP-16: /api/disponibilidad restringido solo a rol ADMIN (configuración de negocio)
app.use('/api/disponibilidad', checkAdminAccess, checkTenantAccess, requireRole('ADMIN'), disponibilidadRoutes);
// UX-68: montado ANTES de '/api/notificaciones' (más específico) para que este router hermano
// intercepte /api/notificaciones/push-subscription antes del requireRole('ADMIN') de abajo —
// cualquier admin autenticado (no solo ADMIN) puede suscribir su propio dispositivo.
// Aplica su propio checkAdminAccess/checkTenantAccess internamente (ver pushSubscriptionRoutes.ts).
app.use('/api/notificaciones/push-subscription', pushSubscriptionRoutes);
// EP-17: /api/notificaciones restringido solo a rol ADMIN (configuración SMTP + recordatorios)
app.use('/api/notificaciones', checkAdminAccess, checkTenantAccess, requireRole('ADMIN'), notificationSettingsRoutes);
// REP-1: /api/reportes restringido solo a rol ADMIN (SRS HU-12-01, RF-033)
app.use('/api/reportes', checkAdminAccess, checkTenantAccess, requireRole('ADMIN'), reportRoutes);
// EP-12 fix: appointmentRoutes aplica checkAdminAccess+checkTenantAccess internamente — sin doble middleware
app.use('/api/turnos', appointmentRoutes);

export default app
