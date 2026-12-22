/**
 * 연습 화면: 재생 막대(재생·정지·템포·위치), 파트 믹서(음량·뮤트·솔로), 악보 위 재생 커서.
 */
import { Player } from '../audio/player';
import type { Score } from '../core/types';
import type { RenderedScore } from '../render/renderScore';
import type { LoopRange } from '../core/loop';
import type { Timeline } from '../core/timeline';
import { createKnob, type KnobOptions } from './knob';

/** 연습 화면 손잡이: 호출하면 정리, seek로 위치 이동, setLoop로 구간 반복. 위치가 바뀔 때마다 root에 'practice:time'(detail=초) 이벤트 */
export type PracticeHandle = (() => void) & {
  seek(t: number): void;
  position(): number;
  setLoop(range: LoopRange | null): void;
  setLoopCountIn(on: boolean): void;
  /** 다음에 누르는 마디를 이동 대신 onPick으로 받는다 (null이면 취소). chosen 은 미리 표시할 마디 */
  pickMeasure(hint: string | null, onPick?: (measure: number) => void, chosen?: number): void;
  timeline: Timeline;
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function mountPractice(root: HTMLElement, score: Score, rendered: RenderedScore): PracticeHandle {
  const player = new Player(score);
  const tl = player.timeline;
  const baseBpm = Math.round(score.tempos[0]?.bpm ?? 120);
  // 40~180 BPM, 느린 곡도 원래 템포의 200%까지 올릴 수 있게
  const minBpm = Math.min(40, baseBpm);
  const maxBpm = Math.max(180, baseBpm * 2);

  root.innerHTML = `
    <div class="mixer">
      <div class="strips">
      ${player.channels
        .map(
          (c, i) => `
        <div class="strip" data-ch="${i}">
          <div class="knob-slot"></div>
          <span class="ch-name">${esc(c.name)}</span>
          <div class="strip-btns">
            <button class="ch-m" aria-pressed="false" title="이 파트 끄기">M</button>
            <button class="ch-s" aria-pressed="false" title="이 파트만 듣기">S</button>
          </div>
        </div>`,
        )
        .join('')}
        <div class="strip metro">
          <div class="knob-slot"></div>
          <span class="ch-name">메트로놈</span>
          <div class="strip-btns">
            <button class="mt-on" aria-pressed="${player.metronome.on}" title="메트로놈 켜기/끄기">${player.metronome.on ? 'ON' : 'OFF'}</button>
            <button class="mt-ci" aria-pressed="${player.countIn}" title="시작 전 4박 카운트">4박</button>
          </div>
        </div>
        <div class="strip tempo">
          <div class="knob-slot"></div>
          <span class="ch-name">템포</span>
          <span class="tempo-v">100%</span>
        </div>
      </div>
      <div class="tempo-row">
        <span class="tempo-l">템포</span>
        <button class="tp-dn" aria-label="템포 내리기">−5</button>
        <label class="tempo-in">♩=<input class="tempo-n" type="number" inputmode="numeric" min="${minBpm}" max="${maxBpm}" step="1" value="${baseBpm}" aria-label="BPM 직접 입력" /></label>
        <button class="tp-up" aria-label="템포 올리기">+5</button>
        <button class="tp-reset" title="악보 템포로 (♩=${baseBpm})">원래 ${baseBpm}</button>
      </div>
    </div>
    <div class="transport">
      <button class="t-mix" aria-pressed="true">믹서</button>
      <button class="t-stop" aria-label="처음으로">⏮</button>
      <input class="t-seek" type="range" min="0" max="${Math.ceil(tl.totalTime * 10)}" value="0" aria-label="재생 위치" />
      <span class="t-time">0:00 / ${fmt(tl.totalTime)}</span>
      <button class="t-play" aria-label="재생">▶</button>
    </div>
    <p class="t-status" hidden></p>`;

  const $ = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
  const playBtn = $<HTMLButtonElement>('.t-play');
  const seek = $<HTMLInputElement>('.t-seek');
  const timeEl = $<HTMLSpanElement>('.t-time');
  const status = $<HTMLParagraphElement>('.t-status');
  const mixer = $<HTMLDivElement>('.mixer');

  // 각 줄(SVG)에 커서 막대와 마디 강조 칸을 하나씩 준비
  const cursors = rendered.systems.map((svg) => {
    const hl = document.createElementNS(SVG_NS, 'rect');
    hl.setAttribute('class', 'measure-hl');
    hl.setAttribute('visibility', 'hidden');
    const line = document.createElementNS(SVG_NS, 'rect');
    line.setAttribute('class', 'cursor');
    line.setAttribute('width', '3');
    line.setAttribute('visibility', 'hidden');
    svg.insertBefore(hl, svg.firstChild);
    svg.appendChild(line);
    return { hl, line };
  });
  let lastSystem = -1;
  let picking: ((measure: number) => void) | null = null;

  /** 반복 구간(또는 고르는 중인 마디)을 악보에 칠하고 양 끝에 세로 막대를 긋는다 */
  let shades: SVGElement[] = [];
  function shade(measures: number[], first?: number, last?: number) {
    shades.forEach((el) => el.remove());
    shades = [];
    const rect = (mi: number, x: number, width: number, cls: string) => {
      const box = rendered.measureBoxes[mi];
      const el = document.createElementNS(SVG_NS, 'rect');
      el.setAttribute('class', cls);
      el.setAttribute('x', String(x));
      el.setAttribute('y', String(box.top));
      el.setAttribute('width', String(width));
      el.setAttribute('height', String(box.bottom - box.top));
      const svg = rendered.systems[box.system];
      svg.insertBefore(el, svg.firstChild);
      shades.push(el);
    };
    for (const mi of new Set(measures)) {
      const box = rendered.measureBoxes[mi];
      if (box) rect(mi, box.x, box.width, 'loop-hl');
    }
    const a = first === undefined ? undefined : rendered.measureBoxes[first];
    const b = last === undefined ? undefined : rendered.measureBoxes[last];
    if (a) rect(first!, a.x, 5, 'loop-edge');
    if (b) rect(last!, b.x + b.width - 5, 5, 'loop-edge');
  }
  const loopMeasures = (r: LoopRange) => tl.measures.slice(r.from, r.to + 1).map((m) => m.measure);
  let loopRange: LoopRange | null = null;
  const shadeLoop = () => {
    if (!loopRange) return shade([]);
    const ms = loopMeasures(loopRange);
    shade(ms, ms[0], ms[ms.length - 1]);
  };

  function locate(t: number) {
    // 지금 시각이 펼친 순서의 몇 번째 마디인지 (이진 탐색)
    const ms = tl.measures;
    let lo = 0;
    let hi = ms.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ms[mid].time <= t) lo = mid;
      else hi = mid - 1;
    }
    return ms[lo];
  }

  function drawCursor(t: number) {
    root.dispatchEvent(new CustomEvent('practice:time', { detail: t }));
    if (!tl.measures.length) return;
    const pm = locate(t);
    const box = rendered.measureBoxes[pm.measure];
    if (!box) return;
    const m = score.measures[pm.measure];
    const frac = pm.duration > 0 ? Math.min(1, Math.max(0, (t - pm.time) / pm.duration)) : 0;
    const tick = frac * m.length;
    // 음표 위치를 따라가며 사이를 이어 준다
    const pts = [{ tick: 0, x: box.noteStartX }, ...box.ticks.filter((p) => p.tick > 0), { tick: m.length, x: box.noteEndX }];
    if (box.ticks[0]?.tick === 0) pts[0].x = box.ticks[0].x;
    let x = box.noteStartX;
    for (let i = 0; i < pts.length - 1; i++) {
      if (tick >= pts[i].tick && tick <= pts[i + 1].tick) {
        const f = (tick - pts[i].tick) / Math.max(1, pts[i + 1].tick - pts[i].tick);
        x = pts[i].x + f * (pts[i + 1].x - pts[i].x);
        break;
      }
    }
    cursors.forEach((c, i) => {
      const on = i === box.system;
      c.line.setAttribute('visibility', on ? 'visible' : 'hidden');
      c.hl.setAttribute('visibility', on ? 'visible' : 'hidden');
    });
    const c = cursors[box.system];
    c.line.setAttribute('x', String(x - 1));
    c.line.setAttribute('y', String(box.top));
    c.line.setAttribute('height', String(box.bottom - box.top));
    c.hl.setAttribute('x', String(box.x));
    c.hl.setAttribute('y', String(box.top));
    c.hl.setAttribute('width', String(box.width));
    c.hl.setAttribute('height', String(box.bottom - box.top));
    if (box.system !== lastSystem && player.playing && !picking) {
      // 악보 칸(스크롤 프레임) 안에서 지금 줄이 보이도록 넘긴다
      const svg = rendered.systems[box.system];
      const frame = svg.closest<HTMLElement>('.stage');
      const target = svg.closest<HTMLElement>('.system') ?? svg;
      const r = target.getBoundingClientRect();
      const f = frame?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
      if (r.top < f.top + 8 || r.bottom > f.bottom - 8) {
        (frame ?? window).scrollBy({ top: r.top - f.top, behavior: 'smooth' });
      }
    }
    lastSystem = box.system;
  }

  function refresh() {
    const t = player.position();
    playBtn.textContent = player.playing ? '⏸' : '▶';
    playBtn.setAttribute('aria-label', player.playing ? '일시정지' : '재생');
    const cd = player.countdown();
    timeEl.textContent = cd > 0 ? `카운트 ${5 - cd} …` : `${fmt(t / player.rate)} / ${fmt(tl.totalTime / player.rate)}`;
    timeEl.classList.toggle('counting', cd > 0);
    if (document.activeElement !== seek) seek.value = String(Math.round(t * 10));
    drawCursor(t);
  }

  let raf = 0;
  const loop = () => {
    refresh();
    raf = player.playing ? requestAnimationFrame(loop) : 0;
  };
  player.onChange(() => {
    if (!raf) raf = requestAnimationFrame(loop);
  });

  playBtn.addEventListener('click', async () => {
    if (player.playing) {
      player.pause();
      return;
    }
    try {
      status.hidden = false;
      status.textContent = '소리를 준비하는 중…';
      await player.ensureAudio((d, n) => (status.textContent = `소리를 준비하는 중… ${d}/${n}`));
      status.hidden = true;
      player.play();
    } catch (e) {
      status.hidden = false;
      status.textContent = e instanceof Error ? e.message : String(e);
    }
  });
  $<HTMLButtonElement>('.t-stop').addEventListener('click', () => player.stop());
  seek.addEventListener('input', () => {
    drawCursor(Number(seek.value) / 10);
  });
  seek.addEventListener('change', () => player.seek(Number(seek.value) / 10));
  $<HTMLButtonElement>('.t-mix').addEventListener('click', (ev) => {
    mixer.hidden = !mixer.hidden;
    (ev.currentTarget as HTMLElement).setAttribute('aria-pressed', String(!mixer.hidden));
  });

  // 노브는 좌우로 끌어 조절, 위아래로 쓸면 화면 스크롤 (두 번 누르면 기본값)
  const mountKnob = (host: Element, opts: KnobOptions) => {
    const k = createKnob(opts);
    host.querySelector('.knob-slot')!.replaceWith(k.el);
    return k;
  };

  root.querySelectorAll<HTMLDivElement>('.strip[data-ch]').forEach((row) => {
    const ch = player.channels[Number(row.dataset.ch)];
    const m = row.querySelector<HTMLButtonElement>('.ch-m')!;
    const s = row.querySelector<HTMLButtonElement>('.ch-s')!;
    const def = Math.round(ch.volume * 100);
    mountKnob(row, {
      min: 0, max: 100, value: def, defaultValue: def, label: `${ch.name} 음량`,
      onInput: (v) => {
        ch.volume = v / 100;
        player.applyMix();
      },
    });
    m.addEventListener('click', () => {
      ch.muted = !ch.muted;
      m.setAttribute('aria-pressed', String(ch.muted));
      player.applyMix();
    });
    s.addEventListener('click', () => {
      ch.solo = !ch.solo;
      s.setAttribute('aria-pressed', String(ch.solo));
      player.applyMix();
    });
  });

  const tempoN = $<HTMLInputElement>('.tempo-n');
  const tempoV = $<HTMLSpanElement>('.tempo-v');
  const clampBpm = (b: number) => Math.min(maxBpm, Math.max(minBpm, Math.round(b)));
  const showBpm = (b: number) => {
    if (document.activeElement !== tempoN) tempoN.value = String(b);
    tempoV.textContent = `${Math.round((b / baseBpm) * 100)}%`;
  };
  const tempoKnob = mountKnob($('.strip.tempo'), {
    min: minBpm, max: maxBpm, value: baseBpm, defaultValue: baseBpm, label: '재생 속도 (BPM)',
    onInput: (v) => showBpm(v),
    onChange: (v) => setBpm(v),
  });
  const setBpm = (b: number) => {
    const bpm = clampBpm(b);
    tempoKnob.value = bpm;
    showBpm(bpm);
    tempoN.value = String(bpm);
    if (Math.abs(player.rate - bpm / baseBpm) > 1e-9) player.setRate(bpm / baseBpm);
  };
  tempoN.addEventListener('change', () => {
    const v = Number(tempoN.value);
    setBpm(Number.isFinite(v) && tempoN.value.trim() !== '' ? v : player.rate * baseBpm);
  });
  tempoN.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') tempoN.blur();
  });
  tempoN.addEventListener('focus', () => tempoN.select());
  $<HTMLButtonElement>('.tp-dn').addEventListener('click', () => setBpm(Math.round(player.rate * baseBpm) - 5));
  $<HTMLButtonElement>('.tp-up').addEventListener('click', () => setBpm(Math.round(player.rate * baseBpm) + 5));
  $<HTMLButtonElement>('.tp-reset').addEventListener('click', () => setBpm(baseBpm));

  // 메트로놈: 켜기/끄기, 시작 전 카운트, 음량
  const metroStrip = $<HTMLDivElement>('.strip.metro');
  const mtOn = $<HTMLButtonElement>('.mt-on');
  const mtCi = $<HTMLButtonElement>('.mt-ci');
  const mtDef = Math.round(player.metronome.volume * 100);
  const metroKnob = mountKnob(metroStrip, {
    min: 0, max: 100, value: mtDef, defaultValue: mtDef, label: '메트로놈 음량',
    onInput: (v) => {
      player.metronome.volume = v / 100;
      player.applyMix();
    },
  });
  metroKnob.setDimmed(!player.metronome.on);
  mtOn.addEventListener('click', () => {
    player.metronome.on = !player.metronome.on;
    mtOn.setAttribute('aria-pressed', String(player.metronome.on));
    mtOn.textContent = player.metronome.on ? 'ON' : 'OFF';
    metroKnob.setDimmed(!player.metronome.on);
    player.applyMix();
  });
  mtCi.addEventListener('click', () => {
    player.countIn = !player.countIn;
    mtCi.setAttribute('aria-pressed', String(player.countIn));
  });

  // 악보의 마디를 누르면 그 마디부터 (지금 위치 이후 처음 나오는 차례로)
  rendered.systems.forEach((svg, si) => {
    // svg는 그려진 선·음표 위에서만 눌리므로, 빈 곳도 눌리게 감싼 칸에서 받는다
    svg.parentElement!.addEventListener('click', (ev) => {
      const r = svg.getBoundingClientRect();
      const x = ((ev.clientX - r.left) / r.width) * rendered.systemWidth;
      const mi = rendered.measureBoxes.findIndex((b) => b && b.system === si && x >= b.x && x < b.x + b.width);
      if (mi < 0) return;
      if (picking) {
        picking(mi);
        return;
      }
      const now = player.position();
      const occ = tl.measures.filter((pm) => pm.measure === mi);
      if (!occ.length) return;
      const next = occ.find((pm) => pm.time > now + 0.01) ?? occ[0];
      player.seek(next.time);
      drawCursor(next.time);
    });
  });

  drawCursor(0);
  const unmount = () => {
    player.pause();
    cancelAnimationFrame(raf);
  };
  return Object.assign(unmount, {
    seek(t: number) {
      player.seek(t);
      drawCursor(t);
    },
    position: () => player.position(),
    setLoop(range: LoopRange | null) {
      loopRange = range;
      shadeLoop();
      player.setLoop(range);
      drawCursor(player.position());
    },
    setLoopCountIn(on: boolean) {
      player.loopCountIn = on;
    },
    pickMeasure(hint: string | null, onPick?: (measure: number) => void, chosen?: number) {
      picking = hint && onPick ? onPick : null;
      status.hidden = !picking;
      status.textContent = hint ?? '';
      status.classList.toggle('picking', !!picking);
      if (chosen !== undefined) shade([chosen], chosen);
      else if (picking) shade([]);
      else shadeLoop();
      if (picking) rendered.systems[0]?.closest('.stage')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
    timeline: tl,
  });
}
