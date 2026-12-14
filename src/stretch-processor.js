import { DEFAULTS, DEFAULT_WINDOW, SpectralStretch } from "./dsp/stretch.js";

const TONE = [196, 246.94, 293.66];

class StretchProcessor extends globalThis.AudioWorkletProcessor {
  constructor() {
    super();
    const rate = globalThis.sampleRate;
    this.engine = new SpectralStretch(rate, 2);
    this.engine.setWindow(DEFAULT_WINDOW);
    this.params = { ...DEFAULTS };
    this.mode = "tone";
    this.tonePhase = [0, 0, 0];
    this.noise = 0x7157c4a6;
    this.scratch = [new Float32Array(256), new Float32Array(256)];
    this.extraRight = new Float32Array(256);
    this.lastVis = -1;
    this.port.onmessage = (event) => this.onMessage(event.data);
  }

  onMessage(message) {
    if (!message || typeof message !== "object") return;
    if (message.type === "params") {
      this.params = { ...this.params, ...message };
    } else if (message.type === "window") {
      this.engine.setWindow(message.size);
    } else if (message.type === "mode") {
      this.mode = message.mode === "live" || message.mode === "file" ? message.mode : "tone";
      this.engine.setSource(this.mode === "file" ? "file" : "stream");
    } else if (message.type === "file") {
      this.engine.loadFile(message.left, message.right);
      this.mode = "file";
    } else if (message.type === "seek") {
      this.engine.seek(message.position);
    } else if (message.type === "loop") {
      this.engine.setLoop(message.value);
    } else if (message.type === "restart") {
      this.engine.seek(0);
    }
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || !out[0]) return true;
    const frames = out[0].length;
    this.ensure(frames);
    if (this.mode === "tone") this.fillTone(frames);
    else if (this.mode === "live") this.fillLive(inputs[0], frames);
    else this.fillSilence(frames);

    const destination = [out[0], out[1] || this.extraRight];
    this.engine.process(this.scratch, destination, frames, this.params);
    this.maybePost(frames, out[0]);
    return true;
  }

  ensure(frames) {
    if (this.scratch[0].length >= frames) return;
    this.scratch = [new Float32Array(frames), new Float32Array(frames)];
    this.extraRight = new Float32Array(frames);
  }

  fillTone(frames) {
    const rate = globalThis.sampleRate;
    for (let i = 0; i < frames; i++) {
      let sample = 0;
      for (let k = 0; k < TONE.length; k++) {
        this.tonePhase[k] += (Math.PI * 2 * TONE[k]) / rate;
        if (this.tonePhase[k] > Math.PI * 2) this.tonePhase[k] -= Math.PI * 2;
        sample += Math.sin(this.tonePhase[k]) * 0.07;
      }
      this.noise = (Math.imul(this.noise, 1664525) + 1013904223) >>> 0;
      const hiss = (this.noise / 4294967296 - 0.5) * 0.02;
      this.scratch[0][i] = sample + hiss;
      this.scratch[1][i] = sample - hiss;
    }
  }

  fillLive(input, frames) {
    const left = input && input[0];
    const right = (input && input[1]) || left;
    for (let i = 0; i < frames; i++) {
      const l = left ? left[i] : 0;
      const r = right ? right[i] : l;
      this.scratch[0][i] = Number.isFinite(l) ? l : 0;
      this.scratch[1][i] = Number.isFinite(r) ? r : 0;
    }
  }

  fillSilence(frames) {
    this.scratch[0].fill(0, 0, frames);
    this.scratch[1].fill(0, 0, frames);
  }

  maybePost(frames, left) {
    const now = globalThis.currentTime || 0;
    if (this.lastVis >= 0 && now - this.lastVis < 0.066) return;
    this.lastVis = now;
    let energy = 0;
    for (let i = 0; i < frames; i++) energy += left[i] * left[i];
    const stats = this.engine.diagnostics();
    this.port.postMessage({
      type: "vis",
      bars: this.engine.overview(96),
      rms: Math.sqrt(energy / frames),
      lag: stats.lagSamples / this.engine.sampleRate,
      latency: stats.latency,
      window: stats.window,
      position: stats.filePosition,
      frames: stats.fileFrames,
      ended: stats.ended,
      seams: stats.seams,
      source: stats.source,
    });
  }
}

globalThis.registerProcessor("stretch-it", StretchProcessor);
