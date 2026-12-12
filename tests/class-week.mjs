// Convert an instant to the class location's civil date before counting back to Monday.
// UTC arithmetic on that date keeps the calculation independent of the runner and DST.
export function classWeek(start, timeZone) {
  const local = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(start))
  const monday = new Date(local + 'T00:00:00Z')
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7)
  return monday.toISOString().slice(0, 10)
}
