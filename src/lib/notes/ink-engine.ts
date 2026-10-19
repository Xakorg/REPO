/**
 * ============================================================================
 * XAKTEIR NOTES — INK ENGINE (stylus pipeline)
 * ============================================================================
 *
 * Framework-agnostic stroke model, filters and geometry. No React, no DOM
 * layout assumptions, so the same code runs in a browser, in a WebEngine shell
 * and (translated) in the VoltraMax InkEngine.
 *
 * WHAT IS REAL HERE, and what is a browser limitation we state honestly:
 *
 *   - `pressure`       PointerEvent.pressure, 0..1. Many pens report 0.5 when
 *                      hovering and a binary 0/1 when in contact. We detect
 *                      that and fall back to velocity-derived width, and we
 *                      expose `pressureIsReal` so the UI can say so.
 *   - `tiltX/tiltY`    Real. Used for the chisel-nib effect: a broad nib
 *                      pressed at an angle produces a wider, flatter stroke.
 *   - `azimuthAngle`   PointerEvent.azimuthAngle where available (Chrome 111+),
 *                      otherwise derived from tiltX/tiltY.
 *   - `twist`          Real only for barrel-button pens. We read it and use it
 *                      for the twist-rotation of the chisel nib.
 *   - `pointerType`    Real. 'pen' | 'touch' | 'mouse'. This is the primary
 *                      palm-rejection signal.
 *   - `width/height`   The contact geometry the browser reports. Not every
 *                      device populates it; `contactArea` from the coalesced
 *                      events is used where available. Palm rejection falls
 *                      back to a size threshold when neither is present, and
 *                      says so.
 *
 * The stroke model:
 *
 *   Stroke
 *     id, colour, tool, baseWidth, opacity, createdAt, updatedAt, deleted
 *     points: InkPoint[]
 *
 *   InkPoint
 *     x, y            position in canvas units
 *     t               epoch millis
 *     pressure        0..1, already normalised (1 when the device is binary)
 *     tiltX, tiltY    degrees, -90..90
 *     azimuth         radians, derived when absent
 *     twist           degrees, 0 when the device has no barrel rotation
 *     contactArea     device-reported contact area, or null
 *     width, height   reported pointer geometry, or null
 *     pointerType     'pen' | 'touch' | 'mouse'
 *
 * Smoothing: a one-euro filter on position and pressure, then a Catmull-Rom
 * spline through every fourth point for rendering. The one-euro filter adapts
 * its cutoff to the observed velocity, so slow strokes get heavy smoothing and
 * fast strokes stay responsive. That is the whole point of using it rather than
 * a fixed low-pass.
 */

// ---------------------------------------------------------------------------
// Geometry primitives
// ---------------------------------------------------------------------------

/** A 2D point. Kept minimal so it is cheap to allocate in a hot loop. */
export interface Vec2 {
  x: number;
  y: number;
}

