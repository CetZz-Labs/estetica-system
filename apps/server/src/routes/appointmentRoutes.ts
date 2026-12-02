import { Router } from 'express';
import { body, param, query } from 'express-validator';
import { checkAdminAccess, checkTenantAccess } from '../middlewares/authMiddleware';
import {
    createAppointment,
    getAppointments,
    getAppointmentById,
    updateAppointment,
    completeAppointment,
    getPendingRegistration,
    cancelAppointment,
    getClientAppointments,
    getUpcomingAppointments,
    getFirstFreeSlot
} from '../controllers/appointmentController';
import { validateRequest } from '../middlewares/validateRequest';

const router: Router = Router();

router.use(checkAdminAccess);
router.use(checkTenantAccess);

router.post(
    '/',
    [
        body('client').isMongoId().withMessage('El ID del cliente no es válido'),
        body('service').optional({ checkFalsy: true }).isMongoId().withMessage('El ID del servicio no es válido'),
        body('professional').optional({ checkFalsy: true }).isMongoId().withMessage('El ID del profesional no es válido'),
        body('startTime').isISO8601().withMessage('La fecha de inicio debe ser una fecha ISO válida'),
        body('notes').optional().isString().trim(),
        validateRequest
    ],
    createAppointment
);

router.get(
    '/',
    [
        query('startDate').optional().isISO8601().withMessage('startDate debe ser una fecha ISO válida'),
        query('endDate').optional().isISO8601().withMessage('endDate debe ser una fecha ISO válida'),
        query('professional').optional().isMongoId().withMessage('El ID del profesional no es válido'),
        query('status').optional().isIn(['pending', 'confirmed', 'cancelled', 'completed'])
            .withMessage('Estado no válido'),
        validateRequest
    ],
    getAppointments
);

router.get(
    '/client/:clientId',
    [
        param('clientId').isMongoId().withMessage('El ID del cliente no es válido'),
        validateRequest
    ],
    getClientAppointments
);

router.get(
    '/pending-registration',
    getPendingRegistration
);

router.post(
    '/:id/complete',
    [
        param('id').isMongoId().withMessage('El ID del turno no es válido'),
        body('notes').optional().isString().trim(),
        body('productsUsed').optional().isArray().withMessage('productsUsed debe ser una lista'),
        body('productsUsed.*.product').isMongoId().withMessage('Cada producto debe tener un ID válido'),
        body('productsUsed.*.quantity')
            .isNumeric().withMessage('La cantidad debe ser un número')
            .custom(value => value > 0).withMessage('La cantidad debe ser mayor a 0'),
        body('nextTouchupDate').optional({ checkFalsy: true }).isISO8601().withMessage('La fecha del próximo retoque no es válida').toDate(),
        body('confirmFutureDate').optional().isBoolean().withMessage('confirmFutureDate debe ser booleano'),
        validateRequest
    ],
    completeAppointment
);

router.get(
    '/primer-hueco',
    [
        query('date').matches(/^\d{4}-\d{2}-\d{2}$/).withMessage('date debe tener formato YYYY-MM-DD')
            .custom((v: string) => !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime())).withMessage('date no es una fecha válida'),
        query('duration').optional().isInt({ min: 5, max: 480 }).withMessage('duration debe ser un entero entre 5 y 480'),
        query('professional').optional().isMongoId().withMessage('El ID del profesional no es válido'),
        validateRequest
    ],
    getFirstFreeSlot
);

router.get(
    '/proximos',
    getUpcomingAppointments
);

router.get(
    '/:id',
    [
        param('id').isMongoId().withMessage('El ID del turno no es válido'),
        validateRequest
    ],
    getAppointmentById
);

router.put(
    '/:id',
    [
        param('id').isMongoId().withMessage('El ID del turno no es válido'),
        body('client').optional().isMongoId().withMessage('El ID del cliente no es válido'),
        body('service').optional().isMongoId().withMessage('El ID del servicio no es válido'),
        body('professional').optional().isMongoId().withMessage('El ID del profesional no es válido'),
        body('startTime').optional().isISO8601().withMessage('La fecha de inicio debe ser una fecha ISO válida'),
        body('notes').optional().isString().trim(),
        body('status').optional().isIn(['pending', 'confirmed', 'cancelled', 'completed'])
            .withMessage('Estado no válido'),
        validateRequest
    ],
    updateAppointment
);

router.patch(
    '/:id/cancel',
    [
        param('id').isMongoId().withMessage('El ID del turno no es válido'),
        body('cancelReason').optional().isString().trim(),
        validateRequest
    ],
    cancelAppointment
);

export default router;
