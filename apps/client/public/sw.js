const DEFAULT_PATH = '/recordatorios';

// Solo se aceptan URLs del mismo origen; cualquier otra (o invalida) cae al fallback.
const safeUrl = (rawUrl) => {
    const fallback = new URL(DEFAULT_PATH, self.location.origin).href;
    try {
        const u = new URL(rawUrl || DEFAULT_PATH, self.location.origin);
        return u.origin === self.location.origin ? u.href : fallback;
    } catch (err) {
        return fallback;
    }
};

self.addEventListener('push', (event) => {
    const payload = event.data ? event.data.json() : {};
    event.waitUntil(
        self.registration.showNotification(payload.title || 'Shear', {
            body: payload.body || '',
            icon: '/shear-favicon.png',
            data: { url: safeUrl(payload.data && payload.data.url) },
        })
    );
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const targetUrl = safeUrl(event.notification.data && event.notification.data.url);

    event.waitUntil(
        (async () => {
            const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
            const appClient = windowClients.find((c) => c.url.startsWith(self.location.origin));
            if (appClient) {
                try {
                    const focused = await appClient.focus();
                    if (focused && typeof focused.navigate === 'function') {
                        await focused.navigate(targetUrl);
                        return;
                    }
                } catch (err) {
                    // navigate/focus no disponible: se abre una ventana nueva
                }
            }
            await self.clients.openWindow(targetUrl);
        })()
    );
});
