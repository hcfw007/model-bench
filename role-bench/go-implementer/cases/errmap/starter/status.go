package orderapi

import "fmt"

// Code is the public result code returned to API callers.
type Code int

const (
	CodeOK Code = iota
	CodeInvalidArgument
	CodeNotFound
	CodePermissionDenied
	CodeUnavailable
	CodeCanceled
	CodeDeadlineExceeded
	CodeInternal
)

func (c Code) String() string {
	switch c {
	case CodeOK:
		return "OK"
	case CodeInvalidArgument:
		return "INVALID_ARGUMENT"
	case CodeNotFound:
		return "NOT_FOUND"
	case CodePermissionDenied:
		return "PERMISSION_DENIED"
	case CodeUnavailable:
		return "UNAVAILABLE"
	case CodeCanceled:
		return "CANCELED"
	case CodeDeadlineExceeded:
		return "DEADLINE_EXCEEDED"
	case CodeInternal:
		return "INTERNAL"
	default:
		return fmt.Sprintf("Code(%d)", int(c))
	}
}

// Status is the only error type the API entry point may return to callers.
type Status struct {
	Code    Code
	Message string
}

func (s *Status) Error() string {
	return s.Code.String() + ": " + s.Message
}
