const dayMs = 86_400_000;

export function localDay(now: Date, zone = 'UTC') {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(now);
    const get = (type: string) => parts.find(part => part.type === type)?.value;
    return [get('year'), get('month'), get('day')].join('-');
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function addDays(day: string, count: number) {
  return new Date(Date.parse(day) + dayMs * count).toISOString().slice(0, 10);
}

export function nextReview(day: string, correct: boolean, stage: number, anchor: string) {
  if (!correct) return { stage: 0, due: addDays(day, 1), anchor: day };
  if (stage === 2) return { stage: 3, due: null, anchor };
  if (stage === 1) {
    const daySeven = addDays(anchor, 7);
    const tomorrow = addDays(day, 1);
    return { stage: 2, due: daySeven > tomorrow ? daySeven : tomorrow, anchor };
  }
  return { stage: 1, due: addDays(day, 3), anchor: day };
}
