/** 4분음표 하나의 tick 수 (MuseScore 기본값). 파일의 <Division> 값을 따른다. */
export type Ticks = number;

export interface Lyric {
  /** 0부터 시작하는 절 번호 (MuseScore <no>) */
  verse: number;
  text: string;
  syllabic?: 'single' | 'begin' | 'middle' | 'end';
}

/** 악보에 적힌 음표 모양 (그리기용) */
export interface Notation {
  /** whole, half, quarter, eighth, 16th, ..., measure(온마디 쉼표) */
  durationType: string;
  dots: number;
  /** 잇단음표 (예: 셋잇단 = actual 3, normal 2) */
  tuplet?: { actual: number; normal: number; id: number };
}

export interface NoteEvent extends Notation {
  /** 악보 기준 절대 tick (반복 전개 전) */
  tick: Ticks;
  duration: Ticks;
  /** MIDI 음높이 (실음, concert pitch) */
  pitch: number;
  /** 0부터 시작하는 마디 번호 */
  measure: number;
  staff: number;
  voice: number;
  /** 음 이름 표기용 Tonal Pitch Class (14=C, 21=C#, 12=Bb ...) */
  tpc?: number;
  /** 같은 화음(Chord) 음표끼리 같은 값 */
  chordId: number;
  /** 기둥 방향 고정 (MuseScore에서 지정한 경우) */
  stemDirection?: 'up' | 'down';
  /** 음표머리 모양을 따로 지정한 경우 (MuseScore 이름: cross, diamond ...) */
  head?: string;
  tieToNext: boolean;
  tieFromPrev: boolean;
  /** 같은 화음(Chord) 안에서 첫 음표에만 가사를 붙인다 */
  lyrics: Lyric[];
}

export interface RestEvent extends Notation {
  tick: Ticks;
  duration: Ticks;
  measure: number;
  staff: number;
  voice: number;
  /** MuseScore에서 숨긴 쉼표 */
  hidden?: boolean;
}

export interface TextMark {
  tick: Ticks;
  measure: number;
  kind: 'rehearsal' | 'staffText' | 'tempoText';
  text: string;
}

export interface Volta {
  /** 시작 마디 (0부터) */
  startMeasure: number;
  /** 끝 마디 (포함) */
  endMeasure: number;
  endings: number[];
  /** 닫힌 괄호(끝 갈고리 있음)인지 */
  closed: boolean;
  text: string;
}

export interface Jump {
  text: string;
  jumpTo: string;
  playUntil: string;
  continueAt: string;
  playRepeats: boolean;
}

export interface Marker {
  label: string;
  text: string;
  /** Fine, To Coda 처럼 마디 끝에 붙는 표지 */
  isRight: boolean;
}

export interface MeasureInfo {
  index: number;
  tick: Ticks;
  length: Ticks;
  timeSig: { n: number; d: number };
  /** 조표: 플랫이면 음수, 샵이면 양수 (concert key) */
  keySig: number;
  startRepeat: boolean;
  /** 끝 도돌이표 반복 횟수 (없으면 0) */
  endRepeat: number;
  jumps: Jump[];
  markers: Marker[];
  sectionBreak: boolean;
  lineBreak: boolean;
  /** 마디 끝 세로줄 종류 (double, end, ...). 없으면 보통 세로줄 */
  endBarLine?: string;
  /** 화면에 표시되는 마디 번호 (MuseScore 기준, 1부터) */
  number: number;
}

/** 코드 기호 (예: B♭add9/D) */
export interface ChordSymbol {
  tick: Ticks;
  measure: number;
  staff: number;
  /** 근음 TPC */
  root?: number;
  /** 베이스음 TPC (분수 코드) */
  bass?: number;
  /** 근음 뒤에 붙는 부분 (m7, add9, sus4 ...) */
  name: string;
  /** 화면에 쓸 글자 */
  text: string;
}

export interface TempoChange {
  tick: Ticks;
  bpm: number;
}

export interface Part {
  id: string;
  name: string;
  instrumentId: string;
  /** 이 파트에 속한 보표 번호들 (0부터) */
  staves: number[];
  /** 드럼 악기표. 있으면 음높이를 음 이름이 아니라 타악기 종류(GM)로 다룬다 */
  drumset?: Map<number, DrumNote>;
}

/** 드럼 악기표의 한 줄 */
export interface DrumNote {
  /** 오선 위치: 맨 위 줄 0, 반 칸 아래로 갈수록 +1 */
  line: number;
  /** 음표머리: MuseScore 이름(normal, cross ...) 또는 SMuFL 기호 이름 */
  head: string;
  stem: 'up' | 'down';
}

export interface Score {
  title: string;
  composer: string;
  /** 작사 (MuseScore 메타 lyricist) */
  lyricist: string;
  /** 편곡 (MuseScore 메타 arranger) */
  arranger: string;
  /** 레퍼런스 버전: 제목 글상자의 꺾쇠·괄호 안 글자 (예: 일어나<알바스찬> → 알바스찬) */
  reference: string;
  museScoreVersion: string;
  programVersion: string;
  division: Ticks;
  parts: Part[];
  /** 보표별 음자리표 (MuseScore 표기: G, F, G8vb, C3, C4 ...) */
  staffClefs: string[];
  measures: MeasureInfo[];
  voltas: Volta[];
  tempos: TempoChange[];
  notes: NoteEvent[];
  rests: RestEvent[];
  marks: TextMark[];
  chords: ChordSymbol[];
  warnings: string[];
}
