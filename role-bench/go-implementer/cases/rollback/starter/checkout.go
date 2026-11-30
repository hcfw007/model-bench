package reservation

import (
	"context"
	"errors"
	"fmt"
)

// ErrInvalidOrder is returned when an order fails validation.
var ErrInvalidOrder = errors.New("invalid order")

// Line is one item of an order.
type Line struct {
	SKU      string
	Quantity int
}

// Order is the checkout input.
type Order struct {
	ID          string
	Lines       []Line
	AmountCents int64
}

// Receipt describes a completed checkout.
type Receipt struct {
	OrderID        string
	ReservationIDs []string
	ChargeID       string
	ShipmentID     string
}

// Checkout runs reserve → charge → book for one order.
type Checkout struct {
	inventory Inventory
	payments  Payments
	shipping  Shipping
}

// NewCheckout wires the three downstream ports.
func NewCheckout(inventory Inventory, payments Payments, shipping Shipping) *Checkout {
	return &Checkout{inventory: inventory, payments: payments, shipping: shipping}
}

// Place reserves every line, charges the order and books shipping.
func (c *Checkout) Place(ctx context.Context, order Order) (Receipt, error) {
	if order.ID == "" || len(order.Lines) == 0 || order.AmountCents <= 0 {
		return Receipt{}, ErrInvalidOrder
	}
	reservationIDs := make([]string, 0, len(order.Lines))
	for _, line := range order.Lines {
		id, err := c.inventory.Reserve(ctx, line.SKU, line.Quantity)
		if err != nil {
			return Receipt{}, fmt.Errorf("reserve %s: %w", line.SKU, err)
		}
		reservationIDs = append(reservationIDs, id)
	}
	chargeID, err := c.payments.Charge(ctx, order.ID, order.AmountCents)
	if err != nil {
		return Receipt{}, fmt.Errorf("charge: %w", err)
	}
	shipmentID, err := c.shipping.Book(ctx, order.ID, reservationIDs)
	if err != nil {
		return Receipt{}, fmt.Errorf("book shipping: %w", err)
	}
	return Receipt{OrderID: order.ID, ReservationIDs: reservationIDs, ChargeID: chargeID, ShipmentID: shipmentID}, nil
}
