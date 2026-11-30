import type { ShipmentStatus } from '../domain/status.ts';

export const SMS_TEMPLATES: Record<ShipmentStatus, string> = {
  created: 'Your parcel {id} has been registered.',
  in_transit: 'Your parcel {id} is on its way.',
  delivered: 'Your parcel {id} was delivered.',
  lost: 'We are sorry, parcel {id} was lost.',
};

/** Only some statuses send a push notification. */
export const PUSH_TITLES: Partial<Record<ShipmentStatus, string>> = {
  delivered: 'Delivered',
  lost: 'Parcel lost',
};
