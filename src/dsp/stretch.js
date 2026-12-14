// Spectral time stretch.
//
// A Hann window is transformed, every bin gets a new phase, and the inverse
// is overlap-added. Stretch is how slowly the next window is taken from the
// source. It is not a pitch shift. Freeze is the control that stops the walk.
//
// Latency is the active window length. The dry path waits that long, so Mix
// stays in time. A longer window costs more delay. It does not borrow the
// delay of the longest window.

export const WINDOW_SIZES = [4096, 8192, 16384, 32768];
export const DEFAULT_WINDOW = 8192;
export const OVERLAP = 8;
export const MAX_STRETCH = 1000;
export const MAX_FILE_SECONDS = 120;
export const HISTORY_SECONDS = 12;
export const COLA_GAIN = 2 / OVERLAP;

// Kept-phase overlap-add reconstructs a steady tone at COLA_GAIN.
// Random phases add in power. This trim puts broadband noise back near
// unity. A pure tone can sit a little off that, depending on bin leakage.
// test/stretch.test.mjs locks the noise measurement.
const RANDOM_TRIM = 2.2906;

export const DEFAULTS = Object.freeze({
  stretch: 16,
  mix: 1,
  pitch: 0,
  shift: 0,
  tilt: 0,
  harmonics: 0,
  tonal: 0,
  spread: 1,
  feedback: 0,
  freeze: false,
  gainDb: 0,
});

const MAX_WINDOW = WINDOW_SIZES[WINDOW_SIZES.length - 1];
const MAX_BINS = MAX_WINDOW / 2 + 1;
const MAX_FEEDBACK = 0.85;

export function nearestWindow(size) {
  let best = WINDOW_SIZES[0];
  let bestDistance = Infinity;
  for (const candidate of WINDOW_SIZES) {
    const distance = Math.abs(candidate - size);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

export function stretchFromUnit(unit) {
  const t = clamp(unit, 0, 1);
  return Math.exp(t * Math.log(MAX_STRETCH));
}

export function unitFromStretch(value) {
  const v = clamp(value, 1, MAX_STRETCH);
  return Math.log(v) / Math.log(MAX_STRETCH);
}

export function hannOverlapSum(n, overlap = OVERLAP) {
  const window = hann(n);
  const hop = n / overlap;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < hop; i++) {
    let sum = 0;
    for (let k = 0; k < overlap; k++) sum += window[i + k * hop];
    if (sum < min) min = sum;
    if (sum > max) max = sum;
  }
  return { min, max };
}

export function fft(re, im, n, inverse) {
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const swapRe = re[i];
      re[i] = re[j];
      re[j] = swapRe;
      const swapIm = im[i];
      im[i] = im[j];
      im[j] = swapIm;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const angle = ((Math.PI * 2) / len) * (inverse ? 1 : -1);
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const even = i + k;
        const odd = even + half;
        const tRe = re[odd] * curRe - im[odd] * curIm;
        const tIm = re[odd] * curIm + im[odd] * curRe;
        re[odd] = re[even] - tRe;
        im[odd] = im[even] - tIm;
        re[even] += tRe;
        im[even] += tIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }

  if (inverse) {
    const inv = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= inv;
      im[i] *= inv;
    }
  }
}

export function shapeSpectrum(mag, bins, binHz, params, scratch, floor, prefix) {
  if (Math.abs(params.pitch) > 1e-4) resample(mag, bins, 2 ** (params.pitch / 12), scratch);
  if (Math.abs(params.shift) > 1e-3) {
    const hops = Math.round(params.shift / binHz);
    if (hops) shift(mag, bins, hops, scratch);
  }
  const fundamental = Math.abs(params.harmonics) > 1e-4 ? estimateF0(mag, bins, binHz) : 0;
  if (Math.abs(params.tilt) > 1e-4) applyTilt(mag, bins, binHz, params.tilt);
  if (fundamental > 0) applyHarmonics(mag, bins, binHz, fundamental, params.harmonics);
  if (Math.abs(params.tonal) > 1e-4) applyTonal(mag, bins, binHz, params.tonal, floor, prefix);
  mag[0] = 0;
  if (bins > 1) mag[bins - 1] = 0;
}

