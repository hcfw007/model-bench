import type { Handler } from '../../http/types.ts';

/** legacy refund implementation. */
export const handleRefund: Handler = async (req) => ({ status: 200, body: { kind: 'refund', impl: 'legacy', input: req.body } });
