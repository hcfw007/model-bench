package reservation

import "context"

// Inventory holds stock for order lines. Release undoes one successful Reserve.
type Inventory interface {
	Reserve(ctx context.Context, sku string, quantity int) (reservationID string, err error)
	Release(ctx context.Context, reservationID string) error
}

// Payments charges orders. Refund undoes one successful Charge.
type Payments interface {
	Charge(ctx context.Context, orderID string, amountCents int64) (chargeID string, err error)
	Refund(ctx context.Context, chargeID string) error
}

// Shipping books delivery for an order. It is the last step and has no undo.
type Shipping interface {
	Book(ctx context.Context, orderID string, reservationIDs []string) (shipmentID string, err error)
}
