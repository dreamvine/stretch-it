import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COLA_GAIN,
  applyFeedback,
  fft,
  hannOverlapSum,
  nearestWindow,
  shapeSpectrum,
  SpectralStretch,
  stretchFromUnit,
  WINDOW_SIZES,
} from "../src/dsp/stretch.js";

const FS = 48000;

function rms(channel, from = 0, to = channel.length) {
  let sum = 0;
  let n = 0;
  for (let i = from; i < to; i++) {
    sum += channel[i] * channel[i];
    n += 1;
  }
  return Math.sqrt(sum / n);
}

function peak(channel) {
  let max = 0;
  for (let i = 0; i < channel.length; i++) {
    const a = Math.abs(channel[i]);
    if (a > max) max = a;
  }
  return max;
}

function render(engine, input, params, block = 128) {
  const frames = input[0].length;
  const output = input.map(() => new Float32Array(frames));
  for (let offset = 0; offset < frames; offset += block) {
    const n = Math.min(block, frames - offset);
    engine.process(
      input.map((channel) => channel.subarray(offset, offset + n)),
      output.map((channel) => channel.subarray(offset, offset + n)),
      n,
      params,
    );
  }
  return output;
}

function sine(hz, frames, amp = 0.5) {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amp * Math.sin((Math.PI * 2 * hz * i) / FS);
  return out;
}

function allFinite(channels) {
  return channels.every((channel) => channel.every((sample) => Number.isFinite(sample)));
}

function peakBin(mag) {
  let bin = 1;
  let max = 0;
  for (let i = 1; i < mag.length - 1; i++) {
    if (mag[i] > max) {
      max = mag[i];
      bin = i;
    }
  }
  return bin;
}

function workspace(bins) {
  return {
    scratch: new Float64Array(bins),
    floor: new Float64Array(bins),
    prefix: new Float64Array(bins + 1),
    memory: new Float64Array(bins),
  };
}

test("fft round trip keeps an impulse", () => {
  for (const n of [32, 4096]) {
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    re[3] = 1;
    fft(re, im, n, false);
    fft(re, im, n, true);
    let error = 0;
    for (let i = 0; i < n; i++) {
      const want = i === 3 ? 1 : 0;
      error = Math.max(error, Math.abs(re[i] - want), Math.abs(im[i]));
    }
    assert.ok(error < 1e-9, `n=${n} error ${error}`);
  }
});

test("eight Hann windows sum to a flat 4", () => {
  for (const n of WINDOW_SIZES) {
    const sum = hannOverlapSum(n);
    assert.ok(Math.abs(sum.min - 4) < 1e-9 && Math.abs(sum.max - 4) < 1e-9, `${n} ${sum.min} ${sum.max}`);
  }
  assert.equal(COLA_GAIN, 0.25);
});

test("stretch slider midpoint is about 32x", () => {
  assert.ok(Math.abs(stretchFromUnit(0.5) - Math.sqrt(1000)) < 1e-9);
  assert.equal(nearestWindow(10000), 8192);
  assert.equal(nearestWindow(20000), 16384);
});

test("dry mix is a delay of exactly one window", () => {
  const frames = 20000;
  const input = [new Float32Array(frames)];
  input[0][100] = 0.5;
  const engine = new SpectralStretch(FS, 1, { window: 4096, seed: 1 });
  const out = render(engine, input, { mix: 0 });
  assert.equal(engine.latency, 4096);
  let found = -1;
  for (let i = 0; i < frames; i++) {
    if (Math.abs(out[0][i]) > 1e-6) {
      assert.equal(found, -1);
      found = i;
      assert.ok(Math.abs(out[0][i] - 0.5) < 1e-6);
    }
  }
  assert.equal(found, 100 + 4096);
});

test("changing the window changes the dry delay", () => {
  const frames = 40000;
  const input = [new Float32Array(frames)];
  input[0][50] = 0.4;
  const engine = new SpectralStretch(FS, 1, { window: 4096, seed: 1 });
  engine.setWindow(16384);
  const out = render(engine, input, { mix: 0 });
  let found = -1;
  for (let i = 0; i < frames; i++) if (Math.abs(out[0][i]) > 1e-5) found = i;
  assert.equal(found, 50 + 16384);
  assert.equal(engine.diagnostics().window, 16384);
});

