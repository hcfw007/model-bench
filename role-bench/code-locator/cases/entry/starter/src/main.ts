import { App } from './http/app.ts';
import { loadConfig } from './config/load-config.ts';
import { ordersV1Router } from './routes/v1/orders.ts';
import { ordersV2Router } from './routes/v2/orders.ts';
import { adminRouter } from './routes/admin.ts';

const config = loadConfig();
const app = new App();

if (config.enableLegacyApi) {
  app.use('/api/v1', ordersV1Router());
}
app.use('/api/v2', ordersV2Router());
app.use('/internal/admin', adminRouter());

app.listen(config.port);
