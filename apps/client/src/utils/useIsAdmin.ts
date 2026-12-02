import { useQuery } from '@tanstack/react-query';

import { getMe } from '../api/adminApi';
import type { AdminInfo } from '../types';

/** true solo cuando /admin/me ya respondió con rol ADMIN (misma queryKey que AppLayout/router: se comparte caché). */
export function useIsAdmin(): boolean {
    const { data } = useQuery<AdminInfo>({
        queryKey: ['admin-me'],
        queryFn: getMe,
    });
    return data?.role === 'ADMIN';
}
