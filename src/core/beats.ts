/**
 * 메트로놈 박. MuseScore 4 재생 규칙(playbackeventsrenderer.cpp, sig.h)과 같은 간격으로 친다.
 * - 6/8·9/8·12/8은 점음표 박이 분당 60 이상이면 점음표마다, 더 느리면 8분음표마다
 * - 못갖춘마디나 둘로 나뉜 마디는 박자표가 아니라 실제 길이만큼만
 */
import type { MeasureInfo, Score } from './types';

export interface Beat {
  /** 마디 시작부터의 tick */
  offset: number;
  /** 큰 마디의 첫 박 */
  accent: boolean;
}

const fullLength = (m: MeasureInfo, division: number) => (m.timeSig.n * division * 4) / m.timeSig.d;

/** 한 박의 tick 수 */
export function beatTicks(score: Score, measure: number): number {
  const m = score.measures[measure];
  const unit = (score.division * 4) / m.timeSig.d;
  if (m.timeSig.n <= 3 || m.timeSig.n % 3 !== 0) return unit;
  let bpm = score.tempos[0]?.bpm ?? 120;
  for (const t of score.tempos) if (t.tick <= m.tick) bpm = t.bpm;
  const dotted = unit * 3;
  return (bpm * score.division) / dotted >= 60 - 1e-6 ? dotted : unit;
}

/** 마디마다, 온전한 한 마디 안에서 어디부터 시작하는지(tick). 3박+1박으로 나뉜 마디의 뒤쪽은 3박 */
export function barPhases(score: Score): number[] {
  const phases: number[] = [];
  score.measures.forEach((m, i) => {
    const full = fullLength(m, score.division);
    const prev = score.measures[i - 1];
    let phase = 0;
    if (m.length < full) {
      const carried = prev ? phases[i - 1] + prev.length : 0;
      const prevShort = !!prev && prev.length < fullLength(prev, score.division);
      if (prevShort && carried + m.length <= full) phase = carried;
      else if (!prev || prev.lineBreak || prev.sectionBreak || m.number === prev.number) phase = full - m.length;
    }
    phases.push(phase);
  });
  return phases;
}

export function measureBeats(score: Score, measure: number, phase: number): Beat[] {
  const step = beatTicks(score, measure);
  const out: Beat[] = [];
  const first = (step - (phase % step)) % step;
  for (let offset = first; offset < score.measures[measure].length; offset += step) {
    out.push({ offset, accent: phase + offset === 0 });
  }
  return out;
}
