import { useState, useEffect, useMemo, useRef } from "react";
import { useForm, useFieldArray, Controller } from "react-hook-form";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { toast } from "sonner";
import { FiPlus, FiTrash2, FiBox, FiAlertCircle } from "react-icons/fi";
import Select, { type StylesConfig } from "react-select"; // ⭐️ Importamos react-select

import type { ProductOption } from "../api/productApi";
import { getServices } from "../api/serviceApi";
import { getProfessionals } from "../api/professionalApi";
import { createServiceRecord, type ServiceRecordPayload } from "../api/serviceRecordApi";
import { completeAppointment, getAppointments, getFirstFreeSlot } from "../api/appointmentApi";
import { getDisponibilidad } from "../api/disponibilidadApi";
import type { BusinessHours } from "../api/disponibilidadApi";
import { handleApiError, isFutureDateConfirmation } from "../api/errorHandler";
import type { Service, Professional, Appointment } from "../types";
import Modal from "./ui/Modal";
import FutureDateConfirmModal from "./ui/FutureDateConfirmModal";
import RemainingLevelSlider from "./ui/RemainingLevelSlider";
import ClientAsyncSelect from "./ui/ClientAsyncSelect";
import ProductAsyncSelect,{ type ProductSelectOption } from "./ui/ProductAsyncSelect";
import { getAvailableSlots, getLocalDayRangeISO } from "../utils/timeSlots";
import { computeSuggestedTouchup, formatCalendarDate, getTodayDateString, getYesterdayDateString } from "../utils/dates";

// Hora del próximo retoque cuando no hay hueco libre o falla la consulta (UX-104).
const FALLBACK_TOUCHUP_TIME = '09:00';

interface SelectOption {
    value: string;
    label: string;
    isDisabled?: boolean;
}

interface Props {
    isOpen: boolean;
    onClose: () => void;
    preselectedClientId?: string;
    preselectedServiceId?: string;
    preselectedProfessionalId?: string;
    appointmentId?: string;
    preselectedServiceDate?: string;
    /** Modo "visita pasada": permite serviceDate estrictamente anterior a hoy y envía isBackfill: true (UX-69). */
    pastVisitMode?: boolean;
}

// ⭐️ Constante para estilar los React-Select para que coincidan con tu tema "Maison"
const selectStyles: StylesConfig<SelectOption, false> = {
    control: (base, state) => ({
        ...base,
        backgroundColor: '#fff9f6', // bg-background
        borderColor: state.isFocused ? '#80a890' : '#E5E7EB', // focus:ring-ring (verde seco)
        borderRadius: '0.5rem', // rounded-lg
        padding: '2px',
        boxShadow: state.isFocused ? '0 0 0 2px #80a890' : 'none',
        '&:hover': {
            borderColor: '#D1D5DB'
        }
    }),
    option: (base, state) => ({
        ...base,
        backgroundColor: state.isSelected ? '#111827' : state.isFocused ? '#F3F4F6' : 'white',
        color: state.isSelected ? 'white' : '#374151',
        cursor: 'pointer'
    })
};

interface RegistroFormValues extends Omit<ServiceRecordPayload, "nextTouchupDate" | "productsUsed"> {
    touchupDate: string;
    touchupTime: string;
    /**
     * `usedPercent`/`usedPercentTouched` son campos internos del formulario (nunca viajan tal cual a
     * la API): la barra ahora representa "% usado en esta visita" (UX-88), no el `remainingLevel` que
     * espera el backend. `usedPercentTouched` distingue "el usuario movió el slider" de "el input
     * <range> nunca tocado, en 0 por defecto en el DOM" para no enviar un dato falso (fix UX-81).
     * En `onSubmit` se calcula `remainingLevel = clamp(available - usedPercent, 0, 100)` y se
     * descartan ambos campos del payload.
     */
    productsUsed: { product: string; quantity: number; usedPercent?: number; usedPercentTouched?: boolean; usedExistingUnit?: boolean }[];
}