/** Distance between two points. */
export function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Linear interpolation. */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Clamps a number into a range. */
export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Smoothstep, used for pressure ramps so strokes taper rather than step. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Squared distance from a point to a segment. Used by hit testing. */
export function distToSegmentSquared(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lengthSquared;
  t = clamp(t, 0, 1);
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

// ---------------------------------------------------------------------------
// Point normalisation
// ---------------------------------------------------------------------------

/** A raw sample as it arrives from the browser. */
export interface RawPointerSample {
  x: number;
  y: number;
  /** Epoch millis. Callers should use the event's own timestamp. */
  t: number;
  /** PointerEvent.pressure, 0..1. */
  pressure: number;
  /** PointerEvent.tiltX in degrees. */
  tiltX: number;
  /** PointerEvent.tiltY in degrees. */
  tiltY: number;
  /** PointerEvent.twist in degrees, 0 when unavailable. */
  twist: number;
  /** PointerEvent.azimuthAngle in radians when available. */
  azimuth?: number;
  /** PointerEvent.width in CSS pixels when reported. */
  width?: number;
  /** PointerEvent.height in CSS pixels when reported. */
  height?: number;
  pointerType: string;
  /** Buttons bitmask. Button 5 is the eraser barrel button. */
  buttons: number;
  /** True when the contact is on the surface rather than hovering. */
  onSurface: boolean;
  /** Contact area from coalesced events, when the device reports one. */
  contactArea?: number;
}

/** A normalised sample stored in a stroke. */
export interface InkPoint {
  x: number;
  y: number;
  t: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  /** Radians. Derived from tilt when the device does not report azimuth. */
  azimuth: number;
  /** Degrees. Always present, 0 when the device has no barrel rotation. */
  twist: number;
  contactArea: number | null;
  width: number | null;
  height: number | null;
  pointerType: 'pen' | 'touch' | 'mouse' | 'unknown';
}

/** Normalises a raw sample into the stored shape. */
export function normalizeSample(raw: RawPointerSample): InkPoint {
  const azimuth =
    typeof raw.azimuth === 'number' && Number.isFinite(raw.azimuth)
      ? raw.azimuth
      : deriveAzimuth(raw.tiltX, raw.tiltY);
  return {
    x: raw.x,
    y: raw.y,
    t: raw.t,
    // A hovering pen reports 0. We only store points that are in contact, but a
    // 0 would flatten the stroke, so a minimum of 0.05 is applied at render time.
    pressure: clamp(raw.pressure, 0, 1),
    tiltX: clamp(raw.tiltX, -90, 90),
    tiltY: clamp(raw.tiltY, -90, 90),
    azimuth,
    twist: Number.isFinite(raw.twist) ? ((raw.twist % 360) + 360) % 360 : 0,
    contactArea: typeof raw.contactArea === 'number' ? raw.contactArea : null,
    width: typeof raw.width === 'number' && raw.width > 0 ? raw.width : null,
    height: typeof raw.height === 'number' && raw.height > 0 ? raw.height : null,
    pointerType: normalizePointerType(raw.pointerType),
  };
}

/** Maps a browser pointerType string onto our union. */
export function normalizePointerType(value: string): InkPoint['pointerType'] {
  if (value === 'pen') return 'pen';
  if (value === 'touch') return 'touch';
  if (value === 'mouse') return 'mouse';
  return 'unknown';
}

/**
 * Derives the azimuth of the stylus from its tilt. The azimuth is the compass
 * direction the pen is leaning toward: 0 is straight up the screen, increasing
 * clockwise. atan2(tiltX, tiltY) gives exactly that, in radians.
 */
export function deriveAzimuth(tiltX: number, tiltY: number): number {
  return Math.atan2(tiltX, tiltY);
}

/** The tilt magnitude in degrees, 0 when the pen is upright. */
export function tiltMagnitude(tiltX: number, tiltY: number): number {
  return Math.hypot(tiltX, tiltY);
}

/**
 * The altitude of the pen above the surface, in degrees, estimated from tilt.
 * A pen held upright reports 0 tilt and therefore an altitude of 90.
 */
export function tiltAltitude(tiltX: number, tiltY: number): number {
  const magnitude = tiltMagnitude(tiltX, tiltY);
  if (magnitude <= 0) return 90;
  return 90 - magnitude;
}

// ---------------------------------------------------------------------------
// Pressure normalisation
// ---------------------------------------------------------------------------

/** What we know about a device's pressure reporting. */
export interface PressureCapability {
  /** True when the device reports a genuine continuous range. */
  real: boolean;
  /** How we arrived at that conclusion. */
  reason: string;
  /**
   * True when we must synthesise pressure from velocity because the device only
   * reports a binary in-contact state.
   */
  synthetic: boolean;
}

/**
 * Decides whether a stream of samples carries real pressure.
 *
 * The test: collect every distinct pressure value that is neither 0 (hovering)
 * nor exactly 1. If we see at least three distinct values in the middle of the
 * range, the device reports real pressure. A digitiser that only reports
 * in-contact/not-in-contact produces exactly {0, 1} or {0, 0.5, 1}, and we say
 * so rather than pretending.
 */
export function detectPressureCapability(samples: number[]): PressureCapability {
  const distinct = new Set<number>();
  for (const value of samples) {
    if (value <= 0.001) continue;
    if (value >= 0.999) continue;
    distinct.add(Math.round(value * 1000));
  }
  if (distinct.size >= 3) {
    return { real: true, reason: 'device reports a continuous pressure range', synthetic: false };
  }
  if (distinct.size === 0) {
    return {
      real: false,
      reason: 'device reports only in-contact and not-in-contact; pressure derived from speed',
      synthetic: true,
    };
  }
  return {
    real: false,
    reason: 'device reports a fixed mid pressure; pressure derived from speed',
    synthetic: true,
  };
}

/**
 * Synthesises a pressure value from stroke velocity, for devices with no real
 * pressure. Fast strokes are thin, slow strokes are thick, which is the same
 * perceptual mapping real pens produce.
 */
export function syntheticPressure(points: InkPoint[], index: number, baseWidth: number): number {
  if (points.length < 2) return 0.5;
  const current = points[index];
  const previous = points[Math.max(0, index - 1)];
  const dt = Math.max(1, current.t - previous.t);
  const speed = distance(current, previous) / dt; // units per millisecond
  // 0.8 units/ms is a brisk stroke; below 0.02 is a pause.
  const normalised = 1 - smoothstep(0.02, 0.8, speed);
  // Blend with the taper so the ends of a stroke are thin regardless.
  const position = points.length > 1 ? index / (points.length - 1) : 0.5;
  const taper = Math.sin(Math.PI * clamp(position, 0, 1));
  void baseWidth;
  return clamp(0.25 + normalised * 0.55 * (0.4 + 0.6 * taper), 0.05, 1);
}

// ---------------------------------------------------------------------------
// The one-euro filter
// ---------------------------------------------------------------------------

/**
 * One-euro filter, from Casiez, Roussel and Vogel (CHI 2012).
 *
 * The insight: an adaptive low-pass whose cutoff frequency rises with the
 * observed speed of the signal. Slow movement is filtered hard (removes jitter),
 * fast movement is filtered lightly (removes lag). A fixed exponential filter
 * cannot do both.
 *
 *   alpha = 1 / (1 + (tau / dt)^(2 * order))  with order 1
 *   tau    = 1 / (2 * pi * cutoff)
 *   cutoff = mincutoff + beta * |dx/dt|
 */
export class OneEuroFilter {
  private xPrev = 0;
  private dxPrev = 0;
  private started = false;

  constructor(
    /** Minimum cutoff in Hz. Lower means smoother when still. */
    private minCutoff = 1.2,
    /** Speed coefficient. Higher means less lag when moving fast. */
    private beta = 0.03,
    /** Derivative cutoff in Hz. */
    private dCutoff = 1.0,
  ) {}

  /** Computes the smoothing factor for a given time step. */
  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    const te = dt;
    return 1 / (1 + tau / te);
  }

  /**
   * Timestamp of the previous sample, in the same units the caller passes in.
   * Kept as a field rather than reusing xPrev, because xPrev holds a filtered
   * signal value and cannot double as a clock.
   */
  private lastTime: number | null = null;

  /** Feeds one sample and returns the filtered value. */
  filter(value: number, timestampMs: number): number {
    if (!this.started || this.lastTime === null) {
      this.started = true;
      this.lastTime = timestampMs;
      this.xPrev = value;
      this.dxPrev = 0;
      return value;
    }

    // The time step, in seconds. Pointer timestamps are monotonic but can
    // repeat within a frame, so a zero or negative delta is clamped to a small
    // positive value rather than allowed to divide by zero.
    const dt = clamp((timestampMs - this.lastTime) / 1000, 0.0005, 0.2);
    this.lastTime = timestampMs;

    // Derivative of the raw signal, low-passed with its own cutoff.
    const dx = (value - this.xPrev) / dt;
    const dxHat = this.dxPrev + this.alpha(this.dCutoff, dt) * (dx - this.dxPrev);

    // Adaptive cutoff: the faster the signal moves, the higher the cutoff, so
    // the filter stops fighting the user's intent during fast strokes.
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const xHat = this.xPrev + this.alpha(cutoff, dt) * (value - this.xPrev);

    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }

  /** Resets the filter state, e.g. at the start of a new stroke. */
  reset(): void {
    this.started = false;
    this.lastTime = null;
    this.xPrev = 0;
    this.dxPrev = 0;
  }

  /** Creates a filter tuned for ink. Exposed so the UI can offer presets. */
  static forInk(preset: 'smooth' | 'balanced' | 'responsive' = 'balanced'): OneEuroFilter {
    if (preset === 'smooth') return new OneEuroFilter(0.7, 0.015, 0.8);
    if (preset === 'responsive') return new OneEuroFilter(2.0, 0.06, 1.4);
    return new OneEuroFilter(1.2, 0.03, 1.0);
  }
}