export function applyFeedback(mag, bins, amount, memory) {
  const feedback = clamp(amount, 0, MAX_FEEDBACK);
  if (feedback <= 1e-8) {
    for (let i = 0; i < bins; i++) memory[i] = mag[i];
    return;
  }
  const keep = 1 - feedback;
  for (let i = 0; i < bins; i++) {
    const mixed = mag[i] * keep + memory[i] * feedback;
    mag[i] = mixed;
    memory[i] = mixed;
  }
}

export function normalize(params = {}) {
  return {
    stretch: clamp(numberOr(params.stretch, DEFAULTS.stretch), 1, MAX_STRETCH),
    mix: clamp(numberOr(params.mix, DEFAULTS.mix), 0, 1),
    pitch: clamp(numberOr(params.pitch, DEFAULTS.pitch), -24, 24),
    shift: clamp(numberOr(params.shift, DEFAULTS.shift), -2000, 2000),
    tilt: clamp(numberOr(params.tilt, DEFAULTS.tilt), -6, 6),
    harmonics: clamp(numberOr(params.harmonics, DEFAULTS.harmonics), -1, 1),
    tonal: clamp(numberOr(params.tonal, DEFAULTS.tonal), -1, 1),
    spread: clamp(numberOr(params.spread, DEFAULTS.spread), 0, 1),
    feedback: clamp(numberOr(params.feedback, DEFAULTS.feedback), 0, MAX_FEEDBACK),
    freeze: Boolean(params.freeze),
    gainDb: clamp(numberOr(params.gainDb, DEFAULTS.gainDb), -24, 12),
  };
}

export class SpectralStretch {
  constructor(sampleRate, channels = 1, options = {}) {
    if (!(sampleRate >= 8000 && sampleRate <= 192000)) throw new Error("unsupported sample rate");
    if (channels !== 1 && channels !== 2) throw new Error("use one or two channels");
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.keepPhase = Boolean(options.keepPhase);
    this.rngState = (options.seed >>> 0) || 0x7157c4a6;
    this.p = normalize();
    this.source = "stream";
    this.written = 0;
    this.analyses = 0;
    this.seams = 0;
    this.cursor = 0;
    this.cursorPrimed = false;
    this.haveHeld = false;
    this.fileL = new Float32Array(0);
    this.fileR = this.fileL;
    this.fileFrames = 0;
    this.fileCursor = 0;
    this.fileDryCursor = 0;
    this.seekTo = null;
    this.loop = false;
    this.ended = false;
    this.lastAdvance = 0;

    const requested = options.historySamples || Math.ceil(sampleRate * HISTORY_SECONDS);
    this.historySamples = Math.max(requested, (options.window || DEFAULT_WINDOW) * 2);
    this.hist = Array.from({ length: channels }, () => new Float32Array(this.historySamples));
    this.dry = Array.from({ length: channels }, () => new Float32Array(MAX_WINDOW));
    this.dryWrite = 0;
    this.dryCount = 0;
    this.ola = Array.from({ length: channels }, () => new Float64Array(MAX_WINDOW));
    this.time = Array.from({ length: channels }, () => new Float64Array(MAX_WINDOW));
    this.grain = Array.from({ length: channels }, () => new Float64Array(MAX_WINDOW));
    this.mag = Array.from({ length: channels }, () => new Float64Array(MAX_BINS));
    this.held = Array.from({ length: channels }, () => new Float64Array(MAX_BINS));
    this.phase = Array.from({ length: channels }, () => new Float64Array(MAX_BINS));
    this.memory = Array.from({ length: channels }, () => new Float64Array(MAX_BINS));
    this.sharedPhase = new Float64Array(MAX_BINS);
    this.re = new Float64Array(MAX_WINDOW);
    this.im = new Float64Array(MAX_WINDOW);
    this.scratch = new Float64Array(MAX_BINS);
    this.floor = new Float64Array(MAX_BINS);
    this.prefix = new Float64Array(MAX_BINS + 1);
    this.hanns = new Map(WINDOW_SIZES.map((n) => [n, hann(n)]));
    this.overviewBuf = new Float32Array(128);
    this.fftSize = 0;
    this.hopSamples = 0;
    this.latency = 0;
    this.untilHop = 1;
    this.olaRead = 0;
    this.applyWindow(nearestWindow(options.window || DEFAULT_WINDOW));
  }

