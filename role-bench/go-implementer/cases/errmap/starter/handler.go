package orderapi

import (
	"context"
	"strings"
)

// GetOrderRequest is the API input.
type GetOrderRequest struct {
	OrderID  string
	CallerID string
}

// GetOrderResponse is the API output.
type GetOrderResponse struct {
	OrderID     string
	AmountCents int64
	State       string
}

// Handler is the API entry point for order reads.
type Handler struct {
	store OrderStore
}

// NewHandler builds a Handler backed by store.
func NewHandler(store OrderStore) *Handler {
	return &Handler{store: store}
}

// GetOrder loads one order and converts store failures into a *Status.
func (h *Handler) GetOrder(ctx context.Context, req GetOrderRequest) (GetOrderResponse, error) {
	if req.OrderID == "" {
		return GetOrderResponse{}, &Status{Code: CodeInvalidArgument, Message: "order_id is required"}
	}
	order, err := h.store.FindOrder(ctx, req.OrderID, req.CallerID)
	if err != nil {
		return GetOrderResponse{}, toStatus(err)
	}
	return GetOrderResponse{OrderID: order.ID, AmountCents: order.AmountCents, State: order.State}, toStatus(nil)
}

func toStatus(err error) *Status {
	if err == nil {
		return nil
	}
	msg := err.Error()
	switch {
	case msg == ErrOrderNotFound.Error():
		return &Status{Code: CodeNotFound, Message: msg}
	case strings.Contains(msg, "denied"):
		return &Status{Code: CodePermissionDenied, Message: msg}
	case msg == ErrStoreUnavailable.Error():
		return &Status{Code: CodeUnavailable, Message: msg}
	default:
		return &Status{Code: CodeInternal, Message: msg}
	}
}