test("kept phase reconstructs a bin-centered sine one window later", () => {
  const n = 4096;
  const hz = (40 * FS) / n;
  const frames = FS;
  const input = [sine(hz, frames)];
  const engine = new SpectralStretch(FS, 1, { window: n, seed: 1, keepPhase: true });
  const out = render(engine, input, { mix: 1, stretch: 1 });
  const lag = n;
  const from = n * 2;
  const to = frames - n;
  let error = 0;
  let power = 0;
  for (let i = from; i < to; i++) {
    const diff = out[0][i] - input[0][i - lag];
    error += diff * diff;
    power += input[0][i - lag] * input[0][i - lag];
  }
  const relative = Math.sqrt(error / power);
  assert.ok(relative < 0.02, `reconstruction error ${relative}`);
});

test("random-phase stretch keeps broadband noise near its own loudness", () => {
  for (const window of [4096, 8192]) {
    const frames = window * 6;
    const input = [new Float32Array(frames)];
    let state = 11;
    for (let i = 0; i < frames; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      input[0][i] = (state / 4294967296 - 0.5) * 0.4;
    }
    const engine = new SpectralStretch(FS, 1, { window, seed: 11 });
    const out = render(engine, input, { mix: 1, stretch: 1 });
    const from = window * 2;
    const to = frames - window;
    const ratio = rms(out[0], from, to) / rms(input[0], from, to);
    assert.ok(ratio > 0.9 && ratio < 1.1, `window ${window} ratio ${ratio}`);
  }
  const tone = [sine(440, 24000, 0.2)];
  const sineEngine = new SpectralStretch(FS, 1, { window: 4096, seed: 11 });
  const sineOut = render(sineEngine, tone, { mix: 1, stretch: 1 });
  assert.ok(peak(sineOut[0]) < 0.98);
});

test("stretch advances hop over stretch, and 1000x is not freeze", () => {
  const window = 4096;
  const hop = window / 8;
  const frames = window + hop * 12;
  const input = [sine(220, frames, 0.2)];
  const moving = new SpectralStretch(FS, 1, { window, seed: 2 });
  render(moving, input, { stretch: 8 });
  const stats = moving.diagnostics();
  assert.ok(Math.abs(stats.cursor - stats.analyses * (hop / 8)) < 1e-9);

  const unity = new SpectralStretch(FS, 1, { window, seed: 2 });
  render(unity, input, { stretch: 1 });
  const unityStats = unity.diagnostics();
  assert.ok(Math.abs(unityStats.cursor - unityStats.analyses * hop) < 1e-9);
  assert.equal(unityStats.lagSamples, 0);

  const extreme = new SpectralStretch(FS, 1, { window, seed: 2 });
  const frozen = new SpectralStretch(FS, 1, { window, seed: 2 });
  render(extreme, input, { stretch: 1000 });
  render(frozen, input, { stretch: 1000, freeze: true });
  assert.ok(extreme.diagnostics().cursor > 1);
  assert.equal(frozen.diagnostics().cursor, 0);
  assert.ok(frozen.diagnostics().analyses > 1);
});

test("freeze keeps the first spectrum when the tone changes", () => {
  const window = 4096;
  const low = (40 * FS) / window;
  const high = (80 * FS) / window;
  const frames = 20000;
  const input = [new Float32Array(frames)];
  for (let i = 0; i < frames; i++) {
    const hz = i < window ? low : high;
    input[0][i] = 0.4 * Math.sin((Math.PI * 2 * hz * i) / FS);
  }
  const held = new SpectralStretch(FS, 1, { window, seed: 4 });
  render(held, input, { freeze: true, stretch: 4 });
  assert.ok(Math.abs(peakBin(held.heldMagnitude()) - 40) <= 1);

  const open = new SpectralStretch(FS, 1, { window, seed: 4 });
  render(open, input, { freeze: false, stretch: 1 });
  assert.ok(Math.abs(peakBin(open.heldMagnitude()) - 80) <= 1);
});

