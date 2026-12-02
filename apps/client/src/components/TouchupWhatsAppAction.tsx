import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FiCheck, FiMessageCircle } from 'react-icons/fi';

import { markTouchupNotified } from '../api/serviceRecordApi';
import { getTenant } from '../api/tenantApi';
import { handleApiError } from '../api/errorHandler';
import { formatDayMonth, getDaysSince } from '../utils/dates';
import { useIsAdmin } from '../utils/useIsAdmin';
import { DEFAULT_TOUCHUP_TEMPLATE, openWhatsApp, renderTemplate } from '../utils/whatsapp';
import Modal from './ui/Modal';
import WhatsAppButton from './ui/WhatsAppButton';

export interface TouchupNotifiable {
    _id: string;
    serviceDate: string;
    touchupNotifiedAt?: string;
    client: { firstName: string; lastName?: string; phone?: string };
    service: { name: string };
}

interface Props {
    record: TouchupNotifiable;
    variant?: 'full' | 'icon';
    /** Oculta el badge "Avisada el dd/mm" (cuando el contenedor ya lo muestra). */
    hideBadge?: boolean;
}

/**
 * Acción compartida de aviso de retoque por WhatsApp (UX-105): arma el mensaje con la plantilla del
 * negocio, abre wa.me, persiste la marca en el servidor y pide confirmación si ya se avisó antes.
 */
export default function TouchupWhatsAppAction({ record, variant = 'full', hideBadge = false }: Props) {
    const [isConfirmOpen, setIsConfirmOpen] = useState(false);
    const queryClient = useQueryClient();
    const isAdmin = useIsAdmin();

    const { data: tenantData } = useQuery({
        queryKey: ['tenant'],
        queryFn: getTenant,
        enabled: isAdmin,
        staleTime: 5 * 60 * 1000,
    });

    const { mutate: markNotified } = useMutation({
        mutationFn: () => markTouchupNotified(record._id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['touchup-reminders'] });
            queryClient.invalidateQueries({ queryKey: ['upcoming-touchups'] });
            queryClient.invalidateQueries({ queryKey: ['client-history'] });
            queryClient.invalidateQueries({ queryKey: ['service-records'] });
        },
        onError: (error) => handleApiError(error, 'No se pudo registrar el aviso del retoque'),
    });

    const template = tenantData?.tenant.whatsappTemplates?.touchup || DEFAULT_TOUCHUP_TEMPLATE;
    const message = renderTemplate(template, {
        nombre: record.client.firstName,
        dias: getDaysSince(record.serviceDate),
        servicio: record.service.name,
    });
    const fullName = `${record.client.firstName} ${record.client.lastName ?? ''}`.trim();

    // Backend ADMIN-only (/negocio y aviso-whatsapp): otros roles no ven la acción.
    if (!isAdmin) return null;

    const handleBeforeSend = () => {
        if (record.touchupNotifiedAt) {
            setIsConfirmOpen(true);
            return false;
        }
        return true;
    };

    const handleConfirmResend = () => {
        setIsConfirmOpen(false);
        if (openWhatsApp(record.client.phone, message)) markNotified();
    };

    return (
        <>
            {!hideBadge && record.touchupNotifiedAt && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-ctrl bg-sage-bg text-sage-text text-xs font-semibold whitespace-nowrap">
                    <FiCheck aria-hidden />
                    Avisada el {formatDayMonth(record.touchupNotifiedAt)}
                </span>
            )}
            <WhatsAppButton
                phone={record.client.phone}
                message={message}
                variant={variant}
                label={record.touchupNotifiedAt ? 'Avisar de nuevo' : 'Avisar por WhatsApp'}
                ariaLabel={`Avisar del retoque por WhatsApp a ${fullName}`}
                onBeforeSend={handleBeforeSend}
                onSent={() => markNotified()}
            />
            {isConfirmOpen &&
                createPortal(
                    <Modal
                        isOpen
                        onClose={() => setIsConfirmOpen(false)}
                        title="¿Avisar de nuevo?"
                        subtitle={fullName}
                        icon={<FiMessageCircle />}
                        footer={
                            <>
                                <button
                                    type="button"
                                    onClick={() => setIsConfirmOpen(false)}
                                    className="px-4 py-2 rounded-ctrl border border-border text-sm font-medium text-text-2 hover:bg-surface cursor-pointer"
                                >
                                    Cancelar
                                </button>
                                <button
                                    type="button"
                                    onClick={handleConfirmResend}
                                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-ctrl bg-sage-bg text-sage-text text-sm font-semibold hover:opacity-80 cursor-pointer"
                                >
                                    <FiMessageCircle aria-hidden />
                                    Enviar de nuevo
                                </button>
                            </>
                        }
                    >
                        <p className="text-sm text-text-2">
                            Esta clienta ya fue avisada el {record.touchupNotifiedAt ? formatDayMonth(record.touchupNotifiedAt) : ''}. ¿Querés enviarle el mensaje otra vez?
                        </p>
                    </Modal>,
                    document.body
                )}
        </>
    );
}
