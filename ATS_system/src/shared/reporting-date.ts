export const dayInMs = 86_400_000
const reportingCalendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Aden', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function reportingDay(value: string) {
  const parts = reportingCalendar.formatToParts(new Date(value))
  const part = (name: string) => Number(parts.find(({ type }) => type === name)?.value)
  return Date.UTC(part('year'), part('month') - 1, part('day')) / dayInMs
}
