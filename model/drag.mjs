function minJerk (t) {
  if (t <= 0) return 0
  if (t >= 1) return 1
  return t * t * t * (10 - 15 * t + 6 * t * t)
}

function randomBetween (min, max, random) {
  return min + random() * (max - min)
}

export function distanceFromTarget (target, { center = false, sliceWidth = 0, origin = 0 } = {}) {
  if (!Array.isArray(target) || target.length < 2) throw new TypeError('target 至少需要两个坐标')
  const x = center ? target[0] - sliceWidth / 2 : target[0]
  return x - origin
}

export function projectPoints (points, { origin } = {}) {
  const xs = points.map(p => (Array.isArray(p) ? p[0] : p.x))
  if (origin === undefined) origin = xs[0]
  return xs.map(v => v - origin)
}

export function fromGeepassTracks (tracks, {
  distance,
  startX = 0,
  y = 0,
  duration,
  random = Math.random
} = {}) {
  if (!Array.isArray(tracks) || tracks.length < 2) throw new TypeError('tracks 至少需要两个点')

  const xs = projectPoints(tracks)
  const span = xs[xs.length - 1]
  const scale = distance !== undefined && span !== 0 ? distance / span : 1
  const dur = duration ?? Math.round(600 + random() * 550)
  const n = xs.length
  const track = []

  let lastX = startX
  let t = 0
  for (let i = 0; i < n; i++) {
    let x = startX + xs[i] * scale
    if (x < lastX) x = lastX
    lastX = x
    track.push({ x, y, t })
    if (i < n - 1) t += (dur / (n - 1)) * randomBetween(0.6, 1.4, random)
  }

  if (distance !== undefined) track[track.length - 1].x = startX + distance
  return track
}

export function buildLocalTrack (distance, {
  startX = 0,
  y = 0,
  duration,
  points,
  jitter = 0.45,
  hold,
  overshoot = 'auto',
  dwell = 0.05,
  random = Math.random
} = {}) {
  if (!Number.isFinite(distance)) throw new TypeError('distance 需要是有限数值')

  const rand = (min, max) => randomBetween(min, max, random)
  const dur = duration ?? Math.round(600 + random() * 550)
  const totalPoints = Math.round(points ?? 45 + random() * 25)
  const steps = Math.max(1, totalPoints - 1)
  const startHold = hold ?? Math.round(60 + random() * 90)

  let over = 0
  if (overshoot === 'auto') over = random() < 0.35 ? rand(1.2, 4.5) : 0
  else if (overshoot === true) over = rand(1.2, 4.5)
  else if (Number.isFinite(overshoot)) over = Math.max(0, overshoot)

  const mainRatio = rand(0.80, 0.90)
  const peak = distance + over
  const drift = jitter * 2 * (random() - 0.5)

  const position = p => {
    if (p >= 1) return distance
    if (p <= mainRatio) return peak * minJerk(p / mainRatio)
    const q = (p - mainRatio) / (1 - mainRatio)
    return peak + (distance - peak) * minJerk(q)
  }

  const track = [{ x: startX, y, t: startHold }]
  let t = startHold

  for (let i = 1; i <= steps; i++) {
    const p = i / steps
    t += (dur / steps) * rand(0.7, 1.3)
    if (i > steps * 0.4 && i < steps && random() < dwell) t += rand(25, 70)

    let x = startX + position(p)
    if (i < steps) {
      x += drift * Math.sin(Math.PI * p) + rand(-jitter, jitter)
      if (x < startX) x = startX
    } else {
      x = startX + distance
    }
    track.push({ x, y, t })
  }

  return track
}

export function toPairs (track) {
  return track.map(p => [p.x, p.y])
}

export async function * playback (track, {
  speed = 1,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
  let prev = 0
  for (const point of track) {
    const delta = (point.t - prev) / speed
    if (delta > 0) await sleep(delta)
    prev = point.t
    yield point
  }
}

export async function applyDrag (track, {
  press,
  move,
  release,
  speed = 1,
  sleep
} = {}) {
  if (!track.length) return
  const first = track[0]
  await press?.(first.x, first.y)

  let skipped = 0
  for await (const point of playback(track, { speed, sleep })) {
    if (!skipped) {
      skipped = 1
      continue
    }
    await move?.(point.x, point.y, point.t)
  }

  const last = track[track.length - 1]
  await release?.(last.x, last.y)
}