  get latencySamples() {
    return this.latency;
  }

  setWindow(size) {
    const next = nearestWindow(size);
    if (next === this.fftSize) return next;
    this.applyWindow(next);
    this.olaRead = 0;
    this.haveHeld = false;
    this.cursorPrimed = false;
    for (let ch = 0; ch < this.channels; ch++) {
      this.ola[ch].fill(0);
      this.memory[ch].fill(0);
      this.held[ch].fill(0);
    }
    return next;
  }

  setSource(source) {
    const next = source === "file" ? "file" : "stream";
    if (next === this.source) return;
    this.source = next;
    this.haveHeld = false;
    if (next === "stream") this.cursorPrimed = false;
  }

  setLoop(loop) {
    this.loop = Boolean(loop);
    if (this.loop) this.ended = false;
  }

  loadFile(left, right = null) {
    if (!left || left.length === 0) {
      this.clearFile();
      return { frames: 0, trimmed: false };
    }
    const maxFrames = Math.floor(this.sampleRate * MAX_FILE_SECONDS);
    const frames = Math.min(left.length, maxFrames);
    const trimmed = left.length > frames;
    this.fileL = frames === left.length ? left : left.slice(0, frames);
    if (right && right.length >= frames) {
      this.fileR = frames === right.length ? right : right.slice(0, frames);
    } else {
      this.fileR = this.fileL;
    }
    this.fileFrames = frames;
    this.fileCursor = 0;
    this.fileDryCursor = 0;
    this.seekTo = null;
    this.ended = false;
    this.haveHeld = false;
    this.source = "file";
    return { frames, trimmed };
  }

  clearFile() {
    this.fileL = new Float32Array(0);
    this.fileR = this.fileL;
    this.fileFrames = 0;
    this.fileCursor = 0;
    this.fileDryCursor = 0;
    this.seekTo = null;
    this.ended = false;
    this.haveHeld = false;
    this.source = "stream";
    this.cursorPrimed = false;
  }

  seek(normalized) {
    const position = clamp(numberOr(normalized, 0), 0, 1);
    this.seekTo = position;
    if (!this.p.freeze) this.applySeek();
  }

  process(input, output, frames, params) {
    if (frames <= 0) return;
    this.p = normalize(params);
    if (this.seekTo != null && !this.p.freeze) this.applySeek();
    const wetGain = Math.sin(this.p.mix * Math.PI * 0.5);
    const dryGain = Math.cos(this.p.mix * Math.PI * 0.5);
    const outGain = 10 ** (this.p.gainDb / 20);

    for (let i = 0; i < frames; i++) {
      for (let ch = 0; ch < this.channels; ch++) {
        const wet = this.ola[ch][this.olaRead];
        this.ola[ch][this.olaRead] = 0;
        const dry = this.readDry(ch);
        let sample = (dry * dryGain + wet * wetGain) * outGain;
        if (sample > 0.98 || sample < -0.98) sample = softKnee(sample);
        output[ch][i] = sample;
      }
      this.olaRead += 1;
      if (this.olaRead === this.fftSize) this.olaRead = 0;

      for (let ch = 0; ch < this.channels; ch++) {
        const live = finite(input[ch][i]);
        if (this.source !== "file") this.hist[ch][this.written % this.historySamples] = live;
        const drySource = this.source === "file" ? this.fileDrySample(ch) : live;
        this.dry[ch][this.dryWrite] = drySource;
      }
      if (this.source === "file") this.advanceFileDry();
      this.dryWrite += 1;
      if (this.dryWrite === MAX_WINDOW) this.dryWrite = 0;
      this.dryCount += 1;
      this.written += 1;
      this.untilHop -= 1;
      if (this.untilHop === 0) {
        if (this.written >= this.fftSize) this.hop();
        this.untilHop = this.hopSamples;
      }
    }
  }