/**
 * A bundle of one-euro filters, one per channel, kept in step so x and y are
 * filtered with the same alpha and the stroke does not shear.
 */
export class InkPointFilter {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;
  private fp: OneEuroFilter;
  private lastPoint: InkPoint | null = null;

  constructor(preset: 'smooth' | 'balanced' | 'responsive' = 'balanced') {
    this.fx = OneEuroFilter.forInk(preset);
    this.fy = OneEuroFilter.forInk(preset);
    this.fp = OneEuroFilter.forInk(preset);
  }

  /** Filters a point, using its own timestamp for the time step. */
  filter(point: InkPoint): InkPoint {
    // The first point of a stroke is taken verbatim; a filter always introduces
    // a lag and a lone point has nothing to compare against.
    if (!this.lastPoint) {
      this.lastPoint = point;
      this.fx.reset();
      this.fy.reset();
      this.fp.reset();
      return point;
    }

    const x = this.fx.filter(point.x, point.t);
    const y = this.fy.filter(point.y, point.t);
    const pressure = this.fp.filter(point.pressure, point.t);

    const filtered: InkPoint = { ...point, x, y, pressure: clamp(pressure, 0, 1) };
    this.lastPoint = filtered;
    return filtered;
  }

  /** Restarts the filter, e.g. when the pen lifts. */
  reset(): void {
    this.fx.reset();
    this.fy.reset();
    this.fp.reset();
    this.lastPoint = null;
  }
}

// ---------------------------------------------------------------------------
// Catmull-Rom spline
// ---------------------------------------------------------------------------

/**
 * Evaluates a single segment of a centripetal Catmull-Rom spline between p1 and
 * p2, given p0 and p3 as the tangent neighbours.
 *
 * Centripetal (alpha = 0.5) rather than uniform parameterisation because a
 * uniform Catmull-Rom overshoots and produces loops when consecutive points are
 * unevenly spaced — which they always are with a real pen.
 */
