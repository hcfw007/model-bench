import type { Handler } from '../../http/types.ts';

export const handleChargeback: Handler = async (req) => ({ status: 200, body: { kind: 'chargeback', input: req.body } });
