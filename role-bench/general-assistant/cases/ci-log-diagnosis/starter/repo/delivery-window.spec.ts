// Excerpt of src/checkout/delivery-window.spec.ts
// Fixtures are UTC instants; the shop operates in UTC and expectations assume a UTC process.
const orderedAt = new Date('2026-12-01T05:30:00Z'); // Tue 1 Dec 05:30 UTC
const windowEnd = new Date('2026-12-02T18:00:00Z');