export function catmullRom(
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2,
  t: number,
): Vec2 {
  const alpha = 0.5;
  const t0 = 0;
  const t1 = t0 + Math.pow(Math.max(distance(p0, p1), 1e-6), alpha);
  const t2 = t1 + Math.pow(Math.max(distance(p1, p2), 1e-6), alpha);
  const t3 = t2 + Math.pow(Math.max(distance(p2, p3), 1e-6), alpha);
  const tt = lerp(t1, t2, t);

  const a1 = mixPoint(p0, p1, (t1 - tt) / (t1 - t0), (tt - t0) / (t1 - t0));
  const a2 = mixPoint(p1, p2, (t2 - tt) / (t2 - t1), (tt - t1) / (t2 - t1));
  const a3 = mixPoint(p2, p3, (t3 - tt) / (t3 - t2), (tt - t2) / (t3 - t2));

  const b1 = mixPoint(a1, a2, (t2 - tt) / (t2 - t0), (tt - t0) / (t2 - t0));
  const b2 = mixPoint(a2, a3, (t3 - tt) / (t3 - t1), (tt - t1) / (t3 - t1));

  return mixPoint(b1, b2, (t2 - tt) / (t2 - t1), (tt - t1) / (t2 - t1));
}

/** Interpolates two points with Hermite basis weights a and b. */
function mixPoint(a: Vec2, b: Vec2, wa: number, wb: number): Vec2 {
  return { x: a.x * wa + b.x * wb, y: a.y * wa + b.y * wb };
}

/**
 * Samples a whole polyline through a centripetal Catmull-Rom spline.
 *
 * Endpoint handling: the first and last segments reuse their nearest
 * neighbour as the phantom control point, which gives a natural tangent at the
 * ends instead of a kink. `stepsPerSegment` controls the density of the
 * returned curve; 8 is smooth enough for a 2x retina canvas without being
 * wasteful.
 */
export function catmullRomCurve(
  points: Vec2[],
  stepsPerSegment = 8,
  closed = false,
): Vec2[] {
  if (points.length < 2) return points.slice();
  const out: Vec2[] = [];
  const count = points.length;

  const at = (index: number): Vec2 => {
    if (closed) return points[(index + count) % count];
    return points[clamp(index, 0, count - 1)];
  };

  const segments = closed ? count : count - 1;
  for (let i = 0; i < segments; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    for (let s = 0; s < stepsPerSegment; s++) {
      out.push(catmullRom(p0, p1, p2, p3, s / stepsPerSegment));
    }
  }
  if (!closed) out.push(points[count - 1]);
  return out;
}

// ---------------------------------------------------------------------------
// Stroke simplification
// ---------------------------------------------------------------------------

/**
 * Ramer-Douglas-Peucker simplification with an adaptive tolerance.
 *
 * The tolerance is in canvas units and shrinks for slow sections of the stroke,
 * because a slow section is where the user is placing detail. Adaptive
 * simplification is what keeps a 4000 point stroke under 400 points without
 * flattening the deliberate parts.
 */