  diagnostics() {
    const newest = Math.max(0, this.written - this.fftSize);
    const lastStart = this.cursorPrimed ? this.cursor - this.lastAdvance : this.written;
    return {
      written: this.written,
      cursor: this.source === "file" ? this.fileCursor : this.cursor,
      analyses: this.analyses,
      seams: this.seams,
      latency: this.latency,
      window: this.fftSize,
      lagSamples: this.source === "file" || !this.cursorPrimed ? 0 : Math.max(0, newest - lastStart),
      filePosition: this.filePosition(),
      fileFrames: this.fileFrames,
      ended: this.ended,
      source: this.source,
    };
  }

  filePosition() {
    if (this.fileFrames <= 1) return 0;
    return clamp(this.fileCursor / (this.fileFrames - 1), 0, 1);
  }

  overview(count = 128) {
    if (this.overviewBuf.length !== count) this.overviewBuf = new Float32Array(count);
    const out = this.overviewBuf;
    out.fill(0);
    if (!this.haveHeld) return out;
    const bins = this.fftSize / 2;
    const mag = this.held[0];
    for (let i = 0; i < count; i++) {
      const start = Math.floor((i * bins) / count);
      const end = Math.max(start + 1, Math.floor(((i + 1) * bins) / count));
      let peak = 0;
      for (let k = start; k < end && k < bins; k++) if (mag[k] > peak) peak = mag[k];
      out[i] = peak;
    }
    return out;
  }

  heldMagnitude() {
    return this.held[0];
  }

  applyWindow(size) {
    this.fftSize = size;
    this.hopSamples = size / OVERLAP;
    this.latency = size;
    this.untilHop = this.hopSamples;
  }

  applySeek() {
    const frames = this.fileFrames;
    const position = frames > 0 ? this.seekTo * Math.max(0, frames - 1) : 0;
    this.fileCursor = position;
    this.fileDryCursor = position;
    this.seekTo = null;
    this.ended = false;
    this.haveHeld = false;
  }

  readDry(ch) {
    if (this.dryCount < this.latency) return 0;
    let index = this.dryWrite - this.latency;
    if (index < 0) index += MAX_WINDOW;
    return this.dry[ch][index];
  }

  fileDrySample(ch) {
    const data = ch === 0 ? this.fileL : this.fileR;
    return sampleAt(data, this.fileDryCursor, this.loop);
  }

  advanceFileDry() {
    if (this.fileFrames <= 0) return;
    this.fileDryCursor += 1;
    if (this.loop) {
      if (this.fileDryCursor >= this.fileFrames) this.fileDryCursor -= this.fileFrames;
    } else if (this.fileDryCursor > this.fileFrames) {
      this.fileDryCursor = this.fileFrames;
    }
  }

  hop() {
    this.analyses += 1;
    const n = this.fftSize;
    const bins = n / 2 + 1;
    const binHz = this.sampleRate / n;
    const freeze = this.p.freeze;
    const capture = !(freeze && this.haveHeld);

    if (capture && this.source === "file") {
      for (let ch = 0; ch < this.channels; ch++) {
        this.readFile(ch, this.fileCursor, n);
        this.analyzeChannel(ch, n, bins, binHz);
      }
      this.spread(bins);
      this.store(bins, false);
      if (!freeze) {
        this.fileCursor += this.hopSamples / this.p.stretch;
        if (this.loop && this.fileFrames > 0) {
          this.fileCursor = mod(this.fileCursor, this.fileFrames);
          this.ended = false;
        } else if (this.fileFrames > 0 && this.fileCursor >= this.fileFrames) {
          this.ended = true;
        }
      }
    } else if (capture) {
      let start = this.cursorPrimed ? this.cursor : this.written - n;
      const oldest = this.written - this.historySamples;
      const newest = Math.max(0, this.written - n);
      let seam = false;
      if (start < oldest) {
        start = newest;
        seam = true;
        this.seams += 1;
      }
      if (start > newest) start = newest;
      if (start < 0) start = 0;
      for (let ch = 0; ch < this.channels; ch++) {
        this.readStream(ch, start, n);
        this.analyzeChannel(ch, n, bins, binHz);
      }
      this.spread(bins);
      this.store(bins, seam && this.haveHeld);
      this.cursor = start;
      this.cursorPrimed = true;
      this.lastAdvance = 0;
      if (!freeze) {
        this.lastAdvance = this.hopSamples / this.p.stretch;
        this.cursor += this.lastAdvance;
      }
    }

    this.synthesize(n, bins);
  }

