import type { Handler } from '../../http/types.ts';

/** legacy payout implementation. */
export const handlePayout: Handler = async (req) => ({ status: 200, body: { kind: 'payout', impl: 'legacy', input: req.body } });
