package batchrun

import (
	"context"
	"errors"
	"sync"
)

// ErrInvalidWorkers is returned when the worker count is below one.
var ErrInvalidWorkers = errors.New("workers must be at least 1")

// Item is one unit of work.
type Item struct {
	ID string
}

// Processor handles a single item. It should return promptly once ctx is done.
type Processor interface {
	Process(ctx context.Context, item Item) error
}

// Report summarizes a run.
type Report struct {
	// Done counts Process calls that returned nil.
	Done int
}

// Run processes items with at most workers concurrent Process calls.
func Run(ctx context.Context, items []Item, workers int, processor Processor) (Report, error) {
	if workers < 1 {
		return Report{}, ErrInvalidWorkers
	}
	jobs := make(chan Item)
	var (
		mu       sync.Mutex
		done     int
		firstErr error
		wg       sync.WaitGroup
	)
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for item := range jobs {
				err := processor.Process(context.Background(), item)
				mu.Lock()
				if err == nil {
					done++
				} else if firstErr == nil {
					firstErr = err
				}
				mu.Unlock()
			}
		}()
	}
	for _, item := range items {
		jobs <- item
	}
	close(jobs)
	wg.Wait()
	return Report{Done: done}, firstErr
}
