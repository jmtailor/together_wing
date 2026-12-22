/**
 * 구간 반복 범위. 악보에서 고른 마디를 펼친 연주 순서(timeline) 위의 구간으로 바꾼다.
 */
import type { PlayedMeasureTime, Timeline } from './timeline';

export interface LoopRange {
  /** 펼친 순서 위치 (끝 포함) */
  from: number;
  to: number;
  start: number;
  end: number;
}

export function rangeOf(tl: Timeline, from: number, to: number): LoopRange {
  const last = tl.measures[to];
  return { from, to, start: tl.measures[from].time, end: last.time + last.duration };
}

/**
 * 마디 a~b(순서 무관)를 반복할 구간. 같은 마디가 도돌이표·D.S.로 여러 번 나오면
 * 가장 짧게 이어지는 곳을 고르고, 길이가 같으면 지금 위치(now)부터 가장 먼저 나오는 곳을 고른다.
 */
export function loopForMeasures(tl: Timeline, a: number, b: number, now = 0): LoopRange | null {
  const first = Math.min(a, b);
  const last = Math.max(a, b);
  let best: LoopRange | null = null;
  const ended = (r: LoopRange) => r.end <= now + 1e-6;
  const better = (r: LoopRange, o: LoopRange) => {
    const len = r.to - r.from - (o.to - o.from);
    return len !== 0 ? len < 0 : ended(o) && !ended(r);
  };
  let from = -1;
  tl.measures.forEach((pm: PlayedMeasureTime, i) => {
    if (pm.measure === first) from = i;
    if (pm.measure === last && from >= 0) {
      const r = rangeOf(tl, from, i);
      if (!best || better(r, best)) best = r;
    }
  });
  return best;
}
