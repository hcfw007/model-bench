package reservation_test

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"sync"
	"testing"

	. "example.com/reservation"
)

type ctxKey struct{}

// recorder is shared by all fakes so the global call order is observable.
type recorder struct {
	mu          sync.Mutex
	calls       []string
	reserveErrs map[string]error
	releaseErrs map[string]error
	chargeErr   error
	refundErr   error
	bookErr     error
	undoCtxErrs []error
	undoValues  []any
}

func (r *recorder) log(call string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls = append(r.calls, call)
}

func (r *recorder) noteUndoCtx(ctx context.Context) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.undoCtxErrs = append(r.undoCtxErrs, ctx.Err())
	r.undoValues = append(r.undoValues, ctx.Value(ctxKey{}))
}

func (r *recorder) snapshot() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.calls...)
}

type fakeInventory struct{ r *recorder }

func (f fakeInventory) Reserve(_ context.Context, sku string, quantity int) (string, error) {
	f.r.log(fmt.Sprintf("reserve:%s", sku))
	if err := f.r.reserveErrs[sku]; err != nil {
		return "", err
	}
	return "res-" + sku, nil
}

func (f fakeInventory) Release(ctx context.Context, reservationID string) error {
	f.r.log("release:" + reservationID)
	f.r.noteUndoCtx(ctx)
	return f.r.releaseErrs[reservationID]
}

type fakePayments struct{ r *recorder }

func (f fakePayments) Charge(_ context.Context, orderID string, amountCents int64) (string, error) {
	f.r.log(fmt.Sprintf("charge:%s:%d", orderID, amountCents))
	if f.r.chargeErr != nil {
		return "", f.r.chargeErr
	}
	return "chg-" + orderID, nil
}

func (f fakePayments) Refund(ctx context.Context, chargeID string) error {
	f.r.log("refund:" + chargeID)
	f.r.noteUndoCtx(ctx)
	return f.r.refundErr
}

type fakeShipping struct{ r *recorder }

func (f fakeShipping) Book(_ context.Context, orderID string, reservationIDs []string) (string, error) {
	f.r.log(fmt.Sprintf("book:%s:%v", orderID, reservationIDs))
	if f.r.bookErr != nil {
		return "", f.r.bookErr
	}
	return "shp-" + orderID, nil
}

func newCheckout(r *recorder) *Checkout {
	return NewCheckout(fakeInventory{r}, fakePayments{r}, fakeShipping{r})
}

var sampleOrder = Order{
	ID:          "o1",
	Lines:       []Line{{SKU: "a", Quantity: 1}, {SKU: "b", Quantity: 2}, {SKU: "c", Quantity: 3}},
	AmountCents: 900,
}

func assertCalls(t *testing.T, r *recorder, want []string) {
	t.Helper()
	if got := r.snapshot(); !reflect.DeepEqual(got, want) {
		t.Fatalf("calls =\n  %v\nwant\n  %v", got, want)
	}
}

func TestSuccessDoesNotCompensate(t *testing.T) {
	r := &recorder{}
	receipt, err := newCheckout(r).Place(context.Background(), sampleOrder)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := Receipt{OrderID: "o1", ReservationIDs: []string{"res-a", "res-b", "res-c"}, ChargeID: "chg-o1", ShipmentID: "shp-o1"}
	if !reflect.DeepEqual(receipt, want) {
		t.Fatalf("receipt = %+v, want %+v", receipt, want)
	}
	assertCalls(t, r, []string{"reserve:a", "reserve:b", "reserve:c", "charge:o1:900", "book:o1:[res-a res-b res-c]"})
}

func TestReserveFailureReleasesEarlierReservationsInReverse(t *testing.T) {
	cause := errors.New("out of stock")
	r := &recorder{reserveErrs: map[string]error{"c": cause}}
	receipt, err := newCheckout(r).Place(context.Background(), sampleOrder)
	if !errors.Is(err, cause) {
		t.Fatalf("error must wrap the step failure, got %v", err)
	}
	if !reflect.DeepEqual(receipt, Receipt{}) {
		t.Fatalf("receipt must be zero on failure, got %+v", receipt)
	}
	assertCalls(t, r, []string{"reserve:a", "reserve:b", "reserve:c", "release:res-b", "release:res-a"})
}

