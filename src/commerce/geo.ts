export const CITY_CENTRES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Pune: { lat: 18.5204, lng: 73.8567 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
};
export const CITIES = Object.keys(CITY_CENTRES);

export function normalizeCity(input: string): string | undefined {
  const s = input.trim().toLowerCase();
  if (s === "bangalore") return "Bengaluru";
  if (s === "bombay") return "Mumbai";
  if (s === "new delhi") return "Delhi";
  return CITIES.find((c) => c.toLowerCase() === s);
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** Road distance ≈ 1.3 × straight line, riders average 25 km/h. */
export const travelMinutes = (km: number) => Math.ceil(((km * 1.3) / 25) * 60);
