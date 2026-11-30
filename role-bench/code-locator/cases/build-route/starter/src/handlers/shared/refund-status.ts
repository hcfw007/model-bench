import type { Handler } from '../../http/types.ts';

export const handleRefundStatus: Handler = async (req) => ({ status: 200, body: { id: req.params.id ?? '', state: 'unknown' } });
