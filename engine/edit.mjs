// 쇼츠 편집 계획(컷·줌·티저) → 렌더링할 샷 목록과 시간 변환.
// 계획의 시간은 모두 다시보기 전체 시간 기준(클립 구간을 옮겨도 어긋나지 않게).

export const EDIT_OPTS = {cuts: true, zooms: true, emphasis: true, captions: true, sfx: true, effects: true, chats: true, teaser: true, hook: true, outro: true, progress: true, bgm: true}
export const SFX_KINDS = ['pop', 'whoosh', 'ding', 'boing', 'impact', 'tada', 'dun', 'record', 'huh']
export const CAPTION_STYLES = ['impact', 'shake', 'big', 'small', 'note', 'thought', 'label']
export const COLORS = ['yellow', 'red', 'cyan', 'green', 'pink']
// 화면 효과: 흔들림, 번쩍, 흑백, 빨간 화면(분노), 흐림(몽롱), 집중선, 글리치, 어둡게(스포트라이트)
export const EFFECT_KINDS = ['shake', 'flash', 'gray', 'red', 'blur', 'lines', 'glitch', 'dark']
export const EFFECT_TARGETS = ['all', 'cam', 'game']
// 색 이름 → 색상 코드 (자막 강조 색 등)
export const NAMED_COLORS = {white: '#FFFFFF', yellow: '#FFE100', red: '#FF4D4D', cyan: '#4DD9FF', green: '#7CFF6B', pink: '#FF6BD5', orange: '#FF9A2E', black: '#000000'}

// '#RRGGBB'·'#RGB'·색 이름 → '#RRGGBB' (알 수 없으면 null)
export function hexColor(v) {
  if (!v) return null
  const s = String(v).trim()
  if (NAMED_COLORS[s.toLowerCase()]) return NAMED_COLORS[s.toLowerCase()]
  let m = s.match(/^#?([0-9a-f]{6})$/i)
  if (m) return '#' + m[1].toUpperCase()
  m = s.match(/^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i)
  if (m) return ('#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3]).toUpperCase()
  return null
}

const MIN_PIECE = 0.2 // 이보다 짧게 남는 조각은 버린다

export function opts(clip) {
  const e = clip.edit
  if (!e || e.on === false) return Object.fromEntries(Object.keys(EDIT_OPTS).map(k => [k, false]))
  return {...EDIT_OPTS, ...(e.opts || {})}
}

// 구간들을 합치고 [a, b] 안으로 자른다
export function mergeRanges(list, a, b) {
  const rs = list.map(r => [Math.max(a, r.start), Math.min(b, r.end)]).filter(([x, y]) => y - x > 0.01).sort((x, y) => x[0] - y[0])
  const out = []
  for (const r of rs) {
    const last = out.at(-1)
    if (last && r[0] <= last[1] + 0.01) last[1] = Math.max(last[1], r[1])
    else out.push([...r])
  }
  return out
}

// 클립에서 컷을 뺀 남는 조각들
export function keepPieces(start, end, cuts) {
  const cs = mergeRanges(cuts, start, end)
  const out = []
  let t = start
  for (const [a, b] of cs) {
    if (a - t >= MIN_PIECE) out.push([t, a])
    t = b
  }
  if (end - t >= MIN_PIECE) out.push([t, end])
  return out.length ? out : [[start, end]]
}

// 렌더링 타임라인
export function buildTimeline(clip) {
  const o = opts(clip)
  const e = clip.edit || {}
  const pieces = keepPieces(clip.start, clip.end, o.cuts ? e.cuts || [] : [])
  const zooms = o.zooms ? (e.zooms || []).filter(z => z.end > z.start && z.scale > 1.01) : []
  const zoomAt = t => zooms.find(z => t >= z.start && t < z.end) || null

  const shots = []
  // 조각을 줌 경계에서 다시 나눈다
  const split = ([a, b], kind) => {
    const cuts = [a, b, ...zooms.flatMap(z => [z.start, z.end]).filter(x => x > a && x < b)].sort((x, y) => x - y)
    for (let i = 0; i + 1 < cuts.length; i++) {
      const [x, y] = [cuts[i], cuts[i + 1]]
      if (y - x < 0.04) continue
      const z = zoomAt((x + y) / 2)
      shots.push({start: x, end: y, zoom: z ? {scale: z.scale, x: z.x, y: z.y} : null, kind})
    }
  }
  let teaser = null
  const tz = e.teaser
  if (o.teaser && tz && tz.end - tz.start >= 0.8 && tz.end - tz.start <= 4.5 && tz.start >= clip.start - 0.01 && tz.end <= clip.end + 0.01) {
    teaser = {start: tz.start, end: tz.end}
    split([teaser.start, teaser.end], 'teaser')
  }
  const teaserDur = teaser ? teaser.end - teaser.start : 0
  for (const p of pieces) split(p, 'main')
  // 같은 줌이 이어지는 샷은 합친다 (불필요한 탐색을 줄인다)
  const merged = []
  for (const s of shots) {
    const last = merged.at(-1)
    if (last && last.kind === s.kind && Math.abs(last.end - s.start) < 0.01 && JSON.stringify(last.zoom) === JSON.stringify(s.zoom)) last.end = s.end
    else merged.push({...s})
  }

  const offsets = []
  let acc = teaserDur
  for (const [a, b] of pieces) { offsets.push(acc); acc += b - a }
  const duration = acc

  // 본편 시간 → 출력 시간. 잘린 곳이면 null
  const mapMain = t => {
    for (let i = 0; i < pieces.length; i++) {
      const [a, b] = pieces[i]
      if (t >= a - 1e-6 && t <= b + 1e-6) return offsets[i] + Math.min(b, Math.max(a, t)) - a
    }
    return null
  }
  // 잘린 곳이면 앞/뒤 조각 경계로 붙인다
  const snap = (t, dir) => {
    const m = mapMain(t)
    if (m != null) return m
    if (dir > 0) { const i = pieces.findIndex(([a]) => a > t); return i < 0 ? duration : offsets[i] }
    for (let i = pieces.length - 1; i >= 0; i--) if (pieces[i][1] < t) return offsets[i] + pieces[i][1] - pieces[i][0]
    return teaserDur
  }
  // 원본 구간 [a, b] → 출력에서 보이는 구간들 (티저 + 본편)
  const spans = (a, b, {teaserToo = true} = {}) => {
    const out = []
    if (teaser && teaserToo) {
      const x = Math.max(a, teaser.start), y = Math.min(b, teaser.end)
      if (y - x > 0.05) out.push([x - teaser.start, y - teaser.start])
    }
    const x = snap(a, 1), y = snap(b, -1)
    if (y - x > 0.08) out.push([x, y])
    return out
  }
  return {shots: merged, pieces, teaser, teaserDur, duration, mapMain, spans}
}

// 화면 효과 → 출력 시간 구간 목록 (티저에 걸치면 티저에서도 나온다)
export function effectEvents(clip, tl = buildTimeline(clip)) {
  if (!opts(clip).effects) return []
  const split = clip.layout === 'split' && clip.cam
  const out = []
  for (const e of clip.edit?.effects || []) {
    if (!EFFECT_KINDS.includes(e.kind) || !(e.end > e.start)) continue
    const target = split && EFFECT_TARGETS.includes(e.target) ? e.target : 'all'
    for (const [a, b] of tl.spans(e.start, e.end)) out.push({start: +a.toFixed(3), end: +b.toFixed(3), kind: e.kind, target})
  }
  return out.sort((x, y) => x.start - y.start)
}
