import { randomUUID } from 'node:crypto';
export const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const correlation = (value?: string) => (value && uuid4.test(value) ? value : randomUUID());
