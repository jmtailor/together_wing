/**
 * 파트별 재생 엔진 (Web Audio).
 * - 피아노 소리: Salamander Grand Piano 샘플(앱에 포함)을 음높이에 맞춰 늘이고 줄여 재생
 * - 드럼 파트: MuseScore 기본 드럼 소리(앱에 포함), GM 타악기 번호별 한 번 치는 소리
 * - 파트마다 GainNode 하나: 음량·뮤트·솔로
 * - 반복을 펼친 타임라인(timeline.ts)을 그대로 재생하므로 MuseScore 재생 순서와 같다
 */
import type { Score } from '../core/types';
import { barPhases, beatTicks, measureBeats } from '../core/beats';
import { accompanimentNotes } from '../core/chords';
import { buildTimeline, type Timeline } from '../core/timeline';

/** 샘플이 있는 음: 옥타브마다 C, D#, F#, A */
const SAMPLE_NAMES = ['C', 'Ds', 'Fs', 'A'];
const SAMPLE_OFFSETS = [0, 3, 6, 9];
const SAMPLE_MIN = 24; // C1
const SAMPLE_MAX = 108; // C8

function sampleUrl(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  const name = SAMPLE_NAMES[SAMPLE_OFFSETS.indexOf(midi % 12)];
  return `${import.meta.env.BASE_URL}audio/piano/${name}${octave}.mp3`;
}

function nearestSample(pitch: number): number {
  const base = Math.floor(pitch / 3) * 3; // C, D#, F#, A 는 3반음 간격
  const cand = pitch - base <= 1 ? base : base + 3;
  return Math.min(SAMPLE_MAX, Math.max(SAMPLE_MIN, cand));
}

/** 드럼 샘플이 있는 GM 타악기 번호 */
const DRUM_MIN = 35;
const DRUM_MAX = 81;
const OPEN_HAT = 46;
const HI_HATS = new Set([42, 44, OPEN_HAT]);
const drumSample = (pitch: number) => (pitch >= DRUM_MIN && pitch <= DRUM_MAX ? pitch : 37);
const drumUrl = (pitch: number) => `${import.meta.env.BASE_URL}audio/drums/${pitch}.mp3`;

/** mp3 앞에 붙는 짧은 무음 길이(초). 브라우저마다 달라서 직접 재고 건너뛴다 */
export function leadingSilence(data: Float32Array, sampleRate: number): number {
  let peak = 0;
  for (const v of data) peak = Math.max(peak, Math.abs(v));
  const i = data.findIndex((v) => Math.abs(v) > peak * 0.02);
  return Math.max(0, i / sampleRate - 0.001);
}

/** 짧은 사인파 딸깍 소리 (잡음 없이 부드럽게 시작해 빨리 사라짐) */
function makeClick(ctx: BaseAudioContext, freq: number, gain: number): AudioBuffer {
  const len = Math.round(ctx.sampleRate * 0.05);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  const attack = ctx.sampleRate * 0.0015;
  for (let i = 0; i < len; i++) {
    const t = i / ctx.sampleRate;
    const env = Math.min(1, i / attack) * Math.exp(-t * 90);
    d[i] = gain * env * Math.sin(2 * Math.PI * freq * t);
  }
  return buf;
}

export interface ChannelState {
  name: string;
  staves: number[];
  volume: number; // 0..1
  muted: boolean;
  solo: boolean;
}

type Listener = () => void;

/** 예약 중인 한 바퀴 (반복이 없으면 하나뿐) */
interface Pass {
  /** 악보 위치 [from, to) 초 */
  from: number;
  to: number;
  /** from 을 연주하는 오디오 시각 */
  ctxStart: number;
  /** 이 바퀴로 넘어오는 오디오 시각 (카운트가 있으면 카운트 시작) */
  since: number;
  /** ctxStart 앞에 4박 카운트가 있는지 */
  count: boolean;
  /** 다음에 예약할 음·박 번호 */
  ni: number;
  bi: number;
}

