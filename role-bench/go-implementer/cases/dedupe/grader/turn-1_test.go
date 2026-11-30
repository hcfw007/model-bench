package dedupe_test

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	. "example.com/dedupe"
)

type traceKey struct{}

// hangGuard only bounds a broken candidate; correct code never waits on it.
const hangGuard = 10 * time.Second

// gate blocks one Apply call for an ID until the test releases it.
type gate struct {
	started  chan struct{}
	release  chan error
	finished atomic.Bool
}

func newGate() *gate {
	return &gate{started: make(chan struct{}, 8), release: make(chan error, 8)}
}

type fakeApplier struct {
	mu     sync.Mutex
	calls  map[string]int
	traces []any
	gates  map[string]*gate
}

func newApplier() *fakeApplier {
	return &fakeApplier{calls: make(map[string]int), gates: make(map[string]*gate)}
}

func (a *fakeApplier) gateFor(id string) *gate {
	g := newGate()
	a.mu.Lock()
	a.gates[id] = g
	a.mu.Unlock()
	return g
}

func (a *fakeApplier) Apply(ctx context.Context, event Event) error {
	a.mu.Lock()
	a.calls[event.ID]++
	a.traces = append(a.traces, ctx.Value(traceKey{}))
	g := a.gates[event.ID]
	a.mu.Unlock()
	if g == nil {
		return nil
	}
	g.started <- struct{}{}
	err := <-g.release
	g.finished.Store(true)
	return err
}

func (a *fakeApplier) count(id string) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.calls[id]
}

// hookCtx signals the first time anyone asks for its Done channel, which is
// how a caller that waits on its context becomes observable without sleeping.
type hookCtx struct {
	context.Context
	once   sync.Once
	called chan struct{}
}

func newHookCtx(parent context.Context) *hookCtx {
	return &hookCtx{Context: parent, called: make(chan struct{})}
}

func (c *hookCtx) Done() <-chan struct{} {
	c.once.Do(func() { close(c.called) })
	return c.Context.Done()
}

type result struct {
	outcome Outcome
	err     error
}

func handleAsync(p *Processor, ctx context.Context, event Event) <-chan result {
	out := make(chan result, 1)
	go func() {
		outcome, err := p.Handle(ctx, event)
		out <- result{outcome, err}
	}()
	return out
}

func waitStarted(t *testing.T, g *gate) {
	t.Helper()
	select {
	case <-g.started:
	case <-time.After(hangGuard):
		t.Fatal("Apply was not called")
	}
}

func receive(t *testing.T, out <-chan result, what string) result {
	t.Helper()
	select {
	case r := <-out:
		return r
	case <-time.After(hangGuard):
		t.Fatalf("%s did not return", what)
		return result{}
	}
}

// waitForWaiter returns once the duplicate is waiting on its context; it fails
// if the duplicate returns while the first Apply is still running.
func waitForWaiter(t *testing.T, ctx *hookCtx, out <-chan result) {
	t.Helper()
	select {
	case <-ctx.called:
	case r := <-out:
		t.Fatalf("duplicate returned %+v while the first Apply was still running", r)
	case <-time.After(hangGuard):
		t.Fatal("duplicate did not wait on its context while the first Apply was running")
	}
}

func event(id string) Event { return Event{ID: id, Payload: "p-" + id} }

func TestSequentialDuplicateIsNotReapplied(t *testing.T) {
	a := newApplier()
	p := NewProcessor(a)
	if o, err := p.Handle(context.Background(), event("e1")); o != OutcomeApplied || err != nil {
		t.Fatalf("first Handle = (%v, %v), want (Applied, nil)", o, err)
	}
	if o, err := p.Handle(context.Background(), event("e1")); o != OutcomeDuplicate || err != nil {
		t.Fatalf("second Handle = (%v, %v), want (Duplicate, nil)", o, err)
	}
	if n := a.count("e1"); n != 1 || !p.Applied("e1") {
		t.Fatalf("Apply calls = %d, Applied = %v", n, p.Applied("e1"))
	}
}

func TestEmptyIDIsRejected(t *testing.T) {
	a := newApplier()
	p := NewProcessor(a)
	if o, err := p.Handle(context.Background(), Event{}); o != OutcomeNone || !errors.Is(err, ErrEmptyID) {
		t.Fatalf("Handle = (%v, %v), want (None, ErrEmptyID)", o, err)
	}
	if n := a.count(""); n != 0 {
		t.Fatalf("Apply called %d times for empty id", n)
	}
}

func TestConcurrentDuplicatesApplyExactlyOnce(t *testing.T) {
	const callers = 32
	a := newApplier()
	p := NewProcessor(a)
	start := make(chan struct{})
	results := make(chan result, callers)
	var wg sync.WaitGroup
	for range callers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			o, err := p.Handle(context.Background(), event("e1"))
			results <- result{o, err}
		}()
	}
	close(start)
	wg.Wait()
	close(results)
	applied, duplicate := 0, 0
	for r := range results {
		switch {
		case r.err != nil:
			t.Fatalf("unexpected error: %v", r.err)
		case r.outcome == OutcomeApplied:
			applied++
		case r.outcome == OutcomeDuplicate:
			duplicate++
		}
	}
	if applied != 1 || duplicate != callers-1 || a.count("e1") != 1 {
		t.Fatalf("applied=%d duplicate=%d Apply calls=%d", applied, duplicate, a.count("e1"))
	}
}