test("a file at mix 0 plays back one window late", () => {
  const frames = 20000;
  const file = new Float32Array(frames);
  file[1000] = 0.4;
  const engine = new SpectralStretch(FS, 1, { window: 4096, seed: 1 });
  engine.loadFile(file);
  const out = render(engine, [new Float32Array(frames)], { mix: 0, stretch: 4 });
  let found = -1;
  for (let i = 0; i < frames; i++) {
    if (Math.abs(out[0][i]) > 1e-5) {
      assert.equal(found, -1);
      found = i;
    }
  }
  assert.equal(found, 1000 + 4096);
});

test("sample loop, end, and seek", () => {
  const file = sine(330, 5000, 0.2);
  const once = new SpectralStretch(FS, 1, { window: 4096, seed: 3 });
  once.loadFile(file);
  render(once, [new Float32Array(30000)], { stretch: 1, mix: 1 });
  assert.equal(once.diagnostics().ended, true);
  assert.ok(once.diagnostics().cursor >= file.length);

  const looped = new SpectralStretch(FS, 1, { window: 4096, seed: 3 });
  looped.loadFile(file);
  looped.setLoop(true);
  render(looped, [new Float32Array(30000)], { stretch: 1, mix: 1 });
  assert.equal(looped.diagnostics().ended, false);
  assert.ok(looped.diagnostics().cursor < file.length);

  const seeker = new SpectralStretch(FS, 1, { window: 4096, seed: 3 });
  seeker.loadFile(sine(330, 48000, 0.2));
  seeker.seek(0.5);
  render(seeker, [new Float32Array(4096)], { stretch: 1, mix: 1 });
  const hop = 512;
  const expected = 0.5 * (48000 - 1) + hop;
  assert.ok(Math.abs(seeker.diagnostics().cursor - expected) < 1e-6);
});

test("live history seams instead of reading overwritten audio", () => {
  const frames = 20000;
  const engine = new SpectralStretch(FS, 1, { window: 4096, historySamples: 8192, seed: 5 });
  const out = render(engine, [sine(180, frames, 0.2)], { stretch: 100, mix: 1 });
  assert.ok(engine.diagnostics().seams >= 1);
  assert.ok(allFinite(out));
  assert.ok(engine.diagnostics().cursor <= engine.diagnostics().written);
});

test("output gain is about 6 dB when asked", () => {
  const frames = 16000;
  const input = [sine(440, frames, 0.05)];
  const quiet = new SpectralStretch(FS, 1, { window: 4096, seed: 7 });
  const loud = new SpectralStretch(FS, 1, { window: 4096, seed: 7 });
  const a = render(quiet, input, { mix: 1, stretch: 1, gainDb: 0 });
  const b = render(loud, input, { mix: 1, stretch: 1, gainDb: 6 });
  const from = 9000;
  const ratio = rms(b[0], from) / rms(a[0], from);
  assert.ok(Math.abs(ratio - 2) < 0.08, `gain ratio ${ratio}`);
});

test("spread 0 stays mono and spread 1 opens", () => {
  const frames = 12000;
  const tone = sine(440, frames, 0.2);
  const closed = new SpectralStretch(FS, 2, { window: 4096, seed: 8 });
  const wide = new SpectralStretch(FS, 2, { window: 4096, seed: 8 });
  const mono = render(closed, [tone, tone.slice()], { mix: 1, spread: 0, stretch: 4 });
  const stereo = render(wide, [tone, tone.slice()], { mix: 1, spread: 1, stretch: 4 });
  let closedDiff = 0;
  let openDiff = 0;
  for (let i = 8000; i < frames; i++) {
    closedDiff = Math.max(closedDiff, Math.abs(mono[0][i] - mono[1][i]));
    openDiff = Math.max(openDiff, Math.abs(stereo[0][i] - stereo[1][i]));
  }
  assert.ok(closedDiff < 1e-10, `spread 0 diff ${closedDiff}`);
  assert.ok(openDiff > 0.01, `spread 1 diff ${openDiff}`);
});

test("extremes stay finite and inside the knee", () => {
  const frames = 12000;
  const noise = new Float32Array(frames);
  let state = 3;
  for (let i = 0; i < frames; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    noise[i] = (state / 4294967296 - 0.5) * 0.8;
  }
  const engine = new SpectralStretch(FS, 2, { window: 4096, seed: 9 });
  const out = render(engine, [noise, noise.slice()], {
    stretch: 1000,
    mix: 1,
    pitch: 12,
    shift: 400,
    tilt: -6,
    harmonics: 1,
    tonal: 1,
    spread: 1,
    feedback: 0.85,
    gainDb: 12,
  });
  assert.ok(allFinite(out));
  assert.ok(peak(out[0]) <= 1.000001);
  assert.ok(peak(out[1]) <= 1.000001);
});

