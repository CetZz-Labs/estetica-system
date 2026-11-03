import { useRef, useState } from "react";
import AsyncSelect from "react-select/async";
import { components, type MenuListProps, type StylesConfig } from "react-select";
import { FiAlertTriangle, FiInfo } from "react-icons/fi";

import { getProductOptionsWithTotal, type ProductOption } from "../../api/productApi";
import { handleApiError } from "../../api/errorHandler";

export interface ProductSelectOption {
    value: string;
    label: string;
    isDisabled?: boolean;
    product: ProductOption;
}

interface Props {
    value: ProductSelectOption | null;
    onChange: (option: ProductSelectOption | null) => void;
    styles?: StylesConfig<ProductSelectOption, false>;
}

interface Summary {
    shown: number;
    total: number;
}

const DEBOUNCE_MS = 300;
const OPTIONS_LIMIT = 50;

const toProductSelectOption = (p: ProductOption): ProductSelectOption => ({
    value: p._id,
    label: `${p.name}${p.brand ? ` (${p.brand})` : ''} - Stock: ${p.stock}`,
    // Sin stock pero con envase abierto sigue seleccionable (solo se puede usar ese envase).
    isDisabled: p.stock === 0 && typeof p.currentUnitLevel !== 'number',
    product: p,
});

// MenuList estable (definido fuera del componente): el resumen llega por selectProps.
// Aviso al pie cuando hay más coincidencias que las mostradas.
function SummaryMenuList(props: MenuListProps<ProductSelectOption, false>) {
    const summary = (props.selectProps as unknown as { summary?: Summary }).summary;
    return (
        <components.MenuList {...props}>
            {props.children}
            {summary && summary.total > summary.shown && (
                <div className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-muted border-t border-border">
                    <FiInfo className="shrink-0" aria-hidden="true" />
                    <span>Mostrando {summary.shown} de {summary.total} — escribí para refinar la búsqueda</span>
                </div>
            )}
        </components.MenuList>
    );
}

const selectComponents = { MenuList: SummaryMenuList };

/** Picker de insumos con búsqueda server-side (debounced) sobre GET /productos/opciones. */
export default function ProductAsyncSelect({ value, onChange, styles }: Props) {
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [summary, setSummary] = useState<Summary>({ shown: 0, total: 0 });

    const loadOptions = (input: string): Promise<ProductSelectOption[]> =>
        new Promise((resolve) => {
            if (timerRef.current) clearTimeout(timerRef.current);
            timerRef.current = setTimeout(async () => {
                try {
                    const { options, total } = await getProductOptionsWithTotal({ search: input.trim() || undefined, limit: OPTIONS_LIMIT });
                    setSummary({ shown: options.length, total });
                    resolve(options.map(toProductSelectOption));
                } catch (error) {
                    handleApiError(error, 'Error al buscar insumos');
                    resolve([]);
                }
            }, DEBOUNCE_MS);
        });

    return (
        <AsyncSelect<ProductSelectOption, false>
            cacheOptions
            defaultOptions
            loadOptions={loadOptions}
            components={selectComponents}
            {...({ summary } as object)}
            formatOptionLabel={(option, meta) =>
                meta.context === 'menu' && option.isDisabled ? (
                    <span className="flex items-center gap-1.5">
                        <FiAlertTriangle className="shrink-0" aria-hidden="true" />
                        <span>{option.label}</span>
                        <span className="font-semibold">· Sin stock</span>
                    </span>
                ) : option.label
            }
            placeholder="Buscar insumo..."
            styles={styles}
            noOptionsMessage={() => "Insumo no encontrado"}
            loadingMessage={() => "Buscando..."}
            value={value}
            onChange={onChange}
        />
    );
}