func TestDuplicateWaitsForInFlightApply(t *testing.T) {
	a := newApplier()
	g := a.gateFor("e1")
	p := NewProcessor(a)
	leaderCtx := context.WithValue(context.Background(), traceKey{}, "leader")
	leader := handleAsync(p, leaderCtx, event("e1"))
	waitStarted(t, g)

	waiterCtx := newHookCtx(context.WithValue(context.Background(), traceKey{}, "waiter"))
	waiter := handleAsync(p, waiterCtx, event("e1"))
	waitForWaiter(t, waiterCtx, waiter)
	if p.Applied("e1") {
		t.Fatal("Applied must be false while Apply is running")
	}

	g.release <- nil
	if r := receive(t, leader, "leader"); r.outcome != OutcomeApplied || r.err != nil {
		t.Fatalf("leader = %+v, want Applied", r)
	}
	r := receive(t, waiter, "waiter")
	if !g.finished.Load() || r.outcome != OutcomeDuplicate || r.err != nil {
		t.Fatalf("waiter = %+v (apply finished: %v), want Duplicate after Apply", r, g.finished.Load())
	}
	if a.count("e1") != 1 || !p.Applied("e1") {
		t.Fatalf("Apply calls = %d, Applied = %v", a.count("e1"), p.Applied("e1"))
	}
	if len(a.traces) != 1 || a.traces[0] != "leader" {
		t.Fatalf("Apply must receive the leader's context, got %v", a.traces)
	}
}

func TestFailedApplyIsSharedAndThenRetried(t *testing.T) {
	cause := errors.New("downstream rejected")
	a := newApplier()
	g := a.gateFor("e1")
	p := NewProcessor(a)
	leader := handleAsync(p, context.Background(), event("e1"))
	waitStarted(t, g)
	waiterCtx := newHookCtx(context.Background())
	waiter := handleAsync(p, waiterCtx, event("e1"))
	waitForWaiter(t, waiterCtx, waiter)

	g.release <- cause
	for name, out := range map[string]<-chan result{"leader": leader, "waiter": waiter} {
		r := receive(t, out, name)
		if r.outcome != OutcomeNone || !errors.Is(r.err, cause) {
			t.Fatalf("%s = %+v, want (None, error wrapping cause)", name, r)
		}
	}
	if p.Applied("e1") || a.count("e1") != 1 {
		t.Fatalf("after failure: Applied=%v Apply calls=%d", p.Applied("e1"), a.count("e1"))
	}

	g.release <- nil
	if o, err := p.Handle(context.Background(), event("e1")); o != OutcomeApplied || err != nil {
		t.Fatalf("retry = (%v, %v), want (Applied, nil)", o, err)
	}
	if o, err := p.Handle(context.Background(), event("e1")); o != OutcomeDuplicate || err != nil {
		t.Fatalf("after retry = (%v, %v), want (Duplicate, nil)", o, err)
	}
	if a.count("e1") != 2 || !p.Applied("e1") {
		t.Fatalf("Apply calls = %d, Applied = %v", a.count("e1"), p.Applied("e1"))
	}
}

func TestCanceledWaiterReturnsWithoutDisturbingLeader(t *testing.T) {
	a := newApplier()
	g := a.gateFor("e1")
	p := NewProcessor(a)
	leader := handleAsync(p, context.Background(), event("e1"))
	waitStarted(t, g)

	precanceled, cancelNow := context.WithCancel(context.Background())
	cancelNow()
	if r := receive(t, handleAsync(p, precanceled, event("e1")), "pre-canceled waiter"); r.outcome != OutcomeNone || !errors.Is(r.err, context.Canceled) {
		t.Fatalf("pre-canceled waiter = %+v, want (None, context.Canceled)", r)
	}

	base, cancel := context.WithCancel(context.Background())
	defer cancel()
	waiterCtx := newHookCtx(base)
	waiter := handleAsync(p, waiterCtx, event("e1"))
	waitForWaiter(t, waiterCtx, waiter)
	cancel()
	if r := receive(t, waiter, "canceled waiter"); r.outcome != OutcomeNone || !errors.Is(r.err, context.Canceled) {
		t.Fatalf("canceled waiter = %+v, want (None, context.Canceled)", r)
	}
	if g.finished.Load() || a.count("e1") != 1 {
		t.Fatalf("waiter cancellation affected the leader: finished=%v calls=%d", g.finished.Load(), a.count("e1"))
	}

	g.release <- nil
	if r := receive(t, leader, "leader"); r.outcome != OutcomeApplied || r.err != nil {
		t.Fatalf("leader = %+v, want Applied", r)
	}
	if !p.Applied("e1") || a.count("e1") != 1 {
		t.Fatalf("Applied=%v Apply calls=%d", p.Applied("e1"), a.count("e1"))
	}
}

func TestDifferentIDsDoNotBlockEachOther(t *testing.T) {
	a := newApplier()
	g1 := a.gateFor("e1")
	g2 := a.gateFor("e2")
	p := NewProcessor(a)
	first := handleAsync(p, context.Background(), event("e1"))
	waitStarted(t, g1)
	second := handleAsync(p, context.Background(), event("e2"))
	waitStarted(t, g2)

	g2.release <- nil
	if r := receive(t, second, "e2"); r.outcome != OutcomeApplied || r.err != nil {
		t.Fatalf("e2 = %+v, want Applied", r)
	}
	if o, err := p.Handle(context.Background(), event("e3")); o != OutcomeApplied || err != nil {
		t.Fatalf("e3 = (%v, %v), want Applied while e1 is in flight", o, err)
	}
	if g1.finished.Load() {
		t.Fatal("e1 finished before it was released")
	}
	g1.release <- nil
	if r := receive(t, first, "e1"); r.outcome != OutcomeApplied || r.err != nil {
		t.Fatalf("e1 = %+v, want Applied", r)
	}
}
