import { FiMessageCircle, FiPhoneOff } from 'react-icons/fi';

import { buildWhatsAppUrl, openWhatsApp } from '../../utils/whatsapp';

interface Props {
    /** Teléfono crudo de la clienta (se normaliza con toWhatsAppPhone). */
    phone?: string | null;
    message: string;
    label: string;
    ariaLabel: string;
    /** 'icon' = botón circular solo icono (filas compactas). Sin teléfono siempre muestra icono + texto. */
    variant?: 'full' | 'icon';
    /** Se llama antes de abrir WhatsApp. Si devuelve false, no se abre (ej. pedir confirmación). */
    onBeforeSend?: () => boolean | void;
    /** Se llama después de abrir WhatsApp. */
    onSent?: () => void;
}

export default function WhatsAppButton({ phone, message, label, ariaLabel, variant = 'full', onBeforeSend, onSent }: Props) {
    const hasPhone = buildWhatsAppUrl(phone, message) !== null;

    const handleClick = () => {
        if (onBeforeSend && onBeforeSend() === false) return;
        if (openWhatsApp(phone, message)) onSent?.();
    };

    if (!hasPhone) {
        return (
            <button
                type="button"
                disabled
                aria-label="Sin teléfono cargado, no se puede enviar el mensaje"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-ctrl bg-surface-2 text-muted text-xs font-semibold cursor-pointer disabled:cursor-not-allowed"
            >
                <FiPhoneOff aria-hidden />
                Sin teléfono
            </button>
        );
    }

    if (variant === 'icon') {
        return (
            <button
                type="button"
                onClick={handleClick}
                title={label}
                aria-label={ariaLabel}
                className="w-8 h-8 rounded-full flex items-center justify-center bg-sage-bg text-sage-text hover:opacity-80 transition-opacity cursor-pointer"
            >
                <FiMessageCircle size={14} aria-hidden />
            </button>
        );
    }

    return (
        <button
            type="button"
            onClick={handleClick}
            aria-label={ariaLabel}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-ctrl bg-sage-bg text-sage-text text-xs font-semibold hover:opacity-80 transition-opacity cursor-pointer"
        >
            <FiMessageCircle aria-hidden />
            {label}
        </button>
    );
}
