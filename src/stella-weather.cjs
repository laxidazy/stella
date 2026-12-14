const CONDITIONS = {
  0: 'clear',
  1: 'mainly clear',
  2: 'partly cloudy',
  3: 'overcast',
  45: 'fog',
  48: 'freezing fog',
  51: 'light drizzle',
  53: 'drizzle',
  55: 'heavy drizzle',
  56: 'freezing drizzle',
  57: 'heavy freezing drizzle',
  61: 'light rain',
  63: 'rain',
  65: 'heavy rain',
  66: 'freezing rain',
  67: 'heavy freezing rain',
  71: 'light snow',
  73: 'snow',
  75: 'heavy snow',
  77: 'snow grains',
  80: 'light rain showers',
  81: 'rain showers',
  82: 'heavy rain showers',
  85: 'snow showers',
  86: 'heavy snow showers',
  95: 'thunderstorms',
  96: 'thunderstorms with hail',
  99: 'severe thunderstorms with hail',
};
async function readWeather(
  location,
  { signal, fetcher = fetch, now = Date.now, celsius = false } = {},
) {
  if (typeof location !== 'string' || !location.trim() || location.length > 120)
    throw Error('Please name a city and state or country for the weather.');
  const get = async (url) => {
    const r = await fetcher(url, {
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    });
    if (!r.ok) throw Error('The weather service is unavailable (HTTP ' + r.status + ').');
    const data = await r.json();
    if (data.error) throw Error('The weather service could not process that location.');
    return data;
  };
  const parts = location
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const geo = new URL('https://geocoding-api.open-meteo.com/v1/search');
  geo.search = new URLSearchParams({ name: parts[0], count: '20', language: 'en', format: 'json' });
  const places = (await get(geo)).results || [];
  if (!places.length)
    throw Error('I couldn’t find that city. Please include its state or country.');
  const normalize = (s) =>
    String(s)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  const exact = places.filter((p) => normalize(p.name) === normalize(location.split(',')[0]));
  let candidates = exact.length ? exact : places;
  if (parts.length > 1)
    candidates = candidates.filter((p) =>
      parts
        .slice(1)
        .every((part) =>
          [p.admin1, p.admin2, p.country, p.country_code].some(
            (value) => normalize(value) === normalize(part),
          ),
        ),
    );
  if (!candidates.length)
    throw Error(
      'I couldn’t match that city with the supplied state or country. Please use the full state or country name.',
    );
  const unique = [
    ...new Map(candidates.map((p) => [[p.name, p.admin1, p.country_code].join('|'), p])).values(),
  ];
  if (unique.length !== 1)
    throw Error(
      'Which location do you mean: ' +
        unique
          .slice(0, 3)
          .map((p) => [p.name, p.admin1, p.country].filter(Boolean).join(', '))
          .join('; ') +
        '?',
    );
  const place = unique[0];
  if (!Number.isFinite(place.latitude) || !Number.isFinite(place.longitude))
    throw Error('The weather location could not be verified.');
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.search = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m',
    hourly: 'temperature_2m,precipitation_probability,weather_code',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    temperature_unit: celsius ? 'celsius' : 'fahrenheit',
    wind_speed_unit: 'mph',
    timezone: 'auto',
    forecast_days: '7',
  });
  const data = await get(url),
    c = data.current,
    d = data.daily,
    h = data.hourly;
  if (
    !c ||
    !Number.isFinite(c.temperature_2m) ||
    !Number.isFinite(data.utc_offset_seconds) ||
    !d?.time?.length
  )
    throw Error('The weather service returned incomplete data.');
  const asOf = Date.parse(c.time + 'Z') - data.utc_offset_seconds * 1000;
  if (!Number.isFinite(asOf) || Math.abs(now() - asOf) > 3 * 60 * 60 * 1000)
    throw Error('The weather reading is out of date. Please try again later.');
  return {
    location: [place.name, place.admin1, place.country].filter(Boolean).join(', '),
    timeZone: data.timezone,
    checkedAt: now(),
    asOf: c.time,
    units: data.current_units,
    current: {
      temperature: c.temperature_2m,
      feelsLike: c.apparent_temperature,
      condition: CONDITIONS[c.weather_code] || 'condition unavailable',
      windMph: c.wind_speed_10m,
    },
    daily: d.time.map((date, i) => ({
      date,
      condition: CONDITIONS[d.weather_code[i]] || 'condition unavailable',
      high: d.temperature_2m_max[i],
      low: d.temperature_2m_min[i],
      rainChancePercent: d.precipitation_probability_max[i],
    })),
    hourly:
      h?.time?.map((time, i) => ({
        time,
        temperature: h.temperature_2m[i],
        rainChancePercent: h.precipitation_probability[i],
        condition: CONDITIONS[h.weather_code[i]] || 'condition unavailable',
      })) || [],
    source: { url: url.href, title: 'Open-Meteo forecast · ' + place.name },
    geocoding: { url: geo.href, title: 'Open-Meteo / GeoNames location lookup' },
  };
}
module.exports = { readWeather };
