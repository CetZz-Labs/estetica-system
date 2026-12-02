import mongoose, { Schema, Document } from 'mongoose';

export interface IDaySchedule {
    day: number;      // 0=Dom, 1=Lun, ..., 6=Sáb
    isOpen: boolean;
    openTime: string;  // "HH:MM"
    closeTime: string; // "HH:MM"
}

export interface IBlockedDate {
    date: string;     // "YYYY-MM-DD"
    reason?: string;
}

export interface IBusinessHours {
    schedule: IDaySchedule[];
    blockedDates: IBlockedDate[];
}

export interface INotificationSettings {
    reminderHoursBefore?: number;    // default 24 — el SMTP ya es global de la app (EP-17-b), ver config/mailConfig.ts
}

export const DEFAULT_TOUCHUP_TEMPLATE = 'Hola {nombre}! Ya pasaron {dias} días de tu {servicio}, ¿te reservo un turno esta semana?';
export const TOUCHUP_TEMPLATE_MAX_LENGTH = 500;

// UX-105: plantillas de mensajes de WhatsApp editables por el tenant.
export interface IWhatsappTemplates {
    touchup?: string;
}

export interface ITenant extends Document {
    name: string;
    logo?: string;
    timezone: string;
    currency: string;
    isActive: boolean;
    businessHours?: IBusinessHours;
    notificationSettings?: INotificationSettings;
    whatsappTemplates?: IWhatsappTemplates;
    createdAt: Date;
    updatedAt: Date;
}

const TenantSchema: Schema = new Schema({
    name: { type: String, required: true, trim: true },
    logo: { type: String },
    timezone: { type: String, default: 'America/Argentina/Buenos_Aires' },
    currency: { type: String, default: 'ARS' },
    isActive: { type: Boolean, default: true },
    businessHours: {
        schedule: [{
            _id: false,
            day: { type: Number, min: 0, max: 6 },
            isOpen: { type: Boolean, default: true },
            openTime: { type: String, default: '09:00' },
            closeTime: { type: String, default: '18:00' }
        }],
        blockedDates: [{
            _id: false,
            date: { type: String },
            reason: { type: String }
        }]
    },
    notificationSettings: {
        _id: false,
        reminderHoursBefore: { type: Number, default: 24, min: 1, max: 168 }
    },
    whatsappTemplates: {
        _id: false,
        touchup: { type: String, trim: true, maxlength: TOUCHUP_TEMPLATE_MAX_LENGTH, default: DEFAULT_TOUCHUP_TEMPLATE }
    }
}, {
    timestamps: true
});

export const Tenant = mongoose.model<ITenant>('Tenant', TenantSchema);
