export interface Presets {
  slots: number[]
  minutes: number
  startTime: string
  lateThresholdMinutes: number
}
export function defaultPresets(): Presets {
  return { slots: [5, 10, 15], minutes: 10, startTime: "09:00", lateThresholdMinutes: 10 }
}
export function validMinutes(n: number) {
  return Number.isInteger(n) && n > 0 && n <= 1440
}
export function validPresets(value: Presets): boolean {
  return Boolean(
    value &&
      Array.isArray(value.slots) &&
      value.slots.every(validMinutes) &&
      new Set(value.slots).size === value.slots.length &&
      value.slots.includes(value.minutes) &&
      typeof value.startTime === "string" &&
      /^([01]\d|2[0-3]):[0-5]\d$/.test(value.startTime) &&
      Number.isInteger(value.lateThresholdMinutes) &&
      value.lateThresholdMinutes >= 0 &&
      value.lateThresholdMinutes <= 1440
  )
}
export function readPresets(key: string) {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null")
    if (validPresets(data)) return data as Presets
  } catch {
    /* Storage is optional. */
  }
  return defaultPresets()
}
