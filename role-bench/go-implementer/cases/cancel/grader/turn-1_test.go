package batchrun_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	. "example.com/batchrun"
)

type valueKey struct{}

// hangGuard only bounds a broken candidate; correct code never waits on it.
const hangGuard = 10 * time.Second

type probe struct {
	mu          sync.Mutex
	started     []string
	enteredDone []string
	lostValue   []string
	inFlight    int
	maxInFlight int
	startedCh   chan string
	release     chan struct{}
	releaseOnce sync.Once
	behavior    func(ctx context.Context, item Item, release <-chan struct{}) error
}

func newProbe(behavior func(ctx context.Context, item Item, release <-chan struct{}) error) *probe {
	return &probe{startedCh: make(chan string, 64), release: make(chan struct{}), behavior: behavior}
}

func (p *probe) Process(ctx context.Context, item Item) error {
	p.mu.Lock()
	p.started = append(p.started, item.ID)
	if ctx.Err() != nil {
		p.enteredDone = append(p.enteredDone, item.ID)
	}
	if ctx.Value(valueKey{}) != "req-1" {
		p.lostValue = append(p.lostValue, item.ID)
	}
	p.inFlight++
	if p.inFlight > p.maxInFlight {
		p.maxInFlight = p.inFlight
	}
	p.mu.Unlock()
	p.startedCh <- item.ID
	err := p.behavior(ctx, item, p.release)
	p.mu.Lock()
	p.inFlight--
	p.mu.Unlock()
	return err
}

// unblock frees any stuck Process call so a failing test can still finish.
func (p *probe) unblock() {
	p.releaseOnce.Do(func() { close(p.release) })
}

type state struct {
	started     []string
	enteredDone []string
	lostValue   []string
	inFlight    int
	maxInFlight int
}

func (p *probe) state() state {
	p.mu.Lock()
	defer p.mu.Unlock()
	return state{
		started:     append([]string(nil), p.started...),
		enteredDone: append([]string(nil), p.enteredDone...),
		lostValue:   append([]string(nil), p.lostValue...),
		inFlight:    p.inFlight,
		maxInFlight: p.maxInFlight,
	}
}

func blockUntilDone(ctx context.Context, _ Item, release <-chan struct{}) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-release:
		return errors.New("released by hang guard")
	}
}

type result struct {
	report Report
	err    error
}

func startRun(ctx context.Context, items []Item, workers int, p *probe) <-chan result {
	out := make(chan result, 1)
	go func() {
		report, err := Run(ctx, items, workers, p)
		out <- result{report, err}
	}()
	return out
}

func await(t *testing.T, p *probe, out <-chan result) result {
	t.Helper()
	select {
	case r := <-out:
		return r
	case <-time.After(hangGuard):
		p.unblock()
		t.Fatal("Run did not return after its context was done")
		return result{}
	}
}

func awaitStarts(t *testing.T, p *probe, n int) {
	t.Helper()
	for range n {
		select {
		case <-p.startedCh:
		case <-time.After(hangGuard):
			p.unblock()
			t.Fatalf("expected %d Process calls to start", n)
		}
	}
}

func makeItems(ids ...string) []Item {
	items := make([]Item, len(ids))
	for i, id := range ids {
		items[i] = Item{ID: id}
	}
	return items
}

func baseCtx() context.Context {
	return context.WithValue(context.Background(), valueKey{}, "req-1")
}

func TestProcessesAllItemsAndPropagatesValues(t *testing.T) {
	p := newProbe(func(context.Context, Item, <-chan struct{}) error { return nil })
	items := makeItems("a", "b", "c", "d", "e", "f", "g")
	r := await(t, p, startRun(baseCtx(), items, 3, p))
	if r.err != nil || r.report.Done != len(items) {
		t.Fatalf("Run = (%+v, %v), want Done=%d and nil error", r.report, r.err, len(items))
	}
	s := p.state()
	if len(s.started) != len(items) {
		t.Fatalf("started %d items, want %d", len(s.started), len(items))
	}
	if s.maxInFlight > 3 {
		t.Fatalf("max concurrency %d exceeds workers 3", s.maxInFlight)
	}
	if len(s.lostValue) != 0 {
		t.Fatalf("Process context lost caller values for %v", s.lostValue)
	}
}

func TestEmptyAndInvalidInputs(t *testing.T) {
	p := newProbe(func(context.Context, Item, <-chan struct{}) error { return nil })
	if r := await(t, p, startRun(baseCtx(), nil, 2, p)); r.err != nil || r.report.Done != 0 {
		t.Fatalf("empty Run = (%+v, %v)", r.report, r.err)
	}
	for _, workers := range []int{0, -1} {
		if _, err := Run(baseCtx(), makeItems("a"), workers, p); !errors.Is(err, ErrInvalidWorkers) {
			t.Fatalf("workers=%d: error = %v, want ErrInvalidWorkers", workers, err)
		}
	}
	if s := p.state(); len(s.started) != 0 {
		t.Fatalf("Process called for empty/invalid input: %v", s.started)
	}
}

