import { Router, Request, Response, NextFunction } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { checkAdminAccess, checkTenantAccess, requireRole } from '../middlewares/authMiddleware';
import {
    createClient,
    getClients,
    getClientOptions,
    getBirthdaysToday,
    getClientById,
    updateClient,
    deleteClient,
    createBulkClients
} from '../controllers/clientController';
import { validateRequest } from '../middlewares/validateRequest';
import { isBlankPhone, normalizeArPhone, PHONE_ERROR_MESSAGE } from '../utils/phone';

// UX-103: teléfono opcional; si viene con contenido debe normalizarse (AR o E.164 extranjero).
const phoneValidator = (value: unknown) => {
    if (isBlankPhone(value)) return true;
    if (normalizeArPhone(value) === null) throw new Error(PHONE_ERROR_MESSAGE);
    return true;
};

const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

const router: Router = Router();

// Proteger todas las rutas de clientes con el middleware de admin y aislamiento por tenant
router.use(checkAdminAccess);
router.use(checkTenantAccess);

// 1. Create (POST /api/clientes)
router.post(
    '/',
    [
        body('firstName').notEmpty().withMessage('El nombre (firstName) es obligatorio').trim(),
        body('lastName').notEmpty().withMessage('El apellido (lastName) es obligatorio').trim(),
        body('phone').optional({ nullable: true }).isString().trim().custom(phoneValidator),
        body('email').optional({ checkFalsy: true }).isEmail().withMessage('Email inválido').normalizeEmail(),
        body('medicalNotes').optional().isString().trim(),
        body('birthDate').optional({ checkFalsy: true }).isISO8601().withMessage('Fecha de nacimiento inválida'),
        validateRequest
    ],
    createClient
);

// Carga masiva (POST /api/clientes/carga-masiva)
router.post(
    '/carga-masiva',
    [
        body().isArray({ min: 1 }).withMessage('Se esperaba un array de clientes'),
        body('*.firstName').notEmpty().withMessage('Cada cliente debe tener firstName'),
        body('*.lastName').notEmpty().withMessage('Cada cliente debe tener lastName'),
        body('*.phone').optional().isString().trim(),
        body('*.email').optional({ checkFalsy: true }).isEmail().withMessage('Email inválido en una o más filas'),
        body('*.medicalNotes').optional().isString().trim(),
        validateRequest
    ],
    createBulkClients
);

// 2. Read All (GET /api/clientes)
router.get(
    '/',
    [
        query('page').optional().isInt({ min: 1 }).withMessage('page debe ser un entero >= 1'),
        query('limit').optional().isInt({ min: 1, max: 100 }).withMessage('limit debe estar entre 1 y 100'),
        query('search').optional().isString().trim().isLength({ max: 100 }).withMessage('search demasiado largo'),
        validateRequest
    ],
    getClients
);

// Ruta fija: declarada ANTES de /:id
router.get(
    '/opciones',
    [
        query('limit').optional().isInt({ min: 1, max: 20 }).withMessage('limit debe estar entre 1 y 20'),
        query('search').optional().isString().trim().isLength({ max: 100 }).withMessage('search demasiado largo'),
        query('ids').optional().isString().custom((value: string) => {
            const ids = value.split(',').map(id => id.trim()).filter(Boolean);
            if (ids.length > 50) throw new Error('ids admite como máximo 50 elementos');
            if (!ids.every(id => OBJECT_ID_REGEX.test(id))) throw new Error('ids contiene un ID inválido');
            return true;
        }),
        validateRequest
    ],
    getClientOptions
);

// Ruta fija (UX-98): declarada ANTES de /:id
router.get('/cumpleanos-hoy', getBirthdaysToday);

// 3. Read One (GET /api/clientes/:id)
router.get(
    '/:id',
    [
        param('id').isMongoId().withMessage('El ID proporcionado no es válido'),
        validateRequest
    ],
    getClientById
);

// 4. Update (PUT /api/clientes/:id)
router.put(
    '/:id',
    [
        param('id').isMongoId().withMessage('El ID proporcionado no es válido'),
        body('firstName').optional().notEmpty().withMessage('El nombre no puede estar vacío').trim(),
        body('lastName').optional().notEmpty().withMessage('El apellido no puede estar vacío').trim(),
        body('phone').optional({ nullable: true }).isString().trim().custom(phoneValidator),
        body('email').optional({ checkFalsy: true }).isEmail().withMessage('Email inválido').normalizeEmail(),
        body('medicalNotes').optional().isString().trim(),
        body('birthDate').optional({ checkFalsy: true }).isISO8601().withMessage('Fecha de nacimiento inválida'),
        validateRequest
    ],
    updateClient
);

// 5. Delete (DELETE /api/clientes/:id) - Soft Delete — solo ADMIN (SRS §6.2)
router.delete(
    '/:id',
    [
        requireRole('ADMIN'),
        param('id').isMongoId().withMessage('El ID proporcionado no es válido'),
        validateRequest
    ],
    deleteClient
);

export default router;
