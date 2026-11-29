// Coordinate frames shared by every module adapter.
//
// The platform's common pose uses a local tangent ENU frame (x east, y north, z up, metres) with an
// optional geodetic origin. Engines that work in NED, or in geodetic coordinates, are converted in
// their adapter with the functions here so that trajectories from different modules can be compared.
//
// Attitude is roll/pitch/yaw (rad), aerospace 3-2-1 sequence, yaw measured clockwise from north
// (heading), pitch positive nose-up, roll positive right-wing-down.

export const FRAMES = Object.freeze({
  ENU: 'ENU', // local east-north-up, metres
  NED: 'NED', // local north-east-down, metres
  GEODETIC: 'WGS84', // latitude, longitude (deg), ellipsoidal height (m)
  BODY: 'BODY' // forward-right-down
});

// WGS-84
const A = 6378137.0;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const D2R = Math.PI / 180;

export function nedToEnu([n, e, d]) {
  return [e, n, -d];
}

export function enuToNed([e, n, u]) {
  return [n, e, -u];
}

export function geodeticToEcef(latDeg, lonDeg, h) {
  const lat = latDeg * D2R;
  const lon = lonDeg * D2R;
  const s = Math.sin(lat);
  const N = A / Math.sqrt(1 - E2 * s * s);
  return [(N + h) * Math.cos(lat) * Math.cos(lon), (N + h) * Math.cos(lat) * Math.sin(lon), (N * (1 - E2) + h) * s];
}

/** Geodetic point to local ENU about a geodetic origin {lat, lon, h}. */
export function geodeticToEnu(latDeg, lonDeg, h, origin) {
  const p = geodeticToEcef(latDeg, lonDeg, h);
  const o = geodeticToEcef(origin.lat, origin.lon, origin.h || 0);
  const dx = p[0] - o[0];
  const dy = p[1] - o[1];
  const dz = p[2] - o[2];
  const lat = origin.lat * D2R;
  const lon = origin.lon * D2R;
  const sl = Math.sin(lat);
  const cl = Math.cos(lat);
  const so = Math.sin(lon);
  const co = Math.cos(lon);
  return [-so * dx + co * dy, -sl * co * dx - sl * so * dy + cl * dz, cl * co * dx + cl * so * dy + sl * dz];
}

/** Local ENU back to geodetic (closed-form Bowring start, two Newton refinements: sub-millimetre below 100 km). */
export function enuToGeodetic([e, n, u], origin) {
  const lat0 = origin.lat * D2R;
  const lon0 = origin.lon * D2R;
  const sl = Math.sin(lat0);
  const cl = Math.cos(lat0);
  const so = Math.sin(lon0);
  const co = Math.cos(lon0);
  const o = geodeticToEcef(origin.lat, origin.lon, origin.h || 0);
  const x = o[0] - so * e - sl * co * n + cl * co * u;
  const y = o[1] + co * e - sl * so * n + cl * so * u;
  const z = o[2] + cl * n + sl * u;
  const lon = Math.atan2(y, x);
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - E2));
  let h = 0;
  for (let i = 0; i < 5; i += 1) {
    const s = Math.sin(lat);
    const N = A / Math.sqrt(1 - E2 * s * s);
    h = p / Math.cos(lat) - N;
    lat = Math.atan2(z, p * (1 - (E2 * N) / (N + h)));
  }
  return { lat: lat / D2R, lon: lon / D2R, h };
}

/** Heading (rad, clockwise from north) of an ENU velocity; 0 when stationary. */
export function headingOfEnuVelocity([ve, vn]) {
  if (ve === 0 && vn === 0) return 0;
  const h = Math.atan2(ve, vn);
  return h < 0 ? h + 2 * Math.PI : h;
}

/** Great-circle distance (m) on a sphere of mean Earth radius; used for mission leg lengths. */
export function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371008.8;
  const p1 = lat1 * D2R;
  const p2 = lat2 * D2R;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * D2R;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
