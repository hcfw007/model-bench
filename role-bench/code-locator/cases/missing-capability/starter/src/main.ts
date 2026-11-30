import { postRefund } from './handlers/refund.ts';
import { getInvoicesCsv } from './handlers/export.ts';
import { postReminders } from './handlers/reminders.ts';

export const routes = [
  { method: 'POST', path: '/refunds', handler: postRefund },
  { method: 'GET', path: '/invoices/export.csv', handler: getInvoicesCsv },
  { method: 'POST', path: '/reminders', handler: postReminders },
] as const;