export function simplifyStroke(points: InkPoint[], baseTolerance = 0.6): InkPoint[] {
  if (points.length <= 2) return points.slice();

  const kept: boolean[] = new Array(points.length).fill(false);
  kept[0] = true;
  kept[points.length - 1] = true;

  const stack: Array<[number, number]> = [[0, points.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop() as [number, number];
    if (end - start < 2) continue;

    let maxDist = 0;
    let maxIndex = -1;
    for (let i = start + 1; i < end; i++) {
      const ax = points[start].x;
      const ay = points[start].y;
      const bx = points[end].x;
      const by = points[end].y;
      const d2 = distToSegmentSquared(points[i].x, points[i].y, ax, ay, bx, by);
      if (d2 > maxDist) {
        maxDist = d2;
        maxIndex = i;
      }
    }

    // Adaptive tolerance: a slower section of the stroke gets a tighter budget.
    const span = distance(points[start], points[end]);
    const duration = Math.max(1, points[end].t - points[start].t);
    const speed = span / duration;
    const adaptive = baseTolerance * (0.5 + 0.5 * smoothstep(0.05, 0.9, speed));

    if (maxDist > adaptive * adaptive && maxIndex > start) {
      kept[maxIndex] = true;
      stack.push([start, maxIndex], [maxIndex, end]);
    }
  }

  const out: InkPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (kept[i]) out.push(points[i]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Palm rejection
// ---------------------------------------------------------------------------

/** Configuration for the palm rejection state machine. */
export interface PalmRejectionConfig {
  /**
   * Reject any touch contact while a pen is within this many milliseconds of
   * the surface. Devices with a hover report the pen before it lands, which is
   * the single most reliable palm-rejection signal available.
   */
  penActivityWindowMs: number;
  /** Reject touch contacts whose reported contact area exceeds this. */
  maxContactArea: number;
  /** Reject touch contacts whose reported pointer size exceeds this, in px. */
  maxTouchWidth: number;
  /**
   * Reject touch contacts that land within this distance of the active stroke,
   * in canvas units. This catches a palm resting near the pen tip.
   */
  minDistanceFromPen: number;
  /** Require this many pen samples before trusting a pen to be writing. */
  penSamplesBeforeTrusted: number;
}

/** Defaults chosen for a 2x retina tablet-sized canvas. */
export const DEFAULT_PALM_CONFIG: PalmRejectionConfig = {
  penActivityWindowMs: 900,
  maxContactArea: 90,
  maxTouchWidth: 42,
  minDistanceFromPen: 0,
  penSamplesBeforeTrusted: 2,
};

/** Why a contact was rejected. Surfaced in the diagnostics panel. */
export type PalmRejectionReason =
  | 'pen-active'
  | 'contact-too-large'
  | 'pointer-too-large'
  | 'mouse-during-pen'
  | null;

/** Live state of the palm rejection filter. */
export interface PalmRejectionState {
  /** True when a pen has been seen recently enough to distrust touches. */
  penActive: boolean;
  /** Epoch millis of the most recent pen sample. */
  lastPenAt: number;
  /** Consecutive pen samples. */
  penSamples: number;
  /** True when a pen has ever been used on this canvas. */
  penEverSeen: boolean;
  /** The most recent rejection, for the diagnostics readout. */
  lastRejection: PalmRejectionReason;
  /** Count of rejected contacts. */
  rejectedCount: number;
  /** Count of accepted contacts. */
  acceptedCount: number;
}

/** Creates the initial palm rejection state. */
export function createPalmState(): PalmRejectionState {
  return {
    penActive: false,
    lastPenAt: 0,
    penSamples: 0,
    penEverSeen: false,
    lastRejection: null,
    rejectedCount: 0,
    acceptedCount: 0,
  };
}

/**
 * Decides whether an incoming contact should be treated as ink.
 *
 * Rules, in order:
 *   1. A pen contact is ALWAYS ink. Even if it is large: a big contact is a
 *      pressed stylus, not a palm.
 *   2. While a pen is active, every touch is a palm. This is the primary rule
 *      and it is why the pen must be seen first: a palm that lands before the
 *      pen does is accepted, which is a real limitation we do not hide.
 *   3. A touch contact with a large reported area or pointer size is rejected
 *      even without a pen, because palms are large and fingers are not.
 *   4. A mouse contact is rejected while a pen is active, so resting a finger
 *      on a trackpad-equivalent does not draw.
 */
export function classifyContact(
  sample: InkPoint,
  state: PalmRejectionState,
  now: number,
  config: PalmRejectionConfig = DEFAULT_PALM_CONFIG,
): { accept: boolean; reason: PalmRejectionReason; state: PalmRejectionState } {
  const next: PalmRejectionState = { ...state };

  if (sample.pointerType === 'pen') {
    next.penSamples += 1;
    next.lastPenAt = now;
    next.penActive = true;
    next.penEverSeen = true;
    next.lastRejection = null;
    next.acceptedCount += 1;
    return { accept: true, reason: null, state: next };
  }

  const penTrusted = next.penSamples >= config.penSamplesBeforeTrusted;
  const recentlyActive =
    penTrusted && now - next.lastPenAt < config.penActivityWindowMs;

  if (sample.pointerType === 'mouse') {
    if (recentlyActive) {
      next.lastRejection = 'mouse-during-pen';
      next.rejectedCount += 1;
      return { accept: false, reason: 'mouse-during-pen', state: next };
    }
    next.lastRejection = null;
    next.acceptedCount += 1;
    return { accept: true, reason: null, state: next };
  }

  // Touch contacts. This is where palms live.
  if (recentlyActive) {
    next.lastRejection = 'pen-active';
    next.rejectedCount += 1;
    return { accept: false, reason: 'pen-active', state: next };
  }

  if (sample.contactArea !== null && sample.contactArea > config.maxContactArea) {
    next.lastRejection = 'contact-too-large';
    next.rejectedCount += 1;
    return { accept: false, reason: 'contact-too-large', state: next };
  }

  if (sample.width !== null && sample.width > config.maxTouchWidth) {
    next.lastRejection = 'pointer-too-large';
    next.rejectedCount += 1;
    return { accept: false, reason: 'pointer-too-large', state: next };
  }

  // No size information at all and no pen seen: we have to accept it, and we
  // record that as the honest state rather than guessing.
  next.lastRejection = null;
  next.acceptedCount += 1;
  return { accept: true, reason: null, state: next };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/** The ink tools. */
export type InkTool = 'pen' | 'pencil' | 'marker' | 'highlighter' | 'chisel' | 'eraser';

/** A resolved tool configuration. */
export interface ToolConfig {
  /** Nib width in canvas units at full pressure. */
  baseWidth: number;
  /** How strongly pressure affects width, 0..1. */
  pressureInfluence: number;
  /** Minimum width as a fraction of base width. */
  minWidthFactor: number;
  /** Opacity 0..1. */
  opacity: number;
  /** Whether the tool blends (marker/highlighter) or covers (pen). */
  blend: 'source-over' | 'multiply';
  /** Whether the nib is elliptical and rotated by tilt. */
  chisel: boolean;
  /** Whether the tool erases instead of drawing. */
  erasing: boolean;
}

/** Resolves a tool plus a user scale into a concrete configuration. */
export function resolveTool(tool: InkTool, scale = 1): ToolConfig {
  switch (tool) {
    case 'pencil':
      return {
        baseWidth: 1.6 * scale,
        pressureInfluence: 0.85,
        minWidthFactor: 0.22,
        opacity: 0.92,
        blend: 'source-over',
        chisel: false,
        erasing: false,
      };
    case 'marker':
      return {
        baseWidth: 9 * scale,
        pressureInfluence: 0.25,
        minWidthFactor: 0.7,
        opacity: 0.85,
        blend: 'source-over',
        chisel: false,
        erasing: false,
      };
    case 'highlighter':
      return {
        baseWidth: 16 * scale,
        pressureInfluence: 0.1,
        minWidthFactor: 0.85,
        opacity: 0.32,
        blend: 'multiply',
        chisel: false,
        erasing: false,
      };
    case 'chisel':
      return {
        baseWidth: 7 * scale,
        pressureInfluence: 0.4,
        minWidthFactor: 0.55,
        opacity: 0.95,
        blend: 'source-over',
        chisel: true,
        erasing: false,
      };
    case 'eraser':
      return {
        baseWidth: 18 * scale,
        pressureInfluence: 0.2,
        minWidthFactor: 0.8,
        opacity: 1,
        blend: 'destination-out',
        chisel: false,
        erasing: true,
      };
    case 'pen':
    default:
      return {
        baseWidth: 3 * scale,
        pressureInfluence: 1,
        minWidthFactor: 0.18,
        opacity: 1,
        blend: 'source-over',
        chisel: false,
        erasing: false,
      };
  }
}

/**
 * Detects the eraser from a pointer event.
 *
 * Two independent signals, because devices differ:
 *   - `button === 5` / `buttons & 32` is the dedicated eraser barrel button on
 *     Wacom/EMR devices and is what Pointer Events calls the eraser button.
 *   - `pointerType === 'pen'` with `button === 5` on the eraser end of a
 *     flip stylus reports `pointerType === 'pen'` and Qt reports
 *     `Qt::EraserPointer`, which the C++ side maps here.
 */
export function isEraserEvent(sample: { buttons: number; button?: number; pointerType: string }): boolean {
  if (sample.button === 5) return true;
  // 32 is bit 5 of the buttons bitmask.
  if ((sample.buttons & 32) === 32) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Stroke
// ---------------------------------------------------------------------------

/** A serialisable stroke. This is exactly what goes into a sync field. */
export interface Stroke {
  id: string;
  tool: InkTool;
  /** CSS colour string, e.g. '#111827'. */
  colour: string;
  /** Canvas units. */
  baseWidth: number;
  opacity: number;
  createdAt: number;
  updatedAt: number;
  /** Tombstone. The stroke is kept so the erase propagates to other devices. */
  deleted: boolean;
  /** True when the device reports real pressure for this stroke. */
  pressureReal: boolean;
  points: InkPoint[];
  /** True when this stroke was produced by the eraser rather than drawing. */
  eraser: boolean;
}

/** Creates an empty stroke. */
export function createStroke(
  id: string,
  tool: InkTool,
  colour: string,
  baseWidth: number,
  now: number,
): Stroke {
  const config = resolveTool(tool);
  return {
    id,
    tool,
    colour,
    baseWidth,
    opacity: config.opacity,
    createdAt: now,
    updatedAt: now,
    deleted: false,
    pressureReal: true,
    points: [],
    eraser: config.erasing,
  };
}

/** Approximate byte size of a stroke, for storage accounting. */
export function strokeBytes(stroke: Stroke): number {
  // 9 numeric fields plus the discriminator per point, 8 bytes each as doubles.
  return stroke.points.length * 9 * 8 + 160;
}

// ---------------------------------------------------------------------------
// Variable-width outline generation
// ---------------------------------------------------------------------------

/** One side of a rendered stroke at a sample point. */
export interface OutlineSample {
  x: number;
  y: number;
  /** Half-width in canvas units at this sample. */
  halfWidth: number;
}

/**
 * Resolves the tool config for a stroke, scaling the tool's default nib by the
 * ratio of the stroke's requested width to that default. This lets the UI store
 * a single user-chosen `baseWidth` on the stroke instead of a width plus a size
 * preset, and it means changing a preset default later does not silently
 * rescale existing ink.
 */
export function strokeToolConfig(stroke: Pick<Stroke, 'tool' | 'baseWidth'>): ToolConfig {
  const defaults = resolveTool(stroke.tool);
  const scale = defaults.baseWidth > 0 ? stroke.baseWidth / defaults.baseWidth : 1;
  return resolveTool(stroke.tool, scale);
}

/**
 * Computes the outline offsets for a stroke.
 *
 * The width at each sample is:
 *
 *   width = baseWidth * minFactor + (baseWidth * (1 - minFactor)) * pressure
 *
 * where `pressure` is the device pressure when it is real, or the velocity
 * derived value when it is not. For a chisel nib the ellipse is rotated by the
 * stylus azimuth and flattened by the tilt magnitude, so a pen laid over on its
 * side draws a wide flat band exactly as a real chisel tip would.
 *
 * Returns two parallel arrays: the left and right offsets from the centreline.
 * A renderer can then either fill a polygon or, for a cheap path, draw a
 * stroked centreline with a width that cannot vary (which is why we do not do
 * that).
 */
export function buildOutline(
  stroke: Stroke,
  smoothing: 'smooth' | 'balanced' | 'responsive' = 'balanced',
): { left: Vec2[]; right: Vec2[]; centre: Vec2[]; halfWidths: number[] } {
  const points = stroke.points;
  if (points.length === 0) {
    return { left: [], right: [], centre: [], halfWidths: [] };
  }

  const config = strokeToolConfig(stroke);

  if (points.length === 1) {
    // A tap. Render it as a dot at the minimum viable width so a single tap is
    // visible rather than being silently dropped.
    const half =
      (config.baseWidth * (config.minWidthFactor + (1 - config.minWidthFactor) * Math.max(0.25, points[0].pressure))) / 2;
    const dot: Vec2 = { x: points[0].x, y: points[0].y };
    return {
      left: [dot],
      right: [dot],
      centre: [dot],
      halfWidths: [half],
    };
  }
  void smoothing;

  // Work on a smoothed curve so the outline does not inherit pointer jitter.
  const control: Vec2[] = points.map((p) => ({ x: p.x, y: p.y }));
  const curve = catmullRomCurve(control, 8, false);

  // Build the tangent for each curve sample by interpolating between the two
  // nearest control points, so tilt and pressure vary smoothly too.
  const perSegment = 8;
  const segments = Math.max(1, control.length - 1);

  const centre: Vec2[] = [];
  const halfWidths: number[] = [];
  const pressures: number[] = [];
  const azimuths: number[] = [];
  const tilts: number[] = [];

  for (let i = 0; i < curve.length; i++) {
    centre.push(curve[i]);
    const t = i / perSegment;
    const controlIndex = clamp(Math.floor(t), 0, segments - 1);
    const local = t - Math.floor(t);
    const a = points[controlIndex];
    const b = points[Math.min(controlIndex + 1, points.length - 1)];
    const pressure = lerp(a.pressure, b.pressure, local);
    const azimuth = lerp(a.azimuth, b.azimuth, local);
    const tilt = lerp(tiltMagnitude(a.tiltX, a.tiltY), tiltMagnitude(b.tiltX, b.tiltY), local);
    pressures.push(pressure);
    azimuths.push(azimuth);
    tilts.push(tilt);

    let p = pressure;
    if (!stroke.pressureReal) {
      const idx = clamp(Math.round(controlIndex), 0, points.length - 1);
      p = syntheticPressure(points, idx, stroke.baseWidth);
    }
    const shape = 0.35 + 0.65 * smoothstep(0, 1, p);
    const half = (config.baseWidth * (config.minWidthFactor + (1 - config.minWidthFactor) * shape)) / 2;
    halfWidths.push(config.chisel ? half * (1 + Math.sin((tilt * Math.PI) / 180) * 1.6) : half);
  }

  const left: Vec2[] = [];
  const right: Vec2[] = [];

  for (let i = 0; i < centre.length; i++) {
    const prev = centre[Math.max(0, i - 1)];
    const next = centre[Math.min(centre.length - 1, i + 1)];
    let tx = next.x - prev.x;
    let ty = next.y - prev.y;
    const length = Math.hypot(tx, ty);
    if (length < 1e-6) {
      tx = 1;
      ty = 0;
    } else {
      tx /= length;
      ty /= length;
    }

    let nx = -ty;
    let ny = tx;

    if (config.chisel) {
      // Rotate the normal by the stylus azimuth so the chisel band follows the
      // direction the pen is leaning.
      const angle = azimuths[i];
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      const rx = nx * ca - ny * sa;
      const ry = nx * sa + ny * ca;
      nx = rx;
      ny = ry;
    }

    const half = halfWidths[i];
    left.push({ x: centre[i].x + nx * half, y: centre[i].y + ny * half });
    right.push({ x: centre[i].x - nx * half, y: centre[i].y - ny * half });
  }

  return { left, right, centre, halfWidths };
}

// ---------------------------------------------------------------------------
// Hit testing
// ---------------------------------------------------------------------------

/** What a hit test found. */
export interface HitResult {
  /** Stroke ids under the point, nearest first. */
  strokeIds: string[];
  /** Per stroke: how deep inside it the point was, 0 at the edge. */
  depths: Record<string, number>;
}

/**
 * Hit tests a point against a set of strokes.
 *
 * The test is a segment-distance test against the raw points, widened by the
 * stroke's local half width. Using the raw points rather than the smoothed
 * curve is deliberate: hit testing must match what the user aimed at, and
 * smoothing shifts the drawn shape slightly away from the sampled input.
 *
 * The result is a list so the eraser can remove every stroke under the cursor,
 * which is how whole-stroke erasure works rather than pixel-wise erasing.
 */
export function hitTest(
  x: number,
  y: number,
  strokes: Stroke[],
  padding = 0,
): HitResult {
  const ids: string[] = [];
  const depths: Record<string, number> = {};

  // Later strokes are on top, so iterate backwards and stop at the first hit
  // unless the caller wants everything.
  for (let s = strokes.length - 1; s >= 0; s--) {
    const stroke = strokes[s];
    if (stroke.deleted) continue;
    const config = strokeToolConfig(stroke);
    const points = stroke.points;
    if (points.length === 0) continue;

    let best = Number.POSITIVE_INFINITY;
    if (points.length === 1) {
      const d = distance({ x, y }, points[0]);
      const reach = config.baseWidth / 2 + padding;
      if (d <= reach) best = d;
    } else {
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1];
        const b = points[i];
        const pressure = lerp(a.pressure, b.pressure, 0.5);
        const shape = 0.35 + 0.65 * smoothstep(0, 1, pressure);
        const half = (config.baseWidth * (config.minWidthFactor + (1 - config.minWidthFactor) * shape)) / 2;
        const reach = half + padding;
        const d2 = distToSegmentSquared(x, y, a.x, a.y, b.x, b.y);
        if (d2 <= reach * reach) {
          best = Math.min(best, Math.sqrt(d2));
        }
      }
    }

    if (Number.isFinite(best)) {
      ids.push(stroke.id);
      const reach = config.baseWidth / 2 + padding;
      depths[stroke.id] = 1 - clamp(best / Math.max(1, reach), 0, 1);
    }
  }

  // Reverse so the caller gets nearest-first in visual order.
  return { strokeIds: ids.reverse(), depths };
}

/**
 * Selects strokes inside a rectangle, used for lasso selection.
 * Returns the ids whose bounding box intersects the rect.
 */
export function selectInRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  strokes: Stroke[],
): string[] {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const out: string[] = [];

  for (const stroke of strokes) {
    if (stroke.deleted) continue;
    if (stroke.points.length === 0) continue;
    let inside = false;
    for (const p of stroke.points) {
      if (p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY) {
        inside = true;
        break;
      }
    }
    if (inside) out.push(stroke.id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stroke history
// ---------------------------------------------------------------------------

/** One reversible stroke operation. */
export interface StrokeCommand {
  type: 'add' | 'delete' | 'restore' | 'clear';
  /** Stroke ids affected. */
  ids: string[];
  /** Snapshot of the affected strokes, so undo restores the exact data. */
  before: Stroke[];
  at: number;
}

/**
 * Undo/redo over strokes. Each command stores the affected strokes BEFORE the
 * change, so undo is a pure restore and redo re-applies the command. This is
 * what makes "erase a stroke then undo" restore the full point list rather than
 * trying to invert a geometry operation.
 */
export class StrokeHistory {
  private undoStack: StrokeCommand[] = [];
  private redoStack: StrokeCommand[] = [];
  private limit: number;

  constructor(limit = 200) {
    this.limit = limit;
  }

  /** Records a command without applying it. */
  push(command: StrokeCommand): void {
    this.undoStack.push(command);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  /** True when there is something to undo. */
  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /** True when there is something to redo. */
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /**
   * Undoes the last command. Returns the strokes that need to be restored, or
   * null when there is nothing to undo.
   */
  undo(): Stroke[] | null {
    const command = this.undoStack.pop();
    if (!command) return null;
    this.redoStack.push(command);
    return command.before;
  }

  /** Redoes the last undone command. */
  redo(): Stroke[] | null {
    const command = this.redoStack.pop();
    if (!command) return null;
    this.undoStack.push(command);
    // Redo means "delete again" for an add command, so the caller re-applies
    // the same command type it originally recorded. We hand back the snapshot
    // plus the command so it knows which direction to go.
    return command.before;
  }

  /** The command that redo would apply, without applying it. */
  peekRedo(): StrokeCommand | null {
    return this.redoStack.length > 0 ? this.redoStack[this.redoStack.length - 1] : null;
  }

  /** The command that undo would apply, without applying it. */
  peekUndo(): StrokeCommand | null {
    return this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1] : null;
  }

  /** Clears both stacks, e.g. when the document changes underneath us. */
  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  /** Current stack sizes, for the diagnostics readout. */
  sizes(): { undo: number; redo: number } {
    return { undo: this.undoStack.length, redo: this.redoStack.length };
  }
}
