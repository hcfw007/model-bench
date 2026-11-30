import type { Handler } from '../../http/types.ts';

/** v2 payout implementation. */
export const handlePayout: Handler = async (req) => ({ status: 200, body: { kind: 'payout', impl: 'v2', input: req.body } });
