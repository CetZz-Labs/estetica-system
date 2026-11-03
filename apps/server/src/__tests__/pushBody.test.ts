import { describe, it, expect } from 'vitest';
import { buildPushBody } from '../services/pushReminderScheduler';

describe('buildPushBody', () => {
    it('pone cada cliente en su propia línea con encabezados sin punto final', () => {
        expect(buildPushBody(['Ana Paz 10:00', 'Luz Gil 11:00'], ['Eva Ruiz'])).toBe(
            'Turnos hoy:\nAna Paz 10:00\nLuz Gil 11:00\nRetoques pendientes:\nEva Ruiz'
        );
    });

    it('omite secciones vacías', () => {
        expect(buildPushBody([], ['Eva Ruiz'])).toBe('Retoques pendientes:\nEva Ruiz');
        expect(buildPushBody([], [])).toBe('');
    });

    it('UX-98: arma la sección de cumpleaños sola o junto a las demás', () => {
        expect(buildPushBody([], [], ['Ana Paz'])).toBe('Cumpleaños hoy:\nAna Paz');
        expect(buildPushBody(['Luz Gil 11:00'], [], ['Ana Paz'])).toBe('Turnos hoy:\nLuz Gil 11:00\nCumpleaños hoy:\nAna Paz');
    });

    it('UX-98: trunca cumpleaños a 6 con "y N más"', () => {
        const entries = Array.from({ length: 8 }, (_, i) => `B${i + 1}`);
        expect(buildPushBody([], [], entries)).toBe('Cumpleaños hoy:\nB1\nB2\nB3\nB4\nB5\nB6\ny 2 más');
    });

    it('trunca a 6 nombres con "y N más" en línea final', () => {
        const entries = Array.from({ length: 9 }, (_, i) => `C${i + 1}`);
        expect(buildPushBody(entries, [])).toBe('Turnos hoy:\nC1\nC2\nC3\nC4\nC5\nC6\ny 3 más');
    });
});
