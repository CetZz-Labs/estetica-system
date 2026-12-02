import { useEffect, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FiAlertCircle, FiBell, FiBellOff, FiMessageCircle, FiSmartphone } from 'react-icons/fi';

import { savePushSubscription, deletePushSubscription } from '../api/pushNotificationApi';
import { getTenant, updateTenant } from '../api/tenantApi';
import { handleApiError } from '../api/errorHandler';
import { urlBase64ToUint8Array, isIOS } from '../utils/webPush';
import {
    DEFAULT_TOUCHUP_TEMPLATE,
    TOUCHUP_TEMPLATE_MAX_LENGTH,
    TOUCHUP_TEMPLATE_VARIABLES,
    renderTemplate,
} from '../utils/whatsapp';

interface TemplateFormData {
    touchup: string;
}

type PushToggleState = 'checking' | 'unsupported' | 'enabled' | 'disabled' | 'denied';

export default function Negocio() {
    const [pushState, setPushState] = useState<PushToggleState>('checking');
    const [isTogglingPush, setIsTogglingPush] = useState(false);
    const queryClient = useQueryClient();

    const { data: tenantData, isLoading: isLoadingTenant, isError: isErrorTenant, error: errorTenant } = useQuery({
        queryKey: ['tenant'],
        queryFn: getTenant,
    });

    const {
        register,
        handleSubmit,
        reset,
        setValue,
        control,
        formState: { errors, isDirty },
    } = useForm<TemplateFormData>({ defaultValues: { touchup: DEFAULT_TOUCHUP_TEMPLATE } });

    const savedTemplate = tenantData?.tenant.whatsappTemplates?.touchup;
    useEffect(() => {
        if (savedTemplate !== undefined) reset({ touchup: savedTemplate });
    }, [savedTemplate, reset]);

    useEffect(() => {
        if (isErrorTenant) handleApiError(errorTenant, 'No se pudo cargar la configuración del negocio');
    }, [isErrorTenant, errorTenant]);

    const { mutate: saveTemplate, isPending: isSavingTemplate } = useMutation({
        mutationFn: (data: TemplateFormData) => updateTenant({ whatsappTemplates: { touchup: data.touchup.trim() } }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['tenant'] });
            toast.success('Mensaje de retoques guardado');
        },
        onError: (error) => handleApiError(error, 'Error al guardar el mensaje de retoques'),
    });

    const watchedTemplate = useWatch({ control, name: 'touchup' });
    const templatePreview = renderTemplate(watchedTemplate || '', { nombre: 'María', dias: 30, servicio: 'Color' });

    useEffect(() => {
        let cancelled = false;

        const checkPushSubscription = async () => {
            if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
                if (!cancelled) setPushState('unsupported');
                return;
            }
            if (Notification.permission === 'denied') {
                if (!cancelled) setPushState('denied');
                return;
            }
            try {
                const registration = await navigator.serviceWorker.ready;
                const subscription = await registration.pushManager.getSubscription();
                if (!cancelled) setPushState(subscription ? 'enabled' : 'disabled');
            } catch {
                if (!cancelled) setPushState('disabled');
            }
        };

        checkPushSubscription();
        return () => {
            cancelled = true;
        };
    }, []);

    const handleTogglePush = async () => {
        if (isTogglingPush || pushState === 'unsupported' || pushState === 'checking') return;
        setIsTogglingPush(true);

        try {
            if (pushState === 'enabled') {
                const registration = await navigator.serviceWorker.ready;
                const subscription = await registration.pushManager.getSubscription();
                if (subscription) {
                    const { endpoint } = subscription;
                    await subscription.unsubscribe();
                    try {
                        await deletePushSubscription(endpoint);
                    } catch (error) {
                        handleApiError(error, 'No se pudo eliminar la suscripción en el servidor');
                    }
                }
                setPushState('disabled');
                toast.success('Notificaciones desactivadas');
                return;
            }

            const permission = await Notification.requestPermission();
            if (permission !== 'granted') {
                setPushState('denied');
                return;
            }

            const vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;
            if (!vapidPublicKey) {
                toast.error('Las notificaciones push no están configuradas para este negocio');
                setPushState('disabled');
                return;
            }

            const registration = await navigator.serviceWorker.ready;
            const subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
            });

            const json = subscription.toJSON();
            if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
                throw new Error('La suscripción push generada por el navegador es inválida');
            }

            await savePushSubscription({
                endpoint: json.endpoint,
                keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
            });
            setPushState('enabled');
            toast.success('Notificaciones activadas');
        } catch (error) {
            handleApiError(error, 'Error al actualizar las notificaciones push');
        } finally {
            setIsTogglingPush(false);
        }
    };

    return (
        <div className="p-4 md:p-8 max-w-2xl mx-auto">
            <div className="mb-8">
                <p className="text-xs font-semibold tracking-widest text-gray-400 uppercase mb-1">Configuración</p>
                <h1 className="font-serif text-2xl text-foreground">Mi Negocio</h1>
            </div>

            <div className="bg-card border border-border rounded-lg shadow-sm p-6 sm:p-8 space-y-6">
                <div className="flex items-center gap-2">
                    <FiSmartphone className="text-muted-foreground text-lg" />
                    <h2 className="font-serif text-xl text-foreground">Notificaciones</h2>
                </div>

                <p className="text-sm text-muted-foreground">
                    Recibí un aviso en este dispositivo cuando haya turnos o retoques pendientes para hoy.
                </p>

                <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                        {pushState === 'enabled' ? (
                            <FiBell className="text-primary text-lg shrink-0" />
                        ) : (
                            <FiBellOff
                                className={`text-lg shrink-0 ${pushState === 'denied' ? 'text-destructive' : 'text-muted-foreground'}`}
                            />
                        )}
                        <span className={`text-sm font-medium ${pushState === 'denied' ? 'text-destructive' : 'text-foreground'}`}>
                            {pushState === 'checking' && 'Comprobando estado...'}
                            {pushState === 'unsupported' && 'No disponible en este navegador'}
                            {pushState === 'enabled' && 'Notificaciones activadas'}
                            {pushState === 'disabled' && 'Notificaciones desactivadas'}
                            {pushState === 'denied' && 'Notificaciones bloqueadas por el navegador'}
                        </span>
                    </div>

                    <button
                        type="button"
                        role="switch"
                        aria-checked={pushState === 'enabled'}
                        aria-label={pushState === 'enabled' ? 'Desactivar notificaciones' : 'Activar notificaciones'}
                        onClick={handleTogglePush}
                        disabled={isTogglingPush || pushState === 'unsupported' || pushState === 'checking'}
                        className={`relative w-10 h-6 rounded-full transition-colors shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${pushState === 'enabled' ? 'bg-primary' : 'bg-gray-300'}`}
                    >
                        <span
                            className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${pushState === 'enabled' ? 'translate-x-4' : ''}`}
                        />
                    </button>
                </div>

                {pushState === 'denied' && (
                    <p className="flex items-center gap-1.5 text-xs text-destructive">
                        <FiAlertCircle /> Para activarlas, habilitá los permisos de notificaciones de este sitio en la configuración de tu navegador.
                    </p>
                )}

                {isIOS() && (
                    <p className="text-xs text-muted-foreground">
                        En iPhone, agregá esta app a tu pantalla de inicio (compartir &rarr; &quot;Agregar a pantalla de inicio&quot;) para poder recibir notificaciones.
                    </p>
                )}
            </div>

            <form
                onSubmit={handleSubmit((data) => saveTemplate(data))}
                className="bg-surface border border-border rounded-card p-6 sm:p-8 space-y-5 mt-6"
            >
                <div className="flex items-center gap-2">
                    <FiMessageCircle className="text-text-2 text-lg" aria-hidden />
                    <h2 className="font-serif text-xl text-text">Mensaje de WhatsApp para retoques</h2>
                </div>

                <p className="text-sm text-muted">
                    Este texto se usa al avisar a una clienta que le toca su retoque. Variables disponibles:{' '}
                    {TOUCHUP_TEMPLATE_VARIABLES.map((variable) => (
                        <code key={variable} className="mx-0.5 px-1.5 py-0.5 rounded-ctrl bg-surface-2 text-text-2 text-xs">
                            {variable}
                        </code>
                    ))}
                    . {'{dias}'} son los días desde la visita.
                </p>

                {isLoadingTenant ? (
                    <div className="h-24 animate-pulse rounded-card bg-surface-2" />
                ) : isErrorTenant ? (
                    <div className="flex items-center gap-2 text-alert-text">
                        <FiAlertCircle size={20} aria-hidden />
                        <p className="text-sm">No pudimos cargar el mensaje. Reintentá en unos segundos.</p>
                    </div>
                ) : (
                    <>
                        <div>
                            <label htmlFor="touchup-template" className="block text-xs font-semibold uppercase tracking-widest text-muted mb-2">
                                Mensaje
                            </label>
                            <textarea
                                id="touchup-template"
                                rows={4}
                                maxLength={TOUCHUP_TEMPLATE_MAX_LENGTH}
                                aria-invalid={errors.touchup ? 'true' : 'false'}
                                className="w-full rounded-ctrl border border-border bg-surface px-3 py-2 text-sm text-text focus:outline-2 focus:outline-accent-rose"
                                {...register('touchup', {
                                    required: 'El mensaje no puede estar vacío',
                                    validate: (value) => value.trim().length > 0 || 'El mensaje no puede estar vacío',
                                    maxLength: { value: TOUCHUP_TEMPLATE_MAX_LENGTH, message: `Máximo ${TOUCHUP_TEMPLATE_MAX_LENGTH} caracteres` },
                                })}
                            />
                            {errors.touchup && (
                                <p className="flex items-center gap-1.5 text-xs text-alert-text mt-1">
                                    <FiAlertCircle aria-hidden /> {errors.touchup.message}
                                </p>
                            )}
                        </div>

                        <div>
                            <p className="text-xs font-semibold uppercase tracking-widest text-muted mb-2">Vista previa</p>
                            <p className="text-sm text-text-2 bg-surface-2 border border-border rounded-ctrl p-3 whitespace-pre-wrap break-words">
                                {templatePreview}
                            </p>
                            <p className="text-xs text-muted mt-1">Ejemplo con: María, 30 días, Color.</p>
                        </div>

                        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
                            <button
                                type="button"
                                onClick={() => setValue('touchup', DEFAULT_TOUCHUP_TEMPLATE, { shouldDirty: true, shouldValidate: true })}
                                className="px-4 py-2 rounded-ctrl border border-border text-sm font-medium text-text-2 hover:bg-surface-2 cursor-pointer"
                            >
                                Restaurar mensaje original
                            </button>
                            <button
                                type="submit"
                                disabled={isSavingTemplate || !isDirty}
                                className="px-4 py-2 rounded-ctrl bg-sage-bg text-sage-text text-sm font-semibold hover:opacity-80 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                {isSavingTemplate ? 'Guardando...' : 'Guardar mensaje'}
                            </button>
                        </div>
                    </>
                )}
            </form>
        </div>
    );
}
