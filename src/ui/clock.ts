/** Time of day from a fractional day, with a sun or moon: "☀ 14:20". */
export function formatTime(day: number): string {
  const minutes = Math.floor((day - Math.floor(day)) * 1440 + 1e-6) % 1440;
  const h = Math.floor(minutes / 60);
  const icon = h >= 6 && h < 21 ? "☀" : "☾";
  return `${icon} ${String(h).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}