  readStream(ch, start, n) {
    const hist = this.hist[ch];
    const history = this.historySamples;
    const time = this.time[ch];
    for (let i = 0; i < n; i++) {
      const pos = start + i;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const a = hist[mod(i0, history)];
      const b = hist[mod(i0 + 1, history)];
      time[i] = a + (b - a) * frac;
    }
  }

  readFile(ch, start, n) {
    const data = ch === 0 ? this.fileL : this.fileR;
    const time = this.time[ch];
    for (let i = 0; i < n; i++) time[i] = sampleAt(data, start + i, this.loop);
  }

  analyzeChannel(ch, n, bins, binHz) {
    const time = this.time[ch];
    const window = this.hanns.get(n);
    const re = this.re;
    const im = this.im;
    for (let i = 0; i < n; i++) {
      re[i] = time[i] * window[i];
      im[i] = 0;
    }
    fft(re, im, n, false);
    const mag = this.mag[ch];
    const phase = this.phase[ch];
    for (let k = 0; k < bins; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      if (this.keepPhase) phase[k] = Math.atan2(im[k], re[k]);
    }
    mag[0] = 0;
    mag[bins - 1] = 0;
    shapeSpectrum(mag, bins, binHz, this.p, this.scratch, this.floor, this.prefix);
  }

  spread(bins) {
    if (this.channels < 2) return;
    const left = this.mag[0];
    const right = this.mag[1];
    const amount = this.p.spread;
    for (let k = 0; k < bins; k++) {
      const mid = 0.5 * (left[k] + right[k]);
      const side = 0.5 * (left[k] - right[k]);
      left[k] = Math.max(0, mid + side * amount);
      right[k] = Math.max(0, mid - side * amount);
    }
  }

  store(bins, seam) {
    for (let ch = 0; ch < this.channels; ch++) {
      const mag = this.mag[ch];
      const held = this.held[ch];
      if (seam) {
        for (let k = 0; k < bins; k++) mag[k] = 0.5 * mag[k] + 0.5 * held[k];
      }
      applyFeedback(mag, bins, this.p.feedback, this.memory[ch]);
      for (let k = 0; k < bins; k++) held[k] = mag[k];
    }
    this.haveHeld = true;
  }

  synthesize(n, bins) {
    const scale = COLA_GAIN * (this.keepPhase ? 1 : RANDOM_TRIM);
    const share = !this.keepPhase && (this.channels === 1 || this.p.spread <= 1e-3);
    const half = n >> 1;
    if (share) {
      for (let k = 1; k < half; k++) this.sharedPhase[k] = this.rand() * Math.PI * 2;
    }
    for (let ch = 0; ch < this.channels; ch++) {
      const mag = this.held[ch];
      const phase = this.phase[ch];
      const re = this.re;
      const im = this.im;
      re[0] = 0;
      im[0] = 0;
      re[half] = 0;
      im[half] = 0;
      for (let k = 1; k < half; k++) {
        const angle = this.keepPhase ? phase[k] : share ? this.sharedPhase[k] : this.rand() * Math.PI * 2;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        re[k] = mag[k] * c;
        im[k] = mag[k] * s;
        re[n - k] = re[k];
        im[n - k] = -im[k];
      }
      fft(re, im, n, true);
      const grain = this.grain[ch];
      for (let i = 0; i < n; i++) grain[i] = re[i] * scale;
      this.addGrain(ch, grain, n);
    }
  }

  addGrain(ch, grain, n) {
    const buf = this.ola[ch];
    let base = this.olaRead;
    for (let i = 0; i < n; i++) {
      buf[base] += grain[i];
      base += 1;
      if (base === n) base = 0;
    }
  }

  rand() {
    let x = this.rngState;
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    this.rngState = x || 0x7157c4a6;
    return this.rngState / 4294967296;
  }
}

function hann(n) {
  const window = new Float64Array(n);
  for (let i = 0; i < n; i++) window[i] = 0.5 - 0.5 * Math.cos((Math.PI * 2 * i) / n);
  return window;
}

