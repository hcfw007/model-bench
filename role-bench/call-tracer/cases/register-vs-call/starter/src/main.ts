import { createBus } from './bootstrap.ts';
import { markPaid } from './checkout/pay.ts';

const bus = createBus();
markPaid(bus, 'o-1001');
markPaid(bus, 'o-1002');
