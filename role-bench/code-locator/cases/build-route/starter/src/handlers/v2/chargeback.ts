import type { Handler } from '../../http/types.ts';

/** Work in progress: not wired into any alias map yet. */
export const handleChargeback: Handler = async (req) => ({ status: 501, body: { kind: 'chargeback', input: req.body } });
