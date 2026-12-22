/**
 * 구간 반복 카드: 악보에서 시작·끝 마디를 눌러 고르거나, 지금 송폼 구간을 그대로 반복한다.
 */
import { loopForMeasures, rangeOf, type LoopRange } from '../core/loop';
import type { Score } from '../core/types';
import type { PracticeHandle } from './practice';
import type { Section } from './songform';

/** t(초)가 들어 있는 송폼 구간을 반복 범위로 */
export function sectionRange(tl: PracticeHandle['timeline'], sections: Section[], t: number): (LoopRange & { label: string }) | null {
  let i = -1;
  sections.forEach((s, k) => {
    if (s.time <= t + 1e-6) i = k;
  });
  if (i < 0) return null;
  const orderAt = (time: number) => tl.measures.findIndex((m) => m.time >= time - 1e-6);
  const next = sections[i + 1];
  const to = next ? orderAt(next.time) - 1 : tl.measures.length - 1;
  return { ...rangeOf(tl, orderAt(sections[i].time), to), label: sections[i].label };
}

export interface LoopHandle {
  readonly on: boolean;
  /** t(초)가 들어 있는 송폼 구간을 반복 */
  loopSection(t: number): void;
}

export function mountLoop(card: HTMLElement, score: Score, practice: PracticeHandle, sections: Section[]): LoopHandle {
  const tl = practice.timeline;
  card.innerHTML = `
    <div class="card-head">
      <span class="card-label">구간 반복</span>
      <button class="lp-on" type="button" aria-pressed="false" disabled>꺼짐</button>
    </div>
    <div class="lp-btns">
      <button class="lp-pick" type="button" aria-pressed="false">마디 고르기</button>
      <button class="lp-sec" type="button">지금 송폼 반복</button>
      <button class="lp-ci" type="button" aria-pressed="false" title="반복할 때마다 4박 카운트">매번 4박</button>
    </div>
    <p class="lp-info" aria-live="polite"></p>`;
  const $ = <T extends HTMLElement>(sel: string) => card.querySelector<T>(sel)!;
  const onBtn = $<HTMLButtonElement>('.lp-on');
  const pickBtn = $<HTMLButtonElement>('.lp-pick');
  const ciBtn = $<HTMLButtonElement>('.lp-ci');
  const info = $('.lp-info');
  const HINT = '반복할 구간을 고르면 끊기지 않고 이어서 반복합니다.';

  let range: LoopRange | null = null;
  let label = '';
  let on = false;

  const num = (order: number) => score.measures[tl.measures[order].measure].number;
  function describe(r: LoopRange): string {
    const count = r.to - r.from + 1;
    const span = count === 1 ? `${num(r.from)}마디` : `${num(r.from)}~${num(r.to)}마디`;
    // 사이에 도돌이표나 점프가 있으면 악보에 보이는 것보다 길다
    const straight = tl.measures[r.to].measure - tl.measures[r.from].measure + 1 === count;
    return `${label ? `${label} · ` : ''}${span}${straight ? '' : ` (도돌이표 포함 ${count}마디 연주)`}`;
  }

  function show() {
    onBtn.disabled = !range;
    onBtn.setAttribute('aria-pressed', String(on));
    onBtn.textContent = on ? '켜짐' : '꺼짐';
    info.textContent = range ? describe(range) : HINT;
  }

  function apply(r: LoopRange, name = '') {
    range = r;
    label = name;
    on = true;
    practice.setLoop(r);
    show();
  }

  function stopPicking() {
    practice.pickMeasure(null);
    pickBtn.setAttribute('aria-pressed', 'false');
    pickBtn.textContent = '마디 고르기';
  }

  function startPicking() {
    pickBtn.setAttribute('aria-pressed', 'true');
    pickBtn.textContent = '취소';
    practice.pickMeasure('반복을 시작할 마디를 누르세요', (a) => {
      practice.pickMeasure(`${score.measures[a].number}마디부터 · 끝 마디를 누르세요`, (b) => {
        stopPicking();
        const r = loopForMeasures(tl, a, b, practice.position());
        if (r) apply(r);
        else info.textContent = '이 악보의 재생 순서에서는 두 마디가 이어지지 않아요. 다른 마디를 골라 주세요.';
      }, a);
    });
  }

  pickBtn.addEventListener('click', () => (pickBtn.getAttribute('aria-pressed') === 'true' ? stopPicking() : startPicking()));
  onBtn.addEventListener('click', () => {
    if (!range) return;
    on = !on;
    practice.setLoop(on ? range : null);
    show();
  });
  ciBtn.addEventListener('click', () => {
    const v = ciBtn.getAttribute('aria-pressed') !== 'true';
    ciBtn.setAttribute('aria-pressed', String(v));
    practice.setLoopCountIn(v);
  });

  const loopSection = (t: number) => {
    stopPicking();
    const r = sectionRange(tl, sections, t);
    if (r) apply(r, r.label);
  };
  $('.lp-sec').addEventListener('click', () => loopSection(practice.position()));
  show();
  return {
    get on() {
      return on;
    },
    loopSection,
  };
}
