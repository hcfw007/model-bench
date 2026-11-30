import { analyticsPlugin } from './analytics.ts';
import { emailPlugin } from './email.ts';
import { fraudPlugin } from './fraud.ts';
import { invoicePlugin } from './invoice.ts';
import { loyaltyPlugin } from './loyalty.ts';
import type { Plugin } from './types.ts';

/** Every plugin that exists. Used by the admin page to list them; not what the worker boots with. */
export const ALL_PLUGINS: readonly Plugin[] = [emailPlugin, fraudPlugin, invoicePlugin, analyticsPlugin, loyaltyPlugin];

/** Boot order matters: listeners run in the order they were subscribed. */
export const ENABLED_PLUGINS: readonly Plugin[] = [invoicePlugin, fraudPlugin, analyticsPlugin, loyaltyPlugin];