export class Player {
  readonly timeline: Timeline;
  readonly channels: ChannelState[];
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private gains: GainNode[] = [];
  private buffers = new Map<number, AudioBuffer>();
  private sources = new Set<AudioBufferSourceNode>();
  private drums = new Map<number, { buffer: AudioBuffer; offset: number }>();
  private drumStaves: Set<number>;
  /** 아직 울리는 열린 하이햇 */
  private openHat: { env: GainNode; when: number } | null = null;
  private staffToChannel = new Map<number, number>();
  private pos = 0;
  private endTimer: number | undefined;
  /** 재생 속도 배율 (1 = 악보 템포) */
  rate = 1;
  playing = false;
  /** 구간 반복 [시작, 끝) 초. 없으면 끝까지 */
  loop: { start: number; end: number } | null = null;
  private listeners = new Set<Listener>();
  /** 메트로놈: 켜기/끄기, 음량(0..1) */
  metronome = { on: true, volume: 0.6 };
  /** 재생을 시작할 때 4박 카운트 */
  countIn = true;
  /** 구간 반복에서 바퀴마다 다시 4박 카운트 */
  loopCountIn = false;
  private metroGain: GainNode | null = null;
  private countGain: GainNode | null = null;
  /** 메트로놈 딸깍 소리 (첫 박 / 나머지 박), 미리 만들어 둔 짧은 소리 */
  private clickBufs: [AudioBuffer, AudioBuffer] | null = null;
  /** 박마다 메트로놈 시각 (원래 템포 기준 초) */
  private beats: { time: number; accent: boolean }[] = [];
  /** 조금씩 앞당겨 예약하는 스케줄러 상태: 지금 바퀴부터 예약해 둔 바퀴까지 */
  private passes: Pass[] = [];
  private pumpTimer: number | undefined;

  private score: Score;
  private warmedUp = false;

  constructor(original: Score) {
    // 코드 기호가 있으면 '코드 반주' 파트를 가상 보표로 덧붙인다
    const accStaff = original.staffClefs.length;
    const acc = accompanimentNotes(original, accStaff);
    this.score = acc.length ? { ...original, notes: [...original.notes, ...acc] } : original;
    this.timeline = buildTimeline(this.score);
    this.drumStaves = new Set(original.parts.flatMap((p) => (p.drumset ? p.staves : [])));
    this.channels = original.parts.map((p) => ({ name: p.name, staves: p.staves, volume: 0.8, muted: false, solo: false }));
    if (acc.length) this.channels.push({ name: '반주', staves: [accStaff], volume: 0.45, muted: false, solo: false });
    this.channels.forEach((c, i) => c.staves.forEach((st) => this.staffToChannel.set(st, i)));
    const phases = barPhases(this.score);
    for (const pm of this.timeline.measures) {
      const { length } = this.score.measures[pm.measure];
      for (const b of measureBeats(this.score, pm.measure, phases[pm.measure])) {
        this.beats.push({ time: pm.time + (b.offset * pm.duration) / length, accent: b.accent });
      }
    }
  }

  get duration() {
    return this.timeline.totalTime;
  }

  onChange(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    this.listeners.forEach((fn) => fn());
  }