export default function RegistroModal({ isOpen, onClose, preselectedClientId, preselectedServiceId, preselectedProfessionalId, appointmentId, preselectedServiceDate, pastVisitMode = false }: Props) {
    const queryClient = useQueryClient();

    const { data: services } = useQuery<Service[]>({
        queryKey: ['services'],
        queryFn: () => getServices(),
        enabled: isOpen
    });

    const { data: professionals } = useQuery<Professional[]>({
        queryKey: ['professionals', 'active'],
        queryFn: () => getProfessionals(),
        enabled: isOpen
    });

    const { data: businessHoursData } = useQuery<BusinessHours>({
        queryKey: ['business-hours'],
        queryFn: getDisponibilidad,
        enabled: isOpen
    });

    // ⭐️ Formateamos los datos para que react-select los entienda ({ label, value })
    const serviceOptions = services?.map(s => ({ value: s._id, label: s.name })) || [];
    const professionalOptions = professionals?.map(p => ({ value: p._id, label: p.name })) || [];
    // Estado para el selector independiente de Insumos
    const [selectedProductOption, setSelectedProductOption] = useState<ProductSelectOption | null>(null);
    // Datos de UI (name, brand, stock, currentUnitLevel) de los insumos ya agregados, por id.
    // Vive fuera del form: no viaja a la API y los items no dependen de ninguna lista cargada.
    const [productInfo, setProductInfo] = useState<Record<string, ProductOption>>({});
    const [quantityToAdd, setQuantityToAdd] = useState<number | ''>('');

    const { register, control, handleSubmit, formState: { errors }, reset, watch, setValue } = useForm<RegistroFormValues>({
        defaultValues: {
            client: preselectedClientId || '',
            service: preselectedServiceId || '',
            professional: preselectedProfessionalId || '',
            serviceDate: preselectedServiceDate || (pastVisitMode ? getYesterdayDateString() : getTodayDateString()),
            notes: '',
            touchupDate: '',
            touchupTime: '',
            productsUsed: []
        }
    });

    const { fields, append, remove } = useFieldArray({ control, name: "productsUsed" });

    const watchedServiceId = watch('service');
    const watchedServiceDate = watch('serviceDate');
    const watchedProfessional = watch('professional');
    const watchedTouchupDate = watch('touchupDate');
    const watchedTouchupTime = watch('touchupTime');
    const selectedService = services?.find(s => s._id === watchedServiceId);
    const defaultTouchupDays = selectedService?.defaultTouchupDays;
    const suggestedTouchupDate = computeSuggestedTouchup(watchedServiceDate, defaultTouchupDays, getTodayDateString());
    const hasSuggestedTouchup = suggestedTouchupDate !== null;

    // UX-104: true cuando el usuario editó fecha/hora del retoque a mano (incluido borrar):
    // desde ahí no se pisa. Se resetea al abrir y al presionar "Usar sugerida".
    const touchupTouchedRef = useRef(false);
    const slotAbortRef = useRef<AbortController | null>(null);
    const [suggestNonce, setSuggestNonce] = useState(0);
    // UX-102: payload pendiente de confirmar cuando el backend responde 409 de fecha futura.
    const [pendingFuturePayload, setPendingFuturePayload] = useState<ServiceRecordPayload | null>(null);

    // Turnos del profesional en la fecha elegida para el retoque — insumo para calcular
    // los horarios libres, independiente de la fecha del servicio que se está registrando.
    const { data: touchupDayAppointments } = useQuery<Appointment[]>({
        queryKey: ['appointments', 'day', watchedTouchupDate, watchedProfessional],
        queryFn: () => {
            const { start, end } = getLocalDayRangeISO(watchedTouchupDate);
            return getAppointments({
                startDate: start,
                endDate: end,
                ...(watchedProfessional ? { professional: watchedProfessional } : {}),
            });
        },
        enabled: isOpen && !!watchedTouchupDate,
        placeholderData: keepPreviousData,
    });

    const touchupDurationMin = selectedService?.duration ?? 60;

    const availableTouchupSlots = useMemo(() => {
        if (!watchedTouchupDate) return [];
        return getAvailableSlots({
            dateStr: watchedTouchupDate,
            professionalId: watchedProfessional || undefined,
            durationMin: touchupDurationMin,
            businessHours: businessHoursData,
            dayAppointments: touchupDayAppointments,
        });
    }, [watchedTouchupDate, watchedProfessional, touchupDurationMin, businessHoursData, touchupDayAppointments]);

    const touchupTimeOptions = useMemo(() => {
        const slots = [...availableTouchupSlots];
        if (watchedTouchupTime && !slots.includes(watchedTouchupTime)) {
            slots.push(watchedTouchupTime);
            slots.sort();
        }
        return slots.map((t) => ({ value: t, label: t }));
    }, [availableTouchupSlots, watchedTouchupTime]);

    // "Usar sugerida" re-habilita el autocompletado y fuerza una nueva pasada del efecto.
    const handleUseSuggestedDate = () => {
        touchupTouchedRef.current = false;
        setSuggestNonce((n) => n + 1);
    };

    // UX-104: autocompleta el próximo retoque (fecha = visita + días del servicio, hora = primer
    // hueco libre) mientras el usuario no lo haya tocado. setValue programático no dispara onChange,
    // así que no marca "tocado" ni genera loops.
    useEffect(() => {
        if (!isOpen || pastVisitMode || touchupTouchedRef.current) return;
        slotAbortRef.current?.abort();

        const suggested = computeSuggestedTouchup(watchedServiceDate, defaultTouchupDays, getTodayDateString());
        if (!suggested) {
            setValue('touchupDate', '');
            setValue('touchupTime', '');
            return;
        }

        const controller = new AbortController();
        slotAbortRef.current = controller;
        setValue('touchupDate', suggested);
        // Fallback inmediato (09:00); se reemplaza si el primer hueco llega a tiempo y el usuario no tocó nada.
        setValue('touchupTime', FALLBACK_TOUCHUP_TIME);
        getFirstFreeSlot(
            { date: suggested, duration: touchupDurationMin, ...(watchedProfessional ? { professional: watchedProfessional } : {}) },
            controller.signal
        )
            .then((slot) => {
                if (controller.signal.aborted || touchupTouchedRef.current || !slot.time) return;
                setValue('touchupTime', slot.time);
            })
            .catch(() => { /* consulta fallida o cancelada: queda el fallback 09:00 */ });

        return () => controller.abort();
    }, [isOpen, pastVisitMode, watchedServiceId, watchedServiceDate, defaultTouchupDays, touchupDurationMin, watchedProfessional, suggestNonce, setValue]);

    const handleCloseModal = () => {
        setSelectedProductOption(null);
        setQuantityToAdd('');
        setProductInfo({});
        onClose();
    };

    useEffect(() => {
        if (isOpen) {
            setProductInfo({});
            touchupTouchedRef.current = false;
            setPendingFuturePayload(null);
            reset({
                client: preselectedClientId || '',
                service: preselectedServiceId || '',
                professional: preselectedProfessionalId || '',
                serviceDate: preselectedServiceDate || (pastVisitMode ? getYesterdayDateString() : getTodayDateString()),
                notes: '',
                touchupDate: '',
                touchupTime: '',
                productsUsed: []
            });
            // Fuerza re-ejecutar el autocompletado de retoque tras el reset (UX-104), aunque
            // servicio/fecha no hayan cambiado respecto de la sesión anterior.
            setSuggestNonce((n) => n + 1);
        }
    }, [isOpen, preselectedClientId, preselectedServiceId, preselectedProfessionalId, preselectedServiceDate, pastVisitMode, reset]);

    const { mutate, isPending } = useMutation({
        mutationFn: async (data: ServiceRecordPayload) => {
            if (appointmentId) {
                await completeAppointment(appointmentId, data);
            } else {
                await createServiceRecord(data);
            }
        },
        onSuccess: () => {
            toast.success('Servicio registrado. Stock actualizado.', {
                style: { background: '#fff9f6', color: '#6b8e7b', borderColor: '#6b8e7b' }
            });
            queryClient.invalidateQueries({ queryKey: ['recent-movements'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
            queryClient.invalidateQueries({ queryKey: ['products'] });
            queryClient.invalidateQueries({ queryKey: ['upcoming-touchups'] });
            queryClient.invalidateQueries({ queryKey: ['upcoming-appointments'] });
            queryClient.invalidateQueries({ queryKey: ['appointments'] });
            queryClient.invalidateQueries({ queryKey: ['pending-registration'] });
            queryClient.invalidateQueries({ queryKey: ['client-history'] });

            handleCloseModal();
        },
        onError: (error, variables) => {
            // UX-102: el 409 de fecha futura no es un error, pide confirmación (sin toast).
            if (isFutureDateConfirmation(error)) {
                setPendingFuturePayload(variables);
                return;
            }
            handleApiError(error, 'Error al registrar la visita');
        }
    });

    const handleConfirmFutureDate = () => {
        if (!pendingFuturePayload) return;
        const payload = { ...pendingFuturePayload, confirmFutureDate: true };
        setPendingFuturePayload(null);
        mutate(payload);
    };

    const onSubmit = (data: RegistroFormValues) => {
        const { touchupDate, touchupTime, productsUsed, ...rest } = data;
        const nextTouchupDate = touchupDate && touchupTime
            ? new Date(`${touchupDate}T${touchupTime}`).toISOString()
            : undefined;
        const payload: ServiceRecordPayload = {
            ...rest,
            // La barra pide "% usado en esta visita" (UX-88); el backend sigue esperando
            // `remainingLevel` (% que queda). Convertimos acá, justo antes de armar el payload:
            // available = envase ya abierto conocido (currentUnitLevel) o 100% si es un envase nuevo.
            // Omitimos la clave si el usuario nunca tocó el slider (fix UX-81, mismo criterio de siempre).
            productsUsed: productsUsed.map(({ usedPercentTouched, usedPercent, ...item }) => {
                const available = item.usedExistingUnit === true
                    ? (productInfo[item.product]?.currentUnitLevel ?? 100)
                    : 100;
                const remainingLevel = usedPercentTouched && typeof usedPercent === 'number'
                    ? Math.max(0, Math.min(100, available - usedPercent))
                    : undefined;
                return {
                    ...item,
                    ...(remainingLevel !== undefined ? { remainingLevel } : {}),
                };
            }),
            ...(nextTouchupDate ? { nextTouchupDate } : {}),
            ...(pastVisitMode ? { isBackfill: true } : {}),
        };
        mutate(payload);
    };

    const handleAddProduct = () => {
        if (!selectedProductOption || !quantityToAdd) return;

        if (fields.some(f => f.product === selectedProductOption.value)) {
            toast.error('Este insumo ya está en la lista. Eliminalo y agregalo con la cantidad total.');
            return;
        }
        setProductInfo(prev => ({ ...prev, [selectedProductOption.value]: selectedProductOption.product }));
        append({ product: selectedProductOption.value, quantity: Number(quantityToAdd), usedExistingUnit: selectedProductOption.product.stock === 0 && typeof selectedProductOption.product.currentUnitLevel === 'number' });
        setSelectedProductOption(null);
        setQuantityToAdd('');
    };

    const footer = (
        <>
            <button type="button" onClick={handleCloseModal} className="px-5 py-2.5 rounded-lg text-sm font-medium text-gray-600 hover:bg-accent hover:text-accent-foreground transition-colors cursor-pointer">
                Cancelar
            </button>
            <button type="submit" form="registroForm" disabled={isPending} className="bg-primary hover:bg-accent hover:text-accent-foreground disabled:bg-gray-400 text-white px-6 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer shadow-sm">
                {isPending ? 'Guardando...' : 'Guardar y Descontar Stock'}
            </button>
        </>
    );

    return (
        <>
        <Modal
            isOpen={isOpen}
            onClose={handleCloseModal}
            title={pastVisitMode ? "Registrar Visita Pasada" : "Registrar Visita"}
            subtitle={pastVisitMode ? "Cargá un servicio que se te olvidó asentar." : "Asentá el servicio y consumos del cliente."}
            maxWidth="max-w-3xl"
            containerClassName="flex flex-col max-h-[90vh]"
            footer={footer}
        >
            <form id="registroForm" onSubmit={handleSubmit(onSubmit)} className="space-y-6">

                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                    {/* ⭐️ Selector Inteligente de Cliente */}
                    <div className="flex flex-col gap-1.5">
                        <label className="text-xs font-bold tracking-widest text-gray-500 uppercase">Cliente *</label>
                        <Controller
                            name="client"
                            control={control}
                            rules={{ required: 'Seleccionar un cliente es obligatorio' }}
                            render={({ field }) => (
                                <ClientAsyncSelect
                                    value={field.value}
                                    styles={selectStyles}
                                    onChange={field.onChange}
                                />
                            )}
                        />
                        {errors.client && <span className="text-[10px] text-destructive">{errors.client.message}</span>}
                    </div>

                    {/* ⭐️ Selector Inteligente de Servicio */}
                    <div className="flex flex-col gap-1.5">
                        <label className="text-xs font-bold tracking-widest text-gray-500 uppercase">Servicio *</label>
                        <Controller
                            name="service"
                            control={control}
                            rules={{ required: 'Seleccionar un servicio es obligatorio' }}
                            render={({ field }) => (
                                <Select
                                    {...field}
                                    options={serviceOptions}
                                    placeholder="Buscar servicio..."
                                    styles={selectStyles}
                                    noOptionsMessage={() => "No se encontró el servicio"}
                                    value={serviceOptions.find(s => s.value === field.value) || null}
                                    onChange={(val) => field.onChange(val?.value)}
                                />
                            )}
                        />
                        {errors.service && <span className="text-[10px] text-destructive">{errors.service.message}</span>}
                    </div>
                </div>

                <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-bold tracking-widest text-gray-500 uppercase">Profesional *</label>
                    <Controller
                        name="professional"
                        control={control}
                        rules={{ required: 'Seleccionar una profesional es obligatorio' }}
                        render={({ field }) => (
                            <Select
                                {...field}
                                options={professionalOptions}
                                placeholder="Buscar profesional..."
                                styles={selectStyles}
                                noOptionsMessage={() => "No hay profesionales activas"}
                                value={professionalOptions.find(p => p.value === field.value) || null}
                                onChange={(val) => field.onChange(val?.value)}
                            />
                        )}
                    />
                    {errors.professional && <span className="text-[10px] text-destructive">{errors.professional.message}</span>}
                </div>

                <div className={`grid grid-cols-1 ${pastVisitMode ? '' : 'md:grid-cols-2'} gap-5`}>
                    <div className="flex flex-col gap-1.5">
                        <label className="text-xs font-bold tracking-widest text-gray-500 uppercase">Fecha del Servicio *</label>
                        <input
                            type="date"
                            min={pastVisitMode || appointmentId ? undefined : getTodayDateString()}
                            max={pastVisitMode ? getYesterdayDateString() : undefined}
                            className={`w-full px-4 py-2.5 bg-background border rounded-lg focus:outline-none focus:ring-2 focus:ring-ring focus:border-ring ${errors.serviceDate ? 'border-destructive' : 'border-border'}`}
                            {...register('serviceDate', {
                                required: 'Requerido',
                                validate: (value) => {
                                    if (!pastVisitMode) return true;
                                    return value < getTodayDateString() || 'La fecha debe ser anterior a hoy';
                                }
                            })}
                        />
                        {errors.serviceDate && <span className="text-[10px] text-destructive">{errors.serviceDate.message}</span>}
                    </div>
                    {!pastVisitMode && (
                        <div className="flex flex-col gap-1.5 bg-gray-50 p-3.5 rounded-lg border border-gray-200 md:-mt-2">
                            <div className="flex items-center justify-between">
                                <label className="text-[11px] font-bold tracking-widest text-gray-500 uppercase">
                                    Próximo Retoque <span className="text-gray-400 font-normal normal-case ml-1">Opcional</span>
                                </label>
                                {hasSuggestedTouchup && (
                                    <button
                                        type="button"
                                        onClick={handleUseSuggestedDate}
                                        className="text-[10px] font-semibold text-primary hover:underline cursor-pointer"
                                    >
                                        Usar sugerida (+{selectedService!.defaultTouchupDays}d)
                                    </button>
                                )}
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                <input type="date" min={getTodayDateString()} className="w-full px-3 py-2 bg-white border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-ring focus:border-ring" {...register('touchupDate', { onChange: () => { touchupTouchedRef.current = true; } })} />
                                <Controller
                                    name="touchupTime"
                                    control={control}
                                    rules={{
                                        validate: (value) => {
                                            if (!!value !== !!watchedTouchupDate) {
                                                return 'Completá fecha y hora, o dejá ambas vacías';
                                            }
                                            return true;
                                        }
                                    }}
                                    render={({ field }) => (
                                        <Select
                                            options={touchupTimeOptions}
                                            placeholder="Hora..."
                                            styles={{ ...selectStyles, menuPortal: (base) => ({ ...base, zIndex: 9999 }) }}
                                            menuPortalTarget={document.body}
                                            noOptionsMessage={() => "Sin horarios disponibles"}
                                            isDisabled={!watchedTouchupDate}
                                            value={touchupTimeOptions.find(t => t.value === field.value) || null}
                                            onChange={(val) => {
                                                touchupTouchedRef.current = true;
                                                field.onChange(val?.value);
                                            }}
                                        />
                                    )}
                                />
                            </div>
                            {errors.touchupTime && <span className="text-[10px] text-destructive">{errors.touchupTime.message}</span>}
                        </div>
                    )}
                </div>

                <div className="border border-border rounded-lg p-5 bg-white">
                    <h3 className="text-sm font-semibold text-foreground mb-4 flex items-center gap-2"><FiBox className="text-gray-400" /> Insumos Consumidos (Stock)</h3>

                    <div className="flex flex-col sm:flex-row gap-3 mb-4">
                        {/* ⭐️ Selector Inteligente de Insumos (No usa Controller porque es independiente del form principal) */}
                        <div className="w-full sm:flex-1">
                            <ProductAsyncSelect
                                styles={selectStyles as unknown as StylesConfig<ProductSelectOption, false>}
                                value={selectedProductOption}
                                onChange={setSelectedProductOption}
                            />
                        </div>

                        <div className="flex gap-3">
                            <input type="number" min="1" placeholder="Cant." className="flex-1 sm:w-24 px-4 py-2.5 bg-background border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-ring focus:border-ring" value={quantityToAdd} onChange={(e) => setQuantityToAdd(e.target.value ? Number(e.target.value) : '')} />
                            <button type="button" onClick={handleAddProduct} disabled={!selectedProductOption || !quantityToAdd} className="bg-gray-100 hover:bg-gray-200 text-gray-700 px-4 py-2.5 rounded-lg transition-colors disabled:opacity-50 cursor-pointer shrink-0"><FiPlus /></button>
                        </div>
                    </div>

                    {fields.length > 0 ? (
                        <ul className="space-y-2">
                            {fields.map((field, index) => {
                                const det = productInfo[field.product];
                                // Preview en vivo de "→ queda X%" con la misma fórmula del onSubmit — se
                                // recalcula solo cuando el usuario toca el slider o el checkbox de este item
                                // (watch() devuelve undefined hasta el primer touch, igual que el flag P19).
                                const watchedUsedPercent = watch(`productsUsed.${index}.usedPercent`);
                                const watchedUsedExistingUnit = watch(`productsUsed.${index}.usedExistingUnit`);
                                const previewAvailable = watchedUsedExistingUnit === true ? (det?.currentUnitLevel ?? 100) : 100;
                                const remainingPreview = typeof watchedUsedPercent === 'number' && !Number.isNaN(watchedUsedPercent)
                                    ? Math.max(0, Math.min(100, previewAvailable - watchedUsedPercent))
                                    : undefined;
                                // Rango dinámico del slider (UX-89): si se tilda "usar envase abierto" y
                                // se conoce currentUnitLevel, no tiene sentido que la barra siga yendo
                                // hasta 100 — se acota a lo que efectivamente queda disponible.
                                const onlyOpenUnit = det?.stock === 0 && typeof det?.currentUnitLevel === 'number';
                                const maxUsable = watchedUsedExistingUnit === true && typeof det?.currentUnitLevel === 'number'
                                    ? det.currentUnitLevel
                                    : 100;
                                return (
                                    <li key={field.id} className="flex flex-col gap-2 py-2 px-3 bg-gray-50 border border-gray-100 rounded-lg">
                                        <div className="flex justify-between items-center gap-2">
                                            <div className="flex min-w-0 flex-col">
                                                <span className="truncate text-sm font-medium text-gray-700">{det?.name || 'Insumo'}</span>
                                                <span className="text-xs text-gray-500">{field.quantity} unidades/ml</span>
                                            </div>
                                            <button type="button" onClick={() => remove(index)} className="p-2 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"><FiTrash2 size={16} /></button>
                                        </div>
                                        <RemainingLevelSlider
                                            defaultValue={field.usedPercent}
                                            registration={register(`productsUsed.${index}.usedPercent`, { valueAsNumber: true })}
                                            onTouched={() => setValue(`productsUsed.${index}.usedPercentTouched`, true)}
                                            max={maxUsable}
                                            value={watchedUsedPercent}
                                        />
                                        {typeof remainingPreview === 'number' && (
                                            <p className="text-[11px] text-gray-400 -mt-1">→ queda {remainingPreview}%</p>
                                        )}
                                        {typeof det?.currentUnitLevel === 'number' && (
                                            <label className="flex items-start gap-2 text-xs text-gray-600 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    defaultChecked={field.usedExistingUnit}
                                                    aria-disabled={onlyOpenUnit}
                                                    onClick={(e) => { if (onlyOpenUnit) e.preventDefault(); }}
                                                    className={`mt-0.5 w-4 h-4 shrink-0 rounded border-gray-300 text-primary focus:ring-ring ${onlyOpenUnit ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'} accent-primary`}
                                                    {...register(`productsUsed.${index}.usedExistingUnit`, {
                                                        onChange: (e) => {
                                                            // Al tildar, si el % usado ya cargado supera el nuevo tope
                                                            // disponible (det.currentUnitLevel), se recorta para no dejar
                                                            // el slider en un estado visualmente inconsistente (UX-89).
                                                            if (e.target.checked && typeof det?.currentUnitLevel === 'number'
                                                                && typeof watchedUsedPercent === 'number' && watchedUsedPercent > det.currentUnitLevel) {
                                                                setValue(`productsUsed.${index}.usedPercent`, det.currentUnitLevel);
                                                            }
                                                        },
                                                    })}
                                                />
                                                <span className="min-w-0">Usar el envase ya abierto (queda {det.currentUnitLevel}%) — no descuenta stock</span>
                                            </label>
                                        )}
                                        {onlyOpenUnit && (
                                            <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
                                                <FiAlertCircle size={14} className="shrink-0" />
                                                Sin stock: solo queda el envase abierto, no hay envases nuevos.
                                            </p>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    ) : (
                        <p className="text-xs text-gray-400 text-center py-3 bg-gray-50 rounded-lg border border-dashed border-gray-200">No se agregaron insumos a este servicio.</p>
                    )}
                </div>

                <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-bold tracking-widest text-gray-500 uppercase flex justify-between">
                        Notas del Servicio <span className="text-gray-400 font-normal normal-case">Opcional</span>
                    </label>
                    <textarea rows={2} placeholder="Ej: Fórmula del color, observaciones del cabello..." className="w-full px-4 py-2.5 bg-background border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-ring focus:border-ring resize-none" {...register('notes')} />
                </div>
            </form>
        </Modal>
        {/* Después del Modal principal: ambos son fixed z-50 sin portal, el posterior queda encima. */}
        <FutureDateConfirmModal
            isOpen={isOpen && pendingFuturePayload !== null}
            dateLabel={pendingFuturePayload ? formatCalendarDate(pendingFuturePayload.serviceDate) : ''}
            isPending={isPending}
            onConfirm={handleConfirmFutureDate}
            onCancel={() => setPendingFuturePayload(null)}
        />
        </>
    );
}