func TestFirstReserveFailureHasNothingToUndo(t *testing.T) {
	cause := errors.New("unknown sku")
	r := &recorder{reserveErrs: map[string]error{"a": cause}}
	_, err := newCheckout(r).Place(context.Background(), sampleOrder)
	if !errors.Is(err, cause) {
		t.Fatalf("error must wrap the step failure, got %v", err)
	}
	assertCalls(t, r, []string{"reserve:a"})
}

func TestChargeFailureReleasesAllReservationsInReverse(t *testing.T) {
	cause := errors.New("card declined")
	r := &recorder{chargeErr: cause}
	_, err := newCheckout(r).Place(context.Background(), sampleOrder)
	if !errors.Is(err, cause) {
		t.Fatalf("error must wrap the step failure, got %v", err)
	}
	assertCalls(t, r, []string{"reserve:a", "reserve:b", "reserve:c", "charge:o1:900", "release:res-c", "release:res-b", "release:res-a"})
}

func TestBookFailureRefundsThenReleases(t *testing.T) {
	cause := errors.New("no carrier")
	r := &recorder{bookErr: cause}
	receipt, err := newCheckout(r).Place(context.Background(), sampleOrder)
	if !errors.Is(err, cause) {
		t.Fatalf("error must wrap the step failure, got %v", err)
	}
	if !reflect.DeepEqual(receipt, Receipt{}) {
		t.Fatalf("receipt must be zero on failure, got %+v", receipt)
	}
	assertCalls(t, r, []string{
		"reserve:a", "reserve:b", "reserve:c", "charge:o1:900", "book:o1:[res-a res-b res-c]",
		"refund:chg-o1", "release:res-c", "release:res-b", "release:res-a",
	})
}

func TestCompensationFailuresDoNotStopRemainingUndoAndAreReported(t *testing.T) {
	cause := errors.New("no carrier")
	refundErr := errors.New("refund timeout")
	releaseErr := errors.New("release conflict")
	r := &recorder{bookErr: cause, refundErr: refundErr, releaseErrs: map[string]error{"res-b": releaseErr}}
	_, err := newCheckout(r).Place(context.Background(), sampleOrder)
	for _, want := range []error{cause, refundErr, releaseErr} {
		if !errors.Is(err, want) {
			t.Fatalf("error %v must wrap %v", err, want)
		}
	}
	assertCalls(t, r, []string{
		"reserve:a", "reserve:b", "reserve:c", "charge:o1:900", "book:o1:[res-a res-b res-c]",
		"refund:chg-o1", "release:res-c", "release:res-b", "release:res-a",
	})
}

func TestCompensationSurvivesCallerCancellation(t *testing.T) {
	base := context.WithValue(context.Background(), ctxKey{}, "trace-9")
	ctx, cancel := context.WithCancel(base)
	r := &recorder{}
	r.bookErr = errors.New("caller went away")
	shipping := cancelingShipping{r: r, cancel: cancel}
	_, err := NewCheckout(fakeInventory{r}, fakePayments{r}, shipping).Place(ctx, sampleOrder)
	if err == nil {
		t.Fatal("expected an error")
	}
	if len(r.undoCtxErrs) != 4 {
		t.Fatalf("expected 4 compensation calls, got %d (%v)", len(r.undoCtxErrs), r.snapshot())
	}
	for i, ctxErr := range r.undoCtxErrs {
		if ctxErr != nil {
			t.Fatalf("compensation call %d received a canceled context: %v", i, ctxErr)
		}
		if r.undoValues[i] != "trace-9" {
			t.Fatalf("compensation call %d lost request-scoped values: %v", i, r.undoValues[i])
		}
	}
}

type cancelingShipping struct {
	r      *recorder
	cancel context.CancelFunc
}

func (s cancelingShipping) Book(ctx context.Context, orderID string, reservationIDs []string) (string, error) {
	s.r.log("book")
	s.cancel()
	return "", fmt.Errorf("%w: %w", s.r.bookErr, ctx.Err())
}

func TestInvalidOrderTouchesNothing(t *testing.T) {
	invalid := []Order{
		{ID: "", Lines: sampleOrder.Lines, AmountCents: 1},
		{ID: "o2", Lines: nil, AmountCents: 1},
		{ID: "o3", Lines: sampleOrder.Lines, AmountCents: 0},
	}
	for _, order := range invalid {
		r := &recorder{}
		_, err := newCheckout(r).Place(context.Background(), order)
		if !errors.Is(err, ErrInvalidOrder) {
			t.Fatalf("order %+v: error = %v, want ErrInvalidOrder", order, err)
		}
		assertCalls(t, r, nil)
	}
}