  /** 첫 재생 버튼을 누를 때(사용자 동작 안에서) 불러야 iOS에서도 소리가 난다 */
  async ensureAudio(onProgress?: (done: number, total: number) => void) {
    if (!this.ctx) {
      // 아이폰: 무음(진동) 모드에서도 소리가 나도록 '재생' 용도로 표시 (Safari 17+)
      const nav = navigator as unknown as { audioSession?: { type: string } };
      if (nav.audioSession) nav.audioSession.type = 'playback';
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.9;
      // 여러 파트가 겹쳐도 찢어지지 않게 살짝 눌러준다
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      this.master.connect(comp).connect(this.ctx.destination);
      this.gains = this.channels.map(() => {
        const g = this.ctx!.createGain();
        g.connect(this.master!);
        return g;
      });
      this.metroGain = this.ctx.createGain();
      this.metroGain.connect(this.master);
      this.countGain = this.ctx.createGain();
      this.countGain.connect(this.master);
      this.clickBufs = [makeClick(this.ctx, 1600, 0.9), makeClick(this.ctx, 1050, 0.6)];
      this.applyMix();
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
    const isDrum = (n: { staff: number }) => this.drumStaves.has(n.staff);
    const uniq = (pitches: number[]) => [...new Set(pitches)];
    const piano = uniq(this.score.notes.filter((n) => !isDrum(n)).map((n) => nearestSample(n.pitch))).filter((p) => !this.buffers.has(p));
    const drums = uniq(this.score.notes.filter(isDrum).map((n) => drumSample(n.pitch))).filter((p) => !this.drums.has(p));
    const total = piano.length + drums.length;
    let done = 0;
    const load = async (url: string) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`음원을 불러오지 못했습니다 (${res.status})`);
      const buf = await this.ctx!.decodeAudioData(await res.arrayBuffer());
      onProgress?.(++done, total);
      return buf;
    };
    await Promise.all([
      ...piano.map(async (p) => this.buffers.set(p, await load(sampleUrl(p)))),
      ...drums.map(async (p) => {
        const buffer = await load(drumUrl(p));
        this.drums.set(p, { buffer, offset: leadingSilence(buffer.getChannelData(0), buffer.sampleRate) });
      }),
    ]);
  }

  /** 지금 위치(초, 악보 템포 기준) */
  position(): number {
    if (!this.playing || !this.ctx) return this.pos;
    const pass = this.currentPass();
    // 카운트 중에는 시작 위치에 머문다
    return Math.min(pass.to, pass.from + Math.max(0, this.ctx.currentTime - pass.ctxStart) * this.rate);
  }

  private currentPass(): Pass {
    const now = this.ctx!.currentTime;
    let cur = this.passes[0];
    for (const p of this.passes) if (p.since <= now) cur = p;
    return cur;
  }

  /** 카운트 중이면 남은 박 수 (4,3,2,1), 아니면 0 */
  countdown(): number {
    if (!this.playing || !this.ctx) return 0;
    const pass = this.currentPass();
    if (!pass.count || this.ctx.currentTime >= pass.ctxStart) return 0;
    const beat = this.beatSeconds(pass.from) / this.rate;
    return Math.min(4, Math.ceil((pass.ctxStart - this.ctx.currentTime) / beat));
  }

  /** 위치 t(초)가 들어 있는 마디의 한 박 길이(초, 원래 템포 기준) */
  private beatSeconds(t: number): number {
    const ms = this.timeline.measures;
    let pm = ms[0];
    for (const x of ms) if (x.time <= t + 1e-6) pm = x;
    if (!pm) return 0.5;
    return (pm.duration * beatTicks(this.score, pm.measure)) / this.score.measures[pm.measure].length;
  }

  play(withCountIn = this.countIn) {
    if (!this.ctx || this.playing) return;
    if (this.pos >= this.duration - 0.01) this.pos = 0;
    if (this.loop && (this.pos < this.loop.start || this.pos >= this.loop.end)) this.pos = this.loop.start;
    this.playing = true;
    // 처음 켤 때는 오디오 장치가 깨어날 시간을 조금 더 준다
    const lead = this.warmedUp ? 0.08 : 0.3;
    this.warmedUp = true;
    let start = this.ctx.currentTime + lead;
    if (withCountIn) start = this.scheduleCount(start, this.pos);
    this.schedule(this.pos, this.loop ? this.loop.end : this.duration, start, withCountIn);
    this.emit();
  }

  /** pos 위치의 빠르기로 4박 카운트를 예약하고, 카운트가 끝나는 오디오 시각을 돌려준다 */
  private scheduleCount(when: number, pos: number): number {
    const beat = this.beatSeconds(pos) / this.rate;
    for (let k = 0; k < 4; k++) this.click(when + k * beat, k === 0, this.countGain!);
    return when + 4 * beat;
  }

  /** 메트로놈 딸깍 소리 (첫 박은 높게) */
  private click(when: number, accent: boolean, out: GainNode) {
    const src = this.ctx!.createBufferSource();
    src.buffer = this.clickBufs![accent ? 0 : 1];
    src.connect(out);
    src.start(when);
    this.track(src);
  }

  private track(src: AudioBufferSourceNode) {
    this.sources.add(src);
    src.onended = () => this.sources.delete(src);
  }

  /**
   * 재생 예약. 곡 전체를 한 번에 예약하면 시작할 때 버벅이므로
   * 앞으로 몇 초 분량만 예약하고, 타이머로 조금씩 이어서 예약한다.
   * 구간 반복이면 끝나기 전에 다음 바퀴를 미리 이어 붙여 박자가 끊기지 않는다.
   */
  private schedule(from: number, to: number, ctxStart: number, count: boolean) {
    this.passes = [this.makePass(from, to, ctxStart, ctxStart, count)];
    this.pump();
    window.clearInterval(this.pumpTimer);
    this.pumpTimer = window.setInterval(() => this.pump(), 250);
    window.clearTimeout(this.endTimer);
    if (this.loop) return;
    const endIn = (to - from) / this.rate + (ctxStart - this.ctx!.currentTime);
    this.endTimer = window.setTimeout(() => this.reachedEnd(), Math.max(0, endIn * 1000));
  }

  private makePass(from: number, to: number, ctxStart: number, since: number, count: boolean): Pass {
    const lower = (arr: { time: number }[], t: number) => {
      let lo = 0;
      let hi = arr.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (arr[mid].time < t - 1e-6) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    return { from, to, ctxStart, since, count, ni: lower(this.timeline.notes, from), bi: lower(this.beats, from) };
  }

  private pump() {
    if (!this.ctx || !this.passes.length) return;
    const now = this.ctx.currentTime;
    const horizon = now + 3;
    let pass = this.passes[this.passes.length - 1];
    this.pumpPass(pass, horizon);
    while (this.loop) {
      const passEnd = pass.ctxStart + (pass.to - pass.from) / this.rate;
      if (passEnd >= horizon) break;
      let start = passEnd;
      if (this.loopCountIn) start = this.scheduleCount(passEnd, this.loop.start);
      pass = this.makePass(this.loop.start, this.loop.end, start, passEnd, this.loopCountIn);
      this.passes.push(pass);
      this.pumpPass(pass, horizon);
    }
    // 지난 바퀴는 버린다 (지금 울리는 바퀴는 남긴다)
    while (this.passes.length > 1 && this.passes[1].since <= now) this.passes.shift();
  }

  /** 한 바퀴 안에서 horizon(오디오 시각)까지의 음과 박을 예약 */
  private pumpPass(sc: Pass, horizon: number) {
    const ctx = this.ctx!;
    const until = Math.min(sc.to, sc.from + (horizon - sc.ctxStart) * this.rate);
    const notes = this.timeline.notes;
    for (; sc.ni < notes.length && notes[sc.ni].time < until - 1e-6; sc.ni++) {
      const n = notes[sc.ni];
      const ch = this.staffToChannel.get(n.staff) ?? 0;
      const when = Math.max(ctx.currentTime, sc.ctxStart + (n.time - sc.from) / this.rate);
      if (this.drumStaves.has(n.staff)) this.hitDrum(n.pitch, when, ch);
      else this.playPiano(n.pitch, when, Math.max(0.05, Math.min(n.duration, sc.to - n.time) / this.rate), ch);
    }
    for (; sc.bi < this.beats.length && this.beats[sc.bi].time < until - 1e-6; sc.bi++) {
      const bt = this.beats[sc.bi];
      const when = sc.ctxStart + (bt.time - sc.from) / this.rate;
      if (when < ctx.currentTime) continue;
      this.click(when, bt.accent, this.metroGain!);
    }
  }

  private playPiano(pitch: number, when: number, dur: number, ch: number) {
    const ctx = this.ctx!;
    const sp = nearestSample(pitch);
    const buf = this.buffers.get(sp);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 2 ** ((pitch - sp) / 12);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, when);
    env.gain.linearRampToValueAtTime(0.9, when + 0.004);
    env.gain.setValueAtTime(0.9, when + dur);
    env.gain.exponentialRampToValueAtTime(0.001, when + dur + 0.25);
    src.connect(env).connect(this.gains[ch]);
    src.start(when);
    src.stop(when + dur + 0.3);
    this.track(src);
  }

  /** 드럼은 음표 길이와 상관없이 끝까지 울린다. 하이햇만 다음 하이햇이 앞 소리를 막는다 */
  private hitDrum(pitch: number, when: number, ch: number) {
    const ctx = this.ctx!;
    const drum = this.drums.get(drumSample(pitch));
    if (!drum) return;
    const src = ctx.createBufferSource();
    src.buffer = drum.buffer;
    const env = ctx.createGain();
    env.gain.value = 0.9;
    src.connect(env).connect(this.gains[ch]);
    if (HI_HATS.has(pitch)) {
      const open = this.openHat;
      if (open && open.when < when - 1e-4) {
        open.env.gain.setTargetAtTime(0, when, 0.015);
        this.openHat = null;
      }
      if (pitch === OPEN_HAT) this.openHat = { env, when };
    }
    src.start(when, drum.offset);
    this.track(src);
  }

  private reachedEnd() {
    if (!this.playing) return;
    this.stopSources();
    this.playing = false;
    this.pos = this.duration;
    this.emit();
  }

  private stopSources() {
    window.clearTimeout(this.endTimer);
    window.clearInterval(this.pumpTimer);
    this.passes = [];
    this.openHat = null;
    for (const src of this.sources) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        /* 이미 멈춤 */
      }
    }
    this.sources.clear();
  }

  pause() {
    if (!this.playing) return;
    this.pos = this.position();
    if (this.loop && this.pos >= this.loop.end) this.pos = this.loop.start;
    this.playing = false;
    this.stopSources();
    this.emit();
  }

  stop() {
    this.pause();
    this.pos = this.loop ? this.loop.start : 0;
    this.emit();
  }

  seek(seconds: number) {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.pos = Math.max(0, Math.min(this.duration, seconds));
    // 반복 중에 구간 밖으로 옮기면 구간 처음으로
    if (this.loop && (this.pos < this.loop.start || this.pos >= this.loop.end)) this.pos = this.loop.start;
    if (wasPlaying) this.play(false);
    this.emit();
  }

  setRate(rate: number) {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.rate = rate;
    if (wasPlaying) this.play(false);
    this.emit();
  }

  setLoop(loop: { start: number; end: number } | null) {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.loop = loop && loop.end - loop.start > 0.05 ? loop : null;
    if (loop && (this.pos < loop.start || this.pos >= loop.end)) this.pos = loop.start;
    if (wasPlaying) this.play(false);
    this.emit();
  }

  /** 파트 음량·뮤트·솔로를 실제 소리에 반영 */
  applyMix() {
    const anySolo = this.channels.some((c) => c.solo);
    this.channels.forEach((c, i) => {
      const audible = anySolo ? c.solo : !c.muted;
      const v = audible ? c.volume : 0;
      const g = this.gains[i];
      if (g && this.ctx) g.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
    });
    if (this.ctx && this.metroGain && this.countGain) {
      const mv = this.metronome.on ? this.metronome.volume : 0;
      this.metroGain.gain.setTargetAtTime(mv, this.ctx.currentTime, 0.02);
      // 카운트는 메트로놈을 꺼도 들리게 (음량만 따름, 0이면 기본값)
      this.countGain.gain.setTargetAtTime(this.metronome.volume || 0.6, this.ctx.currentTime, 0.02);
    }
    this.emit();
  }
}
