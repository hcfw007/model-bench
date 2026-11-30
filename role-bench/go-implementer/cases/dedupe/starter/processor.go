package dedupe

import (
	"context"
	"errors"
	"fmt"
	"sync"
)

// ErrEmptyID is returned for events without an ID.
var ErrEmptyID = errors.New("event id is empty")

// Event is one delivery from an at-least-once queue; redeliveries reuse ID.
type Event struct {
	ID      string
	Payload string
}

// Applier performs the side effect of an event. It is not idempotent.
type Applier interface {
	Apply(ctx context.Context, event Event) error
}

// Outcome tells the caller what Handle did with an event.
type Outcome int

const (
	// OutcomeNone is returned together with a non-nil error.
	OutcomeNone Outcome = iota
	// OutcomeApplied means this call performed the successful Apply.
	OutcomeApplied
	// OutcomeDuplicate means another call already applied the event.
	OutcomeDuplicate
)

// Processor applies each event ID at most once.
type Processor struct {
	applier Applier
	mu      sync.Mutex
	applied map[string]bool
}

// NewProcessor builds a Processor around applier.
func NewProcessor(applier Applier) *Processor {
	return &Processor{applier: applier, applied: make(map[string]bool)}
}

// Handle applies event unless an event with the same ID was already applied.
func (p *Processor) Handle(ctx context.Context, event Event) (Outcome, error) {
	if event.ID == "" {
		return OutcomeNone, ErrEmptyID
	}
	p.mu.Lock()
	done := p.applied[event.ID]
	p.mu.Unlock()
	if done {
		return OutcomeDuplicate, nil
	}
	if err := p.applier.Apply(ctx, event); err != nil {
		return OutcomeNone, fmt.Errorf("apply %s: %w", event.ID, err)
	}
	p.mu.Lock()
	p.applied[event.ID] = true
	p.mu.Unlock()
	return OutcomeApplied, nil
}

// Applied reports whether an event with id has been applied successfully.
func (p *Processor) Applied(id string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.applied[id]
}
