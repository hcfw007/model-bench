// Excerpt of src/checkout/delivery-window.ts
export function formatWindowEnd(end: Date): string {
  return end.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

export function cutoffDay(orderedAt: Date): string {
  const day = new Date(orderedAt);
  if (day.getHours() >= 18) day.setDate(day.getDate() + 1);
  return day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}
