import { readFileSync } from 'node:fs';

import { EventBus } from './events/bus.ts';
import { ORDER_PAID } from './events/names.ts';
import { ENABLED_PLUGINS } from './plugins/index.ts';
import { issueInvoice } from './plugins/invoice.ts';

interface AppConfig {
  readonly invoiceMode: 'realtime' | 'batch';
}

export function createBus(): EventBus {
  const config = JSON.parse(readFileSync('config/app.json', 'utf8')) as AppConfig;
  const bus = new EventBus();
  for (const plugin of ENABLED_PLUGINS) plugin.register(bus);
  if (config.invoiceMode === 'batch') {
    // Batch mode issues invoices from the nightly job instead.
    bus.off(ORDER_PAID, issueInvoice);
  }
  return bus;
}
