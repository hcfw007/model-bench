import type { Handler } from '../../http/types.ts';

/** v2 refund implementation. */
export const handleRefund: Handler = async (req) => ({ status: 200, body: { kind: 'refund', impl: 'v2', input: req.body } });