function resample(mag, bins, ratio, scratch) {
  scratch.fill(0);
  const last = bins - 1;
  for (let k = 1; k < last; k++) {
    const src = k / ratio;
    if (src <= 0 || src >= last) continue;
    const i0 = Math.floor(src);
    const frac = src - i0;
    scratch[k] = mag[i0] * (1 - frac) + mag[i0 + 1] * frac;
  }
  for (let k = 0; k < bins; k++) mag[k] = scratch[k];
}

function shift(mag, bins, hops, scratch) {
  scratch.fill(0);
  const last = bins - 1;
  for (let k = 1; k < last; k++) {
    const src = k - hops;
    if (src > 0 && src < last) scratch[k] = mag[src];
  }
  for (let k = 0; k < bins; k++) mag[k] = scratch[k];
}

function applyTilt(mag, bins, binHz, tilt) {
  const last = bins - 1;
  for (let k = 1; k < last; k++) {
    const db = clamp(tilt * Math.log2((k * binHz) / 1000), -18, 18);
    mag[k] *= 10 ** (db / 20);
  }
}

function estimateF0(mag, bins, binHz) {
  const minBin = Math.max(1, Math.round(40 / binHz));
  const maxBin = Math.min(bins - 1, Math.round(1000 / binHz));
  let bestBin = 0;
  let bestScore = 0;
  for (let bin = minBin; bin <= maxBin; bin++) {
    let score = 0;
    for (let harmonic = 1; harmonic <= 6; harmonic++) {
      const k = bin * harmonic;
      if (k >= bins) break;
      score += mag[k];
    }
    if (score > bestScore) {
      bestScore = score;
      bestBin = bin;
    }
  }
  return bestBin > 0 ? bestBin * binHz : 0;
}

function applyHarmonics(mag, bins, binHz, fundamental, amount) {
  const tolerance = 2 ** (42 / 1200) - 1;
  const last = bins - 1;
  for (let k = 1; k < last; k++) {
    const freq = k * binHz;
    const harmonic = Math.max(1, Math.round(freq / fundamental));
    const target = harmonic * fundamental;
    const error = Math.abs(freq - target) / target;
    if (error < tolerance) {
      const weight = 1 - error / tolerance;
      const gain = amount >= 0 ? 1 + 1.5 * amount * weight : 1 + 0.85 * amount * weight;
      mag[k] *= Math.max(0, gain);
    } else if (amount > 0) {
      mag[k] *= 1 - 0.35 * amount;
    }
  }
}

function applyTonal(mag, bins, binHz, amount, floor, prefix) {
  const radius = Math.max(1, Math.round(75 / binHz));
  prefix[0] = 0;
  for (let i = 0; i < bins; i++) prefix[i + 1] = prefix[i] + mag[i];
  for (let i = 0; i < bins; i++) {
    const a = Math.max(0, i - radius);
    const b = Math.min(bins - 1, i + radius);
    floor[i] = (prefix[b + 1] - prefix[a]) / (b - a + 1);
  }
  if (amount < 0) {
    const t = -amount;
    for (let i = 0; i < bins; i++) mag[i] = mag[i] * (1 - t) + floor[i] * t;
  } else {
    for (let i = 0; i < bins; i++) {
      const peak = Math.max(0, mag[i] - floor[i]);
      mag[i] = mag[i] * (1 - amount) + peak * amount;
    }
  }
}

function sampleAt(data, position, loop) {
  const n = data ? data.length : 0;
  if (n <= 0) return 0;
  if (loop) {
    position = mod(position, n);
    const i0 = Math.floor(position);
    const frac = position - i0;
    const i1 = i0 + 1 === n ? 0 : i0 + 1;
    return data[i0] * (1 - frac) + data[i1] * frac;
  }
  if (position < 0 || position >= n) return 0;
  const i0 = Math.floor(position);
  const frac = position - i0;
  const i1 = Math.min(i0 + 1, n - 1);
  return data[i0] * (1 - frac) + data[i1] * frac;
}

function softKnee(x) {
  const sign = x < 0 ? -1 : 1;
  return sign * (0.98 + Math.tanh(Math.abs(x) - 0.98) * 0.02);
}

function mod(value, length) {
  if (length <= 0) return 0;
  const wrapped = value % length;
  return wrapped < 0 ? wrapped + length : wrapped;
}

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function numberOr(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function finite(value) {
  return Number.isFinite(value) ? value : 0;
}
