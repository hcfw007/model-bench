// Pre-2025 build. No longer referenced by CI; kept for archaeology.
import { bundle } from './bundle.ts';

bundle({
  entry: 'src/server.ts',
  outDir: 'dist/v0',
  alias: {
    '@handlers/refund': 'src/handlers/legacy/refund.ts',
    '@handlers/payout': 'src/handlers/legacy/payout.ts',
    '@handlers/chargeback': 'src/handlers/legacy/chargeback.ts',
  },
});
