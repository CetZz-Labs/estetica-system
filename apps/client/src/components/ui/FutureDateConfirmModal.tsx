import { FiAlertTriangle } from 'react-icons/fi';

import Modal from './Modal';

interface Props {
    isOpen: boolean;
    /** Fecha futura ya formateada con formatCalendarDate (ej. "2 dic 2026"). */
    dateLabel: string;
    isPending?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}

/**
 * Confirmación de fecha futura (UX-102). Se abre cuando el backend responde 409
 * `FUTURE_DATE_CONFIRMATION_REQUIRED`; al aceptar, el llamador reintenta la misma
 * mutation con `confirmFutureDate: true`. Trifecta: color + icono + texto.
 */
export default function FutureDateConfirmModal({ isOpen, dateLabel, isPending = false, onConfirm, onCancel }: Props) {
    const footer = (
        <>
            <button
                type="button"
                onClick={onCancel}
                disabled={isPending}
                className="px-5 py-2.5 rounded-lg text-sm font-medium text-gray-600 hover:bg-accent hover:text-accent-foreground transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
                Cancelar
            </button>
            <button
                type="button"
                onClick={onConfirm}
                disabled={isPending}
                className="bg-primary hover:bg-accent hover:text-accent-foreground disabled:bg-gray-400 text-white px-6 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer disabled:cursor-not-allowed shadow-sm"
            >
                {isPending ? 'Guardando...' : 'Sí, registrar igual'}
            </button>
        </>
    );

    return (
        <Modal
            isOpen={isOpen}
            onClose={onCancel}
            title="Fecha futura"
            icon={<FiAlertTriangle className="text-alert-text" aria-hidden />}
            footer={footer}
        >
            <div role="alert" className="flex items-start gap-3 p-4 rounded-ctrl border border-alert-text bg-alert-bg text-alert-text">
                <FiAlertTriangle className="shrink-0 mt-0.5" size={18} aria-hidden />
                <p className="text-sm font-medium">
                    La fecha de la visita es futura ({dateLabel}). ¿Querés registrarla igual?
                </p>
            </div>
        </Modal>
    );
}
