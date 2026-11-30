package orderapi

import (
	"context"
	"errors"
)

// Order is the stored order record.
type Order struct {
	ID          string
	OwnerID     string
	AmountCents int64
	State       string
}

// OrderStore loads orders. Implementations wrap the errors below with extra
// context (fmt.Errorf with %w), so callers must not rely on error text.
type OrderStore interface {
	FindOrder(ctx context.Context, orderID, callerID string) (Order, error)
}

var (
	// ErrOrderNotFound means no order exists with the requested ID.
	ErrOrderNotFound = errors.New("order not found")
	// ErrAccessDenied means the caller may not read the order.
	ErrAccessDenied = errors.New("access denied")
	// ErrStoreUnavailable means the store is temporarily unreachable.
	ErrStoreUnavailable = errors.New("store unavailable")
)

// ValidationError reports a malformed input field.
type ValidationError struct {
	Field  string
	Reason string
}

func (e *ValidationError) Error() string {
	return "invalid " + e.Field + ": " + e.Reason
}