func TestAlreadyCanceledContextStartsNothing(t *testing.T) {
	ctx, cancel := context.WithCancel(baseCtx())
	cancel()
	p := newProbe(func(context.Context, Item, <-chan struct{}) error { return nil })
	r := await(t, p, startRun(ctx, makeItems("a", "b", "c"), 2, p))
	if !errors.Is(r.err, context.Canceled) || r.report.Done != 0 {
		t.Fatalf("Run = (%+v, %v), want Done=0 and context.Canceled", r.report, r.err)
	}
	if s := p.state(); len(s.started) != 0 {
		t.Fatalf("Process started after cancellation: %v", s.started)
	}
}

func TestExpiredDeadlineReportsDeadlineExceeded(t *testing.T) {
	ctx, cancel := context.WithDeadline(baseCtx(), time.Unix(0, 0))
	defer cancel()
	p := newProbe(func(context.Context, Item, <-chan struct{}) error { return nil })
	r := await(t, p, startRun(ctx, makeItems("a", "b"), 1, p))
	if !errors.Is(r.err, context.DeadlineExceeded) {
		t.Fatalf("error = %v, want context.DeadlineExceeded", r.err)
	}
	if s := p.state(); len(s.started) != 0 {
		t.Fatalf("Process started after deadline: %v", s.started)
	}
}

func TestCancelMidRunStopsDispatchAndWaitsForInFlight(t *testing.T) {
	ctx, cancel := context.WithCancel(baseCtx())
	defer cancel()
	p := newProbe(blockUntilDone)
	out := startRun(ctx, makeItems("a", "b", "c", "d", "e", "f"), 2, p)
	awaitStarts(t, p, 2)
	cancel()
	r := await(t, p, out)
	if !errors.Is(r.err, context.Canceled) {
		t.Fatalf("error = %v, want context.Canceled", r.err)
	}
	if r.report.Done != 0 {
		t.Fatalf("Done = %d, want 0", r.report.Done)
	}
	s := p.state()
	if s.inFlight != 0 {
		t.Fatalf("Run returned with %d Process calls still running", s.inFlight)
	}
	if len(s.started) != 2 || len(s.enteredDone) != 0 {
		t.Fatalf("started %v (entered with done ctx: %v); no item may start after cancellation", s.started, s.enteredDone)
	}
	if len(s.lostValue) != 0 {
		t.Fatalf("Process context lost caller values for %v", s.lostValue)
	}
}

func TestCancelCountsOnlySuccessfulItems(t *testing.T) {
	ctx, cancel := context.WithCancel(baseCtx())
	defer cancel()
	p := newProbe(func(ctx context.Context, item Item, release <-chan struct{}) error {
		if item.ID == "fast" {
			return nil
		}
		return blockUntilDone(ctx, item, release)
	})
	out := startRun(ctx, makeItems("fast", "slow", "x", "y"), 1, p)
	awaitStarts(t, p, 2)
	cancel()
	r := await(t, p, out)
	if !errors.Is(r.err, context.Canceled) || r.report.Done != 1 {
		t.Fatalf("Run = (%+v, %v), want Done=1 and context.Canceled", r.report, r.err)
	}
	if s := p.state(); len(s.started) != 2 {
		t.Fatalf("started %v, want only fast and slow", s.started)
	}
}

func TestFirstProcessErrorCancelsTheRest(t *testing.T) {
	boom := errors.New("boom")
	slowStarted := make(chan struct{})
	p := newProbe(func(ctx context.Context, item Item, release <-chan struct{}) error {
		if item.ID == "bad" {
			// Fail only once "slow" is running, so exactly two items have started.
			select {
			case <-slowStarted:
			case <-release:
			}
			return boom
		}
		if item.ID == "slow" {
			close(slowStarted)
		}
		return blockUntilDone(ctx, item, release)
	})
	out := startRun(baseCtx(), makeItems("slow", "bad", "c", "d", "e"), 2, p)
	r := await(t, p, out)
	if !errors.Is(r.err, boom) || errors.Is(r.err, context.Canceled) {
		t.Fatalf("error = %v, want exactly the first Process error", r.err)
	}
	s := p.state()
	if s.inFlight != 0 {
		t.Fatalf("Run returned with %d Process calls still running", s.inFlight)
	}
	if len(s.started) != 2 || len(s.enteredDone) != 0 {
		t.Fatalf("started %v (entered with done ctx: %v); nothing may start after the first error", s.started, s.enteredDone)
	}
	if r.report.Done != 0 {
		t.Fatalf("Done = %d, want 0", r.report.Done)
	}
}

func TestProcessErrorDoesNotCancelCallerContext(t *testing.T) {
	ctx := baseCtx()
	p := newProbe(func(context.Context, Item, <-chan struct{}) error { return errors.New("x") })
	r := await(t, p, startRun(ctx, makeItems("a"), 1, p))
	if r.err == nil || ctx.Err() != nil {
		t.Fatalf("Run error = %v, caller ctx err = %v", r.err, ctx.Err())
	}
}