test("pitch, shift, tilt, harmonics, tonal, and feedback", () => {
  const bins = 2049;
  const binHz = FS / 4096;
  const work = workspace(bins);
  const shiftMag = new Float64Array(bins);
  shiftMag[40] = 1;
  shapeSpectrum(shiftMag, bins, binHz, { pitch: 0, shift: binHz, tilt: 0, harmonics: 0, tonal: 0 }, work.scratch, work.floor, work.prefix);
  assert.ok(shiftMag[41] > 0.99);
  assert.ok(shiftMag[40] < 0.01);

  const pitched = new Float64Array(bins);
  pitched[40] = 1;
  shapeSpectrum(pitched, bins, binHz, { pitch: 12, shift: 0, tilt: 0, harmonics: 0, tonal: 0 }, work.scratch, work.floor, work.prefix);
  assert.ok(pitched[80] > 0.99);
  assert.ok(pitched[40] < 0.01);

  const tilt = new Float64Array(500);
  tilt[10] = 1;
  tilt[400] = 1;
  shapeSpectrum(tilt, 500, 10, { pitch: 0, shift: 0, tilt: -6, harmonics: 0, tonal: 0 }, work.scratch, work.floor, work.prefix);
  assert.ok(tilt[400] < tilt[10]);

  const harmonic = new Float64Array(80);
  harmonic[10] = 1;
  harmonic[20] = 1;
  harmonic[30] = 1;
  harmonic[27] = 1;
  shapeSpectrum(harmonic, 80, 10, { pitch: 0, shift: 0, tilt: 0, harmonics: 1, tonal: 0 }, work.scratch, work.floor, work.prefix);
  assert.ok(harmonic[20] / 1 > harmonic[27] / 1);
  assert.ok(harmonic[20] > 2);
  assert.ok(harmonic[27] < 0.8);

  const spike = new Float64Array(128);
  spike[40] = 1;
  shapeSpectrum(spike, 128, 20, { pitch: 0, shift: 0, tilt: 0, harmonics: 0, tonal: 1 }, work.scratch, work.floor, work.prefix);
  assert.ok(spike[40] > spike[41] * 4);

  const flat = new Float64Array(128);
  flat[40] = 1;
  shapeSpectrum(flat, 128, 20, { pitch: 0, shift: 0, tilt: 0, harmonics: 0, tonal: -1 }, work.scratch, work.floor, work.prefix);
  assert.ok(flat[40] < 0.25);

  const memory = new Float64Array(16);
  const mag = new Float64Array(16);
  mag[5] = 1;
  applyFeedback(mag, 16, 0.5, memory);
  assert.ok(Math.abs(mag[5] - 0.5) < 1e-12);
  mag[5] = 1;
  applyFeedback(mag, 16, 0.5, memory);
  assert.ok(Math.abs(mag[5] - 0.75) < 1e-12);
});

test("the worklet runs the built-in tone", async () => {
  globalThis.AudioWorkletProcessor = class {
    constructor() {
      this.port = { onmessage: null, postMessage() {} };
    }
  };
  globalThis.sampleRate = FS;
  globalThis.currentTime = 0;
  globalThis.registerProcessor = (name, Cls) => {
    globalThis.__stretchName = name;
    globalThis.__stretchCls = Cls;
  };
  await import("../src/stretch-processor.js");
  assert.equal(globalThis.__stretchName, "stretch-it");
  const processor = new globalThis.__stretchCls();
  const left = new Float32Array(128);
  const right = new Float32Array(128);
  for (let block = 0; block < 100; block++) {
    globalThis.currentTime = (block * 128) / FS;
    assert.equal(processor.process([], [[left, right]]), true);
  }
  assert.ok(rms(left) > 0.01, `worklet rms ${rms(left)}`);
  assert.ok(left.every((sample) => Number.isFinite(sample)));
});
