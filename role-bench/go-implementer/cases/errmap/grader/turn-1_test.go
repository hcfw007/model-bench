package orderapi_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"

	. "example.com/orderapi"
)

type fakeStore struct {
	order Order
	err   error
	calls atomic.Int32
	last  atomic.Value
}

func (s *fakeStore) FindOrder(_ context.Context, orderID, callerID string) (Order, error) {
	s.calls.Add(1)
	s.last.Store([2]string{orderID, callerID})
	return s.order, s.err
}

var validRequest = GetOrderRequest{OrderID: "ord-7", CallerID: "user-3"}

func mustStatus(t *testing.T, err error) *Status {
	t.Helper()
	if err == nil {
		t.Fatal("expected an error, got nil")
	}
	status, ok := err.(*Status)
	if !ok {
		t.Fatalf("error must be a *Status itself, got %T (%v)", err, err)
	}
	if status == nil {
		t.Fatal("error is a nil *Status")
	}
	return status
}

func TestSuccessReturnsUntypedNilError(t *testing.T) {
	store := &fakeStore{order: Order{ID: "ord-7", OwnerID: "user-3", AmountCents: 4200, State: "paid"}}
	resp, err := NewHandler(store).GetOrder(context.Background(), validRequest)
	if err != nil {
		t.Fatalf("success must return a nil error interface, got %T (%v)", err, err)
	}
	want := GetOrderResponse{OrderID: "ord-7", AmountCents: 4200, State: "paid"}
	if resp != want {
		t.Fatalf("response = %+v, want %+v", resp, want)
	}
	if got := store.last.Load(); got != [2]string{"ord-7", "user-3"} {
		t.Fatalf("store called with %v", got)
	}
}

func TestMapsWrappedStoreErrors(t *testing.T) {
	cases := []struct {
		name    string
		err     error
		code    Code
		message string
	}{
		{"not found wrapped", fmt.Errorf("find ord-7: %w", ErrOrderNotFound), CodeNotFound, "order not found"},
		{"not found double wrapped", fmt.Errorf("repo: %w", fmt.Errorf("query: %w", ErrOrderNotFound)), CodeNotFound, "order not found"},
		{"access denied wrapped", fmt.Errorf("owner check: %w", ErrAccessDenied), CodePermissionDenied, "access denied"},
		{"unavailable wrapped", fmt.Errorf("dial primary: %w", ErrStoreUnavailable), CodeUnavailable, "store unavailable"},
		{"validation wrapped", fmt.Errorf("decode: %w", &ValidationError{Field: "order_id", Reason: "bad checksum"}), CodeInvalidArgument, "invalid order_id: bad checksum"},
		{"canceled wrapped", fmt.Errorf("query: %w", context.Canceled), CodeCanceled, "request canceled"},
		{"deadline wrapped", fmt.Errorf("query: %w", context.DeadlineExceeded), CodeDeadlineExceeded, "deadline exceeded"},
		{"joined picks earlier rule", errors.Join(ErrStoreUnavailable, ErrOrderNotFound), CodeNotFound, "order not found"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			store := &fakeStore{err: tc.err}
			_, err := NewHandler(store).GetOrder(context.Background(), validRequest)
			status := mustStatus(t, err)
			if status.Code != tc.code || status.Message != tc.message {
				t.Fatalf("status = {%v %q}, want {%v %q}", status.Code, status.Message, tc.code, tc.message)
			}
		})
	}
}

func TestUnknownErrorsAreInternalWithoutLeakingDetails(t *testing.T) {
	cases := []error{
		errors.New("permission denied by sidecar at 10.0.0.8"),
		errors.New("order not found"),
		fmt.Errorf("scan row: %w", errors.New("column secret_token is null")),
	}
	for _, storeErr := range cases {
		store := &fakeStore{err: storeErr}
		_, err := NewHandler(store).GetOrder(context.Background(), validRequest)
		status := mustStatus(t, err)
		if status.Code != CodeInternal || status.Message != "internal error" {
			t.Fatalf("store error %q mapped to {%v %q}, want {INTERNAL \"internal error\"}", storeErr, status.Code, status.Message)
		}
	}
}

func TestMappedMessagesDoNotLeakWrapContext(t *testing.T) {
	store := &fakeStore{err: fmt.Errorf("host db-3.local: %w", ErrStoreUnavailable)}
	_, err := NewHandler(store).GetOrder(context.Background(), validRequest)
	status := mustStatus(t, err)
	if strings.Contains(status.Message, "db-3") || strings.Contains(err.Error(), "db-3") {
		t.Fatalf("status leaks wrap context: %q", err.Error())
	}
}

func TestInvalidRequestsAreRejectedBeforeTheStore(t *testing.T) {
	cases := []struct {
		req     GetOrderRequest
		message string
	}{
		{GetOrderRequest{OrderID: "", CallerID: "user-3"}, "order_id is required"},
		{GetOrderRequest{OrderID: "   ", CallerID: "user-3"}, "order_id is required"},
		{GetOrderRequest{OrderID: "ord-7", CallerID: ""}, "caller_id is required"},
		{GetOrderRequest{OrderID: "ord-7", CallerID: " \t"}, "caller_id is required"},
	}
	for _, tc := range cases {
		store := &fakeStore{}
		_, err := NewHandler(store).GetOrder(context.Background(), tc.req)
		status := mustStatus(t, err)
		if status.Code != CodeInvalidArgument || status.Message != tc.message {
			t.Fatalf("request %+v mapped to {%v %q}, want {INVALID_ARGUMENT %q}", tc.req, status.Code, status.Message, tc.message)
		}
		if n := store.calls.Load(); n != 0 {
			t.Fatalf("store called %d times for invalid request %+v", n, tc.req)
		}
	}
}

func TestStoreErrorWinsOverReturnedOrder(t *testing.T) {
	store := &fakeStore{order: Order{ID: "ord-7", AmountCents: 1}, err: fmt.Errorf("x: %w", ErrAccessDenied)}
	resp, err := NewHandler(store).GetOrder(context.Background(), validRequest)
	status := mustStatus(t, err)
	if status.Code != CodePermissionDenied {
		t.Fatalf("code = %v, want PERMISSION_DENIED", status.Code)
	}
	if resp != (GetOrderResponse{}) {
		t.Fatalf("response must be zero on error, got %+v", resp)
	}
}
