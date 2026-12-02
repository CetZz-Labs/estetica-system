export interface Paginated<T> {
    data: T[];
    meta: {
        total: number;
        page: number;
        limit: number;
        totalPages: number;
    };
}

export type AdminRole = 'ADMIN' | 'PROFESSIONAL' | 'RECEPTIONIST';

export interface AdminInfo {
    _id: string;
    email: string;
    role: AdminRole;
    tenantId: string;
    isActive: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface Product {
    _id: string;
    name: string;
    brand: string;
    stock: number;
    description?: string;
    isActive: boolean;
    /** % (0-100) del último nivel reportado en una visita para este producto. undefined = sin dato (legado o nunca reportado). Informativo, no participa del control de stock (UX-81). */
    currentUnitLevel?: number;
    createdAt: string;
    updatedAt: string;
}

export interface UsedProduct {
    product: Product | string; // Puede venir el ID (string) o el objeto populado (Product)
    quantity: number;
    /** % (0-100) estimado por la profesional de cuánto quedó del envase tras esta visita. Opcional, informativo (UX-81). */
    remainingLevel?: number;
    /** Si es true, este item usó el envase ya abierto (currentUnitLevel) en vez de descontar stock de uno nuevo (UX-83). */
    usedExistingUnit?: boolean;
}

// Interfaz para el Cliente poblado (reducido a los campos que devuelve el endpoint de retoques)
export interface ClientSlim {
    _id: string;
    firstName: string;
    lastName: string;
    phone?: string;
}

// Interfaz para el Servicio poblado
export interface ServiceSlim {
    _id: string;
    name: string;
}

// Interfaz principal para el Registro de Servicio (Historial/Retoque)
export interface ServiceRecord {
    _id: string;
    client: ClientSlim;
    service: ServiceSlim;
    serviceDate: string; // ISO string
    notes?: string;
    productsUsed?: UsedProduct[];
    nextTouchupDate?: string; // ISO string
    touchupStatus: 'pending' | 'completed' | 'cancelled';
    touchupNotifiedAt?: string; // ISO string — UX-105: cuándo se avisó por WhatsApp
    appointment?: string;
    professional?: { _id: string; name: string; color: string };
    createdAt: string; // ISO string
    updatedAt: string; // ISO string
    __v?: number;
}

/** UX-106: item de GET /registros/retoques/recordatorios */
export interface TouchupReminderItem {
    _id: string;
    serviceDate: string;
    nextTouchupDate: string;
    touchupNotifiedAt?: string;
    client: { _id: string; firstName: string; lastName?: string; phone?: string };
    service: { _id: string; name: string };
}

export interface TouchupReminders {
    overdue: TouchupReminderItem[];
    thisWeek: TouchupReminderItem[];
}

export interface Client {
    _id: string;
    firstName: string;
    lastName: string;
    phone?: string;
    email?: string;
    birthDate?: string;
    medicalNotes?: string;
    isActive: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface Service {
    _id: string;
    name: string;
    duration: number;
    defaultTouchupDays: number;
    createdAt: string;
    updatedAt: string;
}

export interface Professional {
    _id: string;
    name: string;
    color: string;
    isActive: boolean;
    linkedAdmin?: string;
    createdAt: string;
    updatedAt: string;
}

export interface Appointment {
    _id: string;
    client: { _id: string; firstName: string; lastName: string; phone?: string };
    service?: { _id: string; name: string; duration: number };
    professional?: { _id: string; name: string; color: string };
    startTime: string;
    endTime: string;
    status: 'pending' | 'confirmed' | 'cancelled' | 'completed';
    notes?: string;
    cancelReason?: string;
    cancelledAt?: string;
    cancelledBy?: string;
    createdBy: string;
    isActive: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface AdminSlim {
    _id: string;
    email: string;
}