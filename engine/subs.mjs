// 쇼츠용 ASS 자막 (1080x1920): 제목, 훅·엔딩 문구, 말 자막(튀어나오는 효과·강조 색·소리 자막), 밈·상황 효과 자막,
// 진행 바, 위/아래 꾸미기 공간의 글자. 시간은 편집 타임라인(edit.mjs)의 출력 시간으로 바꿔서 쓴다.
import {buildTimeline, opts, hexColor} from './edit.mjs'

const ts = s => {
  s = Math.max(0, s)
  const cs = Math.round(s * 100)
  const h = Math.floor(cs / 360000), m = Math.floor(cs % 360000 / 6000), sec = (cs % 6000) / 100
  return `${h}:${String(m).padStart(2, '0')}:${sec.toFixed(2).padStart(5, '0')}`
}
const esc = t => String(t).replace(/\\/g, '＼').replace(/[{}]/g, m => (m === '{' ? '｛' : '｝')).replace(/\r?\n/g, '\\N')
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
const W = 1080, H = 1920

// 한 줄이 너무 길면 가운데 가까운 띄어쓰기에서 두 줄로
export function wrap(text, max = 14) {
  const t = String(text).trim()
  if (t.length <= max || t.includes('\n')) return t
  const mid = t.length / 2
  let best = -1
  for (let i = 0; i < t.length; i++) if (t[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i
  return best > 0 ? t.slice(0, best) + '\n' + t.slice(best + 1) : t
}

// ASS 색은 &HBBGGRR& (색 이름이나 #RRGGBB를 받는다)
const bgr = hex => hex.slice(5, 7) + hex.slice(3, 5) + hex.slice(1, 3)
export function assColor(v, fallback = '#FFFFFF') {
  return '&H' + bgr(hexColor(v) || hexColor(fallback) || '#FFFFFF') + '&'
}
// 스타일 줄용 &HAABBGGRR (alpha 00=불투명)
const styleColor = (v, alpha = '00') => '&H' + alpha + bgr(hexColor(v) || '#FFFFFF')
export const COLOR = {white: '&HFFFFFF&', yellow: '&H00E1FF&', red: '&H4D4DFF&', cyan: '&HFFD94D&', green: '&H6BFF7C&', pink: '&HD56BFF&'}

// color/outline은 사용자가 고른 색(clip.sub_color, clip.sub_outline)이 없을 때의 기본값
export const STYLES = {
  basic: {font: 'Malgun Gothic', size: 86, color: '#FFFFFF', outline: '#000000', outlineAlpha: '00', bord: 7, shadow: 2},
  yellow: {font: 'Malgun Gothic', size: 88, color: '#FFE100', outline: '#000000', outlineAlpha: '00', bord: 8, shadow: 2},
  box: {font: 'Malgun Gothic', size: 80, color: '#FFFFFF', outline: '#000000', outlineAlpha: '60', bord: 18, shadow: 0, boxed: true},
}

// 이 클립의 자막 색 (#RRGGBB)
export function subColors(clip) {
  const st = STYLES[clip.sub_style] || STYLES.basic
  return {text: hexColor(clip.sub_color) || st.color, outline: hexColor(clip.sub_outline) || st.outline}
}

// ---------------------------------------------------------------- 자막 상자 (모든 자막 종류마다 상자 넣기·빼기·투명도·색)
// clip.boxes[종류] = {mode: 'auto'(기본 모양) | 'box'(상자 넣기) | 'none'(상자 빼기), alpha: 투명도 0~100(%) | null(기본), color: '#RRGGBB' | null}
export const BOX_CATS = {sub: ['Sub'], title: ['Title'], hook: ['Hook'], caption: ['Impact', 'Shake', 'Big', 'Small', 'Note', 'Thought', 'Label'], chat: ['ChatBox'], band: ['BandBox']}
const STYLE_FIELDS = ['Name', 'Fontname', 'Fontsize', 'PrimaryColour', 'SecondaryColour', 'OutlineColour', 'BackColour', 'Bold', 'Italic', 'Underline', 'StrikeOut',
  'ScaleX', 'ScaleY', 'Spacing', 'Angle', 'BorderStyle', 'Outline', 'Shadow', 'Alignment', 'MarginL', 'MarginR', 'MarginV', 'Encoding']
const NEW_BOX_ALPHA = 40 // 상자를 새로 넣을 때 기본 투명도(%)
const pctHex = pct => Math.round(clamp(pct, 0, 100) * 255 / 100).toString(16).toUpperCase().padStart(2, '0')
export function boxSetting(clip, cat) {
  const b = clip.boxes?.[cat] || {}
  const a = b.alpha === null || b.alpha === undefined || b.alpha === '' ? null : Number(b.alpha)
  return {mode: ['box', 'none'].includes(b.mode) ? b.mode : 'auto', alpha: Number.isFinite(a) ? clamp(a, 0, 100) : null, color: hexColor(b.color)}
}

// 스타일 줄 하나에 상자 설정을 적용한다. 상자를 빼면(또는 완전 투명) 글자가 묻히지 않게 상자 색으로 테두리를 둘러 준다
function styleWithBox(line, clip) {
  if (!line.startsWith('Style: ')) return line
  const f = line.slice(7).split(',')
  const s = Object.fromEntries(STYLE_FIELDS.map((k, i) => [k, f[i]]))
  const cat = Object.keys(BOX_CATS).find(k => BOX_CATS[k].includes(s.Name))
  if (!cat) return line
  const b = boxSetting(clip, cat)
  if (b.mode === 'auto' && b.alpha === null && !b.color) return line
  const was = s.BorderStyle === '3'
  const oc = s.OutlineColour // &HAABBGGRR
  const boxHex = b.color || (was ? '#' + oc.slice(8, 10) + oc.slice(6, 8) + oc.slice(4, 6) : '#000000')
  const boxed = (b.mode === 'box' || (b.mode === 'auto' && was)) && b.alpha !== 100
  if (boxed) {
    if (!was) { s.BorderStyle = '3'; s.Outline = String(Math.round(Number(s.Fontsize) * 0.2)); s.Shadow = '0' }
    const alpha = b.alpha !== null ? pctHex(b.alpha) : was ? oc.slice(2, 4) : pctHex(NEW_BOX_ALPHA)
    s.OutlineColour = '&H' + alpha + bgr(boxHex)
  } else if (was) {
    s.BorderStyle = '1'
    s.Outline = String(Math.max(4, Math.round(Number(s.Fontsize) * 0.09)))
    s.OutlineColour = '&H00' + bgr(boxHex)
    s.Shadow = '2'
  } else if (b.color && b.mode !== 'none') return line // 상자가 없는 모양에서 색만 고른 경우는 그대로
  return 'Style: ' + STYLE_FIELDS.map(k => s[k]).join(',')
}

// 상자 설정을 모든 스타일에 적용하고, 글자를 나타나게 하는 \alpha 태그가 상자까지 불투명하게 만들지 않도록 고친다
function finishLines(lines, clip) {
  const out = lines.map(l => styleWithBox(l, clip))
  const alphas = {}
  for (const l of out) if (l.startsWith('Style: ')) {
    const f = l.slice(7).split(',')
    alphas[f[0]] = {o: f[5].slice(2, 4), b: f[6].slice(2, 4)}
  }
  const max = (h, m) => (parseInt(h, 16) > parseInt(m, 16) ? h : m)
  return out.map(l => {
    if (!l.startsWith('Dialogue: ')) return l
    const style = l.split(',')[3]
    const a = alphas[style]
    if (!a || (a.o === '00' && a.b === '00')) return l
    return l.replace(/\\alpha&H00&/g, `\\1a&H00&\\3a&H${a.o}&\\4a&H${a.b}&`)
      .replace(/\\alpha&H50&/g, `\\1a&H50&\\3a&H${max(a.o, '50')}&\\4a&H${max(a.b, '50')}&`)
  })
}

// ---------------------------------------------------------------- 위/아래 꾸미기 공간
// 공간 높이(4의 배수)와 영상이 들어가는 영역
export function bandArea(clip) {
  const b = clip.band
  if (!b?.on) return {bh: 0, vy0: 0, vh: H}
  const bh = Math.round(clamp(Number(b.size) || 0.16, 0.06, 0.4) * H / 4) * 4
  return {bh, vy0: b.pos === 'top' ? bh : 0, vh: H - bh, pos: b.pos === 'top' ? 'top' : 'bottom'}
}

// 위아래 분할에서 원본 위치가 캠 쪽인지. 캠 바로 바깥(머리 위에 붙인 자막 등)도 캠으로 보고 캠 안으로 당긴 위치를 준다
export function camPoint(clip, x, y) {
  const cam = clip.layout === 'split' && clip.cam
  if (!cam) return null
  const mx = cam.w * 0.25, my = cam.h * 0.25
  if (x < cam.x - mx || x > cam.x + cam.w + mx || y < cam.y - my || y > cam.y + cam.h + my) return null
  return [clamp(x, cam.x, cam.x + cam.w), clamp(y, cam.y, cam.y + cam.h)]
}

// 원본 화면 위치(0~1) → 출력 화면 위치 (줌은 무시한 대략값). 원본은 16:9로 본다
export function srcToOut(clip, x, y) {
  const {vy0, vh} = bandArea(clip)
  const SA = 16 / 9
  const region = (r, ow, oh) => {
    // media.py crop_args와 같은 방식: 영역을 출력 비율로 가운데 기준 자른다
    let rx = r.x * SA, ry = r.y, rw = r.w * SA, rh = r.h
    if (rw / rh > ow / oh) { const nw = rh * ow / oh; rx += (rw - nw) / 2; rw = nw } else { const nh = rw * oh / ow; ry += (rh - nh) / 2; rh = nh }
    return {rx: rx / SA, ry, rw: rw / SA, rh}
  }
  if (clip.layout === 'split' && clip.cam) {
    const top = Math.round((clip.split_ratio ?? 0.4) * vh)
    const cp = camPoint(clip, x, y)
    if (cp) [x, y] = cp
    const [r, oy0, oh] = cp ? [clip.cam, vy0, top] : [clip.game || {x: 0, y: 0, w: 1, h: 1}, vy0 + top, vh - top]
    const q = region(r, W, oh)
    return [(x - q.rx) / q.rw * W, oy0 + (y - q.ry) / q.rh * oh]
  }
  if (clip.layout === 'fit') {
    const fh = W / SA
    const fy0 = vy0 + (clip.fit_y ?? 0.5) * (vh - fh)
    return [x * W, fy0 + y * fh]
  }
  const cw = Math.min(1, (W / vh) / SA) // 세로로 자른 폭 (원본 폭 대비)
  const left = clamp((clip.crop_x ?? 0.5) - cw / 2, 0, 1 - cw)
  return [(x - left) / cw * W, vy0 + y * vh]
}

// 원본 위치(0~1)의 대상이 쇼츠 화면에 실제로 보이는지. 보이면 출력 좌표와 그 대상이 있는 영역 [y0, 높이],
// 잘려 나가 안 보이면 null (위아래 분할에서 게임 화면 양옆이 잘리는 경우 등)
export function srcVisible(clip, x, y) {
  const [ox, oy] = srcToOut(clip, x, y)
  const {vy0, vh} = bandArea(clip)
  let [y0, h] = [vy0, vh]
  if (clip.layout === 'split' && clip.cam) {
    ;[y0, h] = panelRect(clip, camPoint(clip, x, y) ? 'cam' : 'game')
  } else if (clip.layout === 'fit') {
    const fh = W / (16 / 9)
    y0 = vy0 + (clip.fit_y ?? 0.5) * (vh - fh); h = fh
  }
  const mx = W * 0.03, my = h * 0.03 // 가장자리에 살짝 걸친 정도는 보이는 것으로
  if (ox < -mx || ox > W + mx || oy < y0 - my || oy > y0 + h + my) return null
  return {x: ox, y: oy, y0, h}
}

// 소리 자막(으아아악·크하하하): 크게 튀어나오며 흔들린다
const SOUND = '{\\fscx55\\fscy55\\t(0,110,\\fscx122\\fscy122)\\t(110,200,\\fscx100\\fscy100)\\t(0,60,\\frz-5)\\t(60,120,\\frz5)\\t(120,180,\\frz-3)\\t(180,240,\\frz0)}'

// 말 자막 세로 위치 (화면 아래에서 띄우는 거리) — 꾸미기 공간이 있으면 영상 영역 안으로
function subMargin(clip) {
  const {vy0, vh} = bandArea(clip)
  const k = vh / H
  let base
  if (clip.layout === 'split' && clip.cam) base = vy0 + (clip.split_ratio ?? 0.4) * vh + 260 * k
  else if (clip.layout === 'fit') base = vy0 + 1450 * k
  else base = vy0 + 1540 * k
  return Math.round(H - base)
}

const POS_Y = {top: 560, middle: 900, bottom: 1300}
const POS_K = {top: 0.2, middle: 0.5, bottom: 0.8} // 영역 안 세로 비율

// 출력 화면에서 영역(캠·게임·전체)의 세로 범위 [y0, 높이]
export function panelRect(clip, panel) {
  const {vy0, vh} = bandArea(clip)
  if (clip.layout === 'split' && clip.cam && (panel === 'cam' || panel === 'game')) {
    const top = Math.round((clip.split_ratio ?? 0.4) * vh)
    return panel === 'cam' ? [vy0, top] : [vy0 + top, vh - top]
  }
  return [vy0, vh]
}

// 말 자막 위치를 직접 정했으면 (영역 + 영역 안 x,y 비율) → 출력 좌표. 안 정했으면 null(기본 위치)
export function subPoint(clip) {
  const p = clip.sub_pos
  if (!p || !(p.y >= 0 && p.y <= 1)) return null
  const [y0, h] = panelRect(clip, p.panel)
  return [Math.round(clamp(p.x ?? 0.5, 0.05, 0.95) * W), Math.round(y0 + p.y * h)]
}

// 강조 단어에 색 입히기 (이미 이스케이프한 글에 태그를 넣는다)
export function emphasize(text, words = [], color = 'yellow', base = 'white') {
  let out = esc(text)
  const c = assColor(color, 'yellow')
  const back = assColor(base, 'white')
  for (const w of words) {
    const ew = esc(String(w).trim())
    if (!ew || ew.length < 1) continue
    const i = out.indexOf(ew)
    if (i < 0) continue
    // 이미 넣은 태그 안이면 건너뛴다
    if (out.lastIndexOf('{', i) > out.lastIndexOf('}', i)) continue
    out = out.slice(0, i) + `{\\1c${c}}` + ew + `{\\1c${back}}` + out.slice(i + ew.length)
  }
  return out
}

const POP = '{\\fscx86\\fscy86\\t(0,90,\\fscx107\\fscy107)\\t(90,170,\\fscx100\\fscy100)}'

// 효과 자막 모양 → (ASS 스타일, 움직임)
const CAPTION_STYLE = {impact: 'Impact', shake: 'Shake', big: 'Big', small: 'Small', note: 'Note', thought: 'Thought', label: 'Label'}
function captionTags(style) {
  switch (style) {
    case 'shake': return '{\\fscx140\\fscy140\\t(0,110,\\fscx100\\fscy100)\\t(0,70,\\frz5)\\t(70,140,\\frz-5)\\t(140,210,\\frz3)\\t(210,280,\\frz0)}'
    case 'big': return '{\\fscx170\\fscy170\\t(0,140,\\fscx100\\fscy100)}'
    case 'small': return '{\\alpha&HFF&\\t(0,120,\\alpha&H00&)}'
    case 'note': return '{\\frz4\\fscx40\\fscy40\\t(0,120,\\fscx108\\fscy108)\\t(120,200,\\fscx100\\fscy100)}'
    case 'thought': return '{\\alpha&HFF&\\t(0,220,\\alpha&H00&)}'
    case 'label': return '{\\fscx70\\fscy70\\t(0,100,\\fscx100\\fscy100)}'
    default: return '{\\frz-5\\fscx160\\fscy160\\t(0,120,\\fscx100\\fscy100)}'
  }
}

// ---------------------------------------------------------------- 역동적 자막
// 자막 한 줄의 연출(dyn: anim·size·color·tilt) → ASS 태그
const wiggle = (base, amp, n, step) => Array.from({length: n}, (_, i) => `\\t(${i * step},${(i + 1) * step},\\frz${(base + (i % 2 ? -amp : amp) * (1 - i / n)).toFixed(1)})`).join('') + `\\t(${n * step},${(n + 1) * step},\\frz${base})`
export function dynamicLine(s, body, st, anchor, at) {
  const d = s.dyn || {}
  const tilt = Number(d.tilt) || 0
  let t = `\\fs${Math.round(st.size * (d.size || 1))}`
  if (hexColor(d.color)) t += `\\1c${assColor(d.color)}`
  if (tilt) t += `\\frz${tilt}`
  let pos = at
  switch (d.anim) {
    case 'pop': t += '\\fscx80\\fscy80\\t(0,90,\\fscx110\\fscy110)\\t(90,170,\\fscx100\\fscy100)'; break
    case 'shout': t += '\\fscx160\\fscy160\\t(0,90,\\fscx100\\fscy100)' + wiggle(tilt, 7, 5, 50); break
    case 'whisper': t += '\\i1\\alpha&H50&\\blur1'; break
    case 'shake': t += wiggle(tilt, 3, 12, 70); break
    case 'zoomin': t += '\\fscx35\\fscy35\\t(0,150,\\fscx118\\fscy118)\\t(150,240,\\fscx100\\fscy100)'; break
    case 'bounce': t += '\\t(0,90,\\fscx92\\fscy125)\\t(90,180,\\fscx106\\fscy90)\\t(180,260,\\fscx100\\fscy100)'; break
    case 'slide': pos = `{\\an${anchor.an}\\move(${anchor.x - 280},${anchor.y},${anchor.x},${anchor.y},0,170)}`; t += '\\fad(120,0)'; break
    case 'rise': pos = `{\\an${anchor.an}\\move(${anchor.x},${anchor.y + 80},${anchor.x},${anchor.y},0,240)}`; t += '\\fad(240,0)'; break
    case 'fade': t += '\\fad(420,0)'; break
    case 'spin': t += `\\frz${tilt - 360}\\fscx40\\fscy40\\t(0,320,\\frz${tilt}\\fscx100\\fscy100)`; break
    case 'typing': {
      // 한 글자씩 나타난다 (줄바꿈 \N은 그대로)
      let i = 0
      const plain = esc(wrap(s.text))
      body = plain.split(/(\\N)/).map(part => part === '\\N' ? part : [...part].map(ch => `{\\alpha&HFF&\\t(${i * 55},${i++ * 55 + 1},\\alpha&H00&)}` + ch).join('')).join('')
      break
    }
  }
  return pos + `{${t}}` + body
}

// ---------------------------------------------------------------- 꾸미기 공간 글자
export const BAND_FONTS = ['Malgun Gothic', 'Gulim', 'Dotum', 'Batang', 'Gungsuh']

function bandText(clip, seconds, F, ev) {
  const b = clip.band || {}
  const text = String(b.text || '').trim()
  const {bh, pos} = bandArea(clip)
  if (!bh || !text) return
  const size = Math.round(clamp(Number(b.text_size) || 64, 28, 160))
  const color = assColor(b.text_color || '#FFFFFF')
  const outline = assColor(b.text_outline || '#000000')
  const bord = clamp(Number(b.text_bord ?? 6), 0, 20)
  const cy = pos === 'top' ? bh / 2 : H - bh / 2
  // 글자가 들어갈 가로 범위 (로고 자리를 비운다)
  let x0 = 40, x1 = W - 40
  if (b.logo) {
    const lh = bh * clamp(Number(b.logo_size) || 0.8, 0.2, 1)
    const lw = Math.min(W * 0.6, lh * (Number(b.logo_aspect) || 1))
    if (b.logo_pos === 'right') x1 = W - 40 - lw - 30
    else if (b.logo_pos !== 'center') x0 = 40 + lw + 30
  }
  const align = b.text_align && b.text_align !== 'auto' ? b.text_align : 'center'
  const [an, x] = align === 'left' ? [4, x0] : align === 'right' ? [6, x1] : [5, (x0 + x1) / 2]
  // 상자 설정: 넣기면 상자 모양으로, 빼기면 상자 모양 대신 테두리 모양으로
  const bx = boxSetting(clip, 'band')
  let tstyle = b.text_style || 'outline'
  if (bx.mode === 'box' && bx.alpha !== 100) tstyle = 'box'
  else if (tstyle === 'box' && (bx.mode === 'none' || bx.alpha === 100)) tstyle = 'outline'
  const boxColor = bx.color ? assColor(bx.color) : outline
  const look = {
    plain: '\\bord0\\shad0',
    outline: `\\bord${bord}\\3c${outline}\\shad0`,
    shadow: `\\bord${Math.round(bord / 2)}\\3c${outline}\\shad6\\4c&H000000&\\4a&H50&`,
    box: `\\bord${Math.max(10, bord * 2)}\\3c${boxColor}\\shad0`,
    neon: `\\bord${Math.max(4, bord)}\\3c${color}\\blur9\\1c&HFFFFFF&\\shad0`,
    '3d': `\\bord${Math.max(1, Math.round(bord / 3))}\\3c${outline}\\shad7\\4c${outline}\\4a&H00&`,
  }[tstyle] || ''
  const font = BAND_FONTS.includes(b.text_font) ? b.text_font : F
  const base = `\\fn${font}\\fs${size}\\1c${color}\\b${b.text_bold === false ? 0 : 1}\\i${b.text_italic ? 1 : 0}${look}`
  const style = tstyle === 'box' ? 'BandBox' : 'Band'
  const body = esc(text)
  const anim = b.text_anim || 'none'
  if (anim === 'marquee') {
    // 오른쪽에서 왼쪽으로 흘러가는 글자 (반복)
    const tw = Math.max(...text.split('\n').map(l => l.length)) * size * 0.95
    const d = (W + tw) / 240
    for (let t = 0; t < seconds; t += d) ev(6, t, t + d, style, `{\\an4\\move(${W},${cy},${Math.round(-tw)},${cy})${base}}` + body)
    return
  }
  if (anim === 'pulse') {
    for (let t = 0; t < seconds; t += 1.2) ev(6, t, t + 1.2, style, `{\\an${an}\\pos(${Math.round(x)},${cy})${base}\\t(0,150,\\fscx110\\fscy110)\\t(150,320,\\fscx100\\fscy100)}` + body)
    return
  }
  if (anim === 'blink') {
    for (let t = 0; t < seconds; t += 1) ev(6, t, t + 0.7, style, `{\\an${an}\\pos(${Math.round(x)},${cy})${base}}` + body)
    return
  }
  if (anim === 'typing') {
    // 한 글자씩 나타나고 계속 남는다
    const chars = [...text]
    const step = Math.min(0.09, 1.6 / chars.length)
    chars.forEach((_, i) => {
      const a = i * step, last = i === chars.length - 1
      ev(6, a, last ? seconds : a + step, style, `{\\an${an}\\pos(${Math.round(x)},${cy})${base}}` + esc(chars.slice(0, i + 1).join('')) + `{\\alpha&HFF&}` + esc(chars.slice(i + 1).join('')))
    })
    return
  }
  const pop = anim === 'pop' ? '\\fscx50\\fscy50\\t(0,160,\\fscx108\\fscy108)\\t(160,260,\\fscx100\\fscy100)' : ''
  ev(6, 0, seconds, style, `{\\an${an}\\pos(${Math.round(x)},${cy})${base}${pop}}` + body)
}

// reserveTitle: 제목은 다른 곳(모음 쇼츠 전체 제목)에서 얹지만, 그 자리는 비워 두고 자막을 놓는다
export function buildAss(clip, tl = buildTimeline(clip), {font, reserveTitle} = {}) {
  const st = STYLES[clip.sub_style] || STYLES.basic
  const col = subColors(clip)
  const o = opts(clip)
  const e = clip.edit || {}
  const seconds = tl.duration
  const F = font || st.font
  const {vy0, vh} = bandArea(clip)
  const Y = y => Math.round(vy0 + y * vh / H) // 기준 화면(1920) 세로 위치 → 영상 영역 안
  const split = clip.layout === 'split' && clip.cam
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${W}`, `PlayResY: ${H}`, 'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Sub,${F},${st.size},${styleColor(col.text)},&H000000FF,${styleColor(col.outline, st.outlineAlpha)},&H64000000,-1,0,0,0,100,100,0,0,${st.boxed ? 3 : 1},${st.bord},${st.shadow},2,60,60,${subMargin(clip)},1`,
    `Style: Title,${F},96,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,9,3,8,50,50,${Y(clip.layout === 'fit' ? 300 : 120)},1`,
    `Style: Hook,${F},110,&H0000E1FF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,11,4,5,60,60,0,1`,
    `Style: Impact,${F},128,&H0000E1FF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,11,4,5,40,40,0,1`,
    `Style: Shake,${F},120,&H00FFFFFF,&H000000FF,&H002020E0,&H80000000,-1,0,0,0,100,100,0,0,1,10,3,5,40,40,0,1`,
    `Style: Big,${F},170,&H004D4DFF,&H000000FF,&H00FFFFFF,&H80000000,-1,0,0,0,100,100,0,0,1,10,4,5,40,40,0,1`,
    `Style: Small,${F},74,&H00FFFFFF,&H000000FF,&HA0000000,&H00000000,-1,0,0,0,100,100,0,0,3,16,0,5,40,40,0,1`,
    // 상황 메모: 흰 상자에 검은 글씨 / 속마음: 하늘색 기울임 / 이름표: 노란 상자
    `Style: Note,${F},66,&H00111111,&H000000FF,&H00FFFFFF,&H00000000,-1,0,0,0,100,100,0,0,3,14,0,2,40,40,0,1`,
    `Style: Thought,${F},72,&H00FFE39F,&H000000FF,&H00502A10,&H80000000,-1,-1,0,0,100,100,0,0,1,6,2,2,40,40,0,1`,
    `Style: Label,${F},60,&H00111111,&H000000FF,&H0000D5FF,&H00000000,-1,0,0,0,100,100,0,0,3,12,0,2,40,40,0,1`,
    `Style: Bar,${F},20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    `Style: Band,${F},64,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,6,0,5,0,0,0,1`,
    // 시청자 채팅 말풍선: 흰 말풍선에 검은 글씨(어두운 게임 화면에서도 잘 보이게), 왼쪽 위 기준
    `Style: ChatBox,${F},60,&H00141414,&H000000FF,&H08FFFFFF,&H00000000,-1,0,0,0,100,100,0,0,3,18,0,7,0,0,0,1`,
    `Style: BandBox,${F},64,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,3,12,0,5,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ]
  const ev = (layer, a, b, style, text) => {
    b = Math.min(seconds, b)
    if (b - a > 0.01) lines.push(`Dialogue: ${layer},${ts(a)},${ts(b)},${style},,0,0,0,,${text}`)
  }
  // 화면에 글자를 놓는 자막은 바로 쓰지 않고 모았다가, 같은 시간에 서로 겹치지 않게 자리를 잡은 뒤 쓴다
  const items = []
  const put = (layer, a, b, style, it) => {
    b = Math.min(seconds, b)
    if (b - a > 0.01) items.push({layer, a, b, style, ...it})
  }

  if (clip.show_title !== false && clip.title) {
    const t = wrap(clip.title, 12)
    put(1, 0, seconds, 'Title', {an: 8, x: 540, y: Y(clip.layout === 'fit' ? 300 : 120), ...textBox(t, 96, 12), prio: 0, fixed: true, text: () => esc(t)})
  } else if (reserveTitle) {
    put(1, 0, seconds, 'Title', {an: 8, x: 540, y: Y(clip.layout === 'fit' ? 300 : 120), ...textBox(wrap(reserveTitle, 12), 96, 12), prio: 0, fixed: true, text: null})
  }

  // 훅: 첫 2.4초 화면 가운데 큰 문구
  if (o.hook && e.hook) {
    const end = Math.min(2.4, seconds)
    const t = wrap(e.hook, 11)
    put(3, 0, end, 'Hook', {an: 5, x: 540, y: Y(split ? 760 : 820), ...textBox(t, 110, 15), prio: 2,
      text: (x, y) => `{\\pos(${x},${y})\\fscx60\\fscy60\\t(0,120,\\fscx112\\fscy112)\\t(120,220,\\fscx100\\fscy100)\\t(${Math.round(end * 1000) - 200},${Math.round(end * 1000)},\\alpha&HFF&)}` + esc(t)})
  }

  // 엔딩 문구: 마지막 2.2초 화면 가운데
  if (o.outro && e.outro && seconds > 4) {
    const t = wrap(e.outro, 11)
    put(3, seconds - 2.2, seconds, 'Hook', {an: 5, x: 540, y: Y(split ? 760 : 900), ...textBox(t, 110, 15), prio: 2,
      text: (x, y) => `{\\pos(${x},${y})\\alpha&HFF&\\fscx80\\fscy80\\t(0,180,\\alpha&H00&\\fscx100\\fscy100)}` + esc(t)})
  }

  // 진행 바: 화면 맨 아래에서 왼쪽→오른쪽으로 차오른다
  if (o.progress && seconds > 1) {
    const color = assColor(e.bar_color || '#FF3B5C')
    lines.push(`Dialogue: 7,${ts(0)},${ts(seconds)},Bar,,0,0,0,,{\\pos(0,1908)\\1c${color}\\clip(0,0,0,1920)\\t(0,${Math.round(seconds * 1000)},\\clip(0,0,1080,1920))\\p1}m 0 0 l 1080 0 1080 12 0 12{\\p0}`)
  }

  // 꾸미기 공간 글자 (영상 영역 밖 띠 공간이라 다른 자막과 겹치지 않는다)
  bandText(clip, seconds, F, ev)

  // 말 자막 (튀어나오는 효과 + 강조 색). 소리 자막은 더 크게 흔들리며 나온다
  // 위치를 직접 정했으면 그 점을 자막 가운데로 (캠·게임 영역별 위·가운데·아래 또는 미리보기에서 끌어서)
  const sp = subPoint(clip)
  const anchor = sp ? {an: 5, x: sp[0], y: sp[1]} : {an: 2, x: 540, y: H - subMargin(clip)}
  if (clip.subtitles !== false) for (const s of clip.segments || []) {
    const t = wrap(s.text)
    const dyn = clip.sub_dynamic && s.dyn
    const size = st.size * (dyn ? Number(s.dyn.size) || 1 : s.sound ? 1.25 : 1)
    for (const [a, b] of tl.spans(s.start, s.end)) {
      const body = o.emphasis && s.em?.length ? emphasize(t, s.em, s.color, col.text) : esc(t)
      const lead = s.sound ? `{\\fs${Math.round(st.size * 1.25)}}` + SOUND : o.emphasis ? POP : ''
      put(0, a, b, 'Sub', {an: anchor.an, x: anchor.x, y: anchor.y, ...textBox(t, size, st.bord + 4), prio: 1,
        text: (x, y) => {
          const at = `{\\an${anchor.an}\\pos(${x},${y})}`
          return dyn ? dynamicLine(s, body, st, {an: anchor.an, x, y}, at) : at + lead + body
        }})
    }
  }

  // 밈·상황 효과 자막 (색을 따로 고를 수 있다). x,y가 있으면 그 대상(사람 머리 위 등) 옆에 붙는다
  if (o.captions) for (const c of e.captions || []) {
    const style = CAPTION_STYLE[c.style] || 'Impact'
    const color = hexColor(c.color) ? `{\\1c${assColor(c.color)}}` : ''
    const t = wrap(c.text, ['note', 'thought', 'label'].includes(c.style) ? 12 : 9)
    let an = 5, x = 540, y
    const size = CAPTION_SIZE[style] || 120
    // 대상(캐릭터 등)이 쇼츠 화면 안에 실제로 보일 때만 그 옆에 붙인다. 잘려서 안 보이면 영역 기본 위치로
    const seen = c.x >= 0 && c.y >= 0 && c.x <= 1 && c.y <= 1 ? srcVisible(clip, c.x, c.y) : null
    const area = c.area === 'cam' || c.area === 'game' ? c.area
      : split && c.x >= 0 && c.y >= 0 ? (camPoint(clip, c.x, c.y) ? 'cam' : 'game') : null
    if (seen) {
      // 글자 아래쪽 가운데를 대상 바로 위에 둔다 (대상이 있는 영역 밖으로 안 나가게)
      const lines = t.split('\n').length
      const top = Math.max(vy0, seen.y0) + Math.min(lines * size * 1.15 + 20, seen.h * 0.6)
      an = 2; x = Math.round(clamp(seen.x, 200, W - 200)); y = Math.round(clamp(seen.y - 12, top, Math.min(vy0 + vh, seen.y0 + seen.h) - 30))
    } else if (split && area) {
      // 캠·게임 영역을 골랐으면 그 영역 안의 위·가운데·아래
      const [y0, h] = panelRect(clip, area)
      y = Math.round(y0 + (POS_K[c.pos] ?? 0.2) * h)
    } else y = Y(POS_Y[c.pos] || POS_Y.top)
    const box = textBox(t, size, CAPTION_PAD[style] || 12)
    for (const [a, b] of tl.spans(c.start, c.end, {teaserToo: false}))
      put(2, a, b, style, {an, x, y, ...box, prio: 4, text: (px, py) => `{\\an${an}\\pos(${px},${py})}` + captionTags(c.style) + color + esc(t)})
  }
  chatBubbles(clip, tl, put, {split, Y})

  for (const it of placeItems(items, {top: vy0 + 8, bottom: vy0 + vh - 22})) if (it.text) ev(it.layer, it.a, it.b, it.style, it.text(it.x, it.y))
  return '\uFEFF' + finishLines(lines, clip).join('\r\n') + '\r\n'
}

// ---------------------------------------------------------------- 자막끼리 겹치지 않게 자리 잡기
const CAPTION_SIZE = {Impact: 128, Shake: 120, Big: 170, Small: 74, Note: 66, Thought: 72, Label: 60}
const CAPTION_PAD = {Impact: 15, Shake: 14, Big: 14, Small: 18, Note: 16, Thought: 10, Label: 14}
// 글자 크기로 차지하는 상자를 어림한다 (한글·한자·전각은 글자 크기만큼, 영문·숫자·기호는 그 절반쯤)
const charW = ch => /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 0.96 : /[A-Z@#%&MW]/.test(ch) ? 0.68 : ch === ' ' ? 0.3 : 0.56
export function textBox(text, size, pad = 10) {
  const ls = String(text).split('\n')
  const w = Math.max(...ls.map(l => [...l].reduce((s, c) => s + charW(c), 0))) * size
  return {w: Math.round(w + 2 * pad), h: Math.round(ls.length * size * 1.2 + 2 * pad)}
}
function itemRect(it, x, y) {
  const h = it.an % 3 // 1 왼쪽, 2 가운데, 0 오른쪽
  const x0 = h === 1 ? x : h === 2 ? x - it.w / 2 : x - it.w
  const y0 = it.an <= 3 ? y - it.h : it.an <= 6 ? y - it.h / 2 : y
  return {x0, y0, x1: x0 + it.w, y1: y0 + it.h}
}
const GAP = 8
const hit = (r, q) => r.x0 < q.x1 + GAP && q.x0 < r.x1 + GAP && r.y0 < q.y1 + GAP && q.y0 < r.y1 + GAP
const together = (p, q) => p.a < q.b - 0.02 && q.a < p.b - 0.02

// 중요한 것부터(제목 → 말 자막 → 훅·엔딩 → 시청자 채팅 → 효과·상황 자막) 놓고,
// 같은 시간에 이미 놓인 것과 겹치면 위아래로 가장 가까운 빈자리로 옮긴다 (채팅은 아래쪽부터 찾는다)
export function placeItems(items, {top, bottom}) {
  const order = items.map((it, i) => ({it, i})).sort((p, q) => p.it.prio - q.it.prio || p.it.a - q.it.a || p.i - q.i).map(p => p.it)
  const placed = []
  for (const it of order) {
    const others = placed.filter(p => together(p, it))
    const free = y => { const r = itemRect(it, it.x, y); return !others.some(p => hit(r, p.rect)) }
    const inside = y => { const r = itemRect(it, it.x, y); return r.y0 >= top && r.y1 <= bottom }
    let y = it.y
    if (!it.fixed && !free(y)) {
      const step = 10, steps = []
      for (let k = 1; k * step < bottom - top; k++) steps.push(...(it.down ? [k * step, -k * step] : [-k * step, k * step]))
      if (it.down) steps.sort((p, q) => (p < 0) - (q < 0) || Math.abs(p) - Math.abs(q))
      const best = steps.map(d => it.y + d).find(v => inside(v) && free(v))
      if (best !== undefined) y = best
    }
    it.y = Math.round(y)
    it.rect = itemRect(it, it.x, it.y)
    placed.push(it)
  }
  return order
}

// 시청자 채팅: 스트리머가 읽거나 대답한 채팅을 왼쪽에서 밀려 들어오는 말풍선으로 (겹치면 아래로 쌓는다)
export const CHAT_LABEL = '시청자 채팅'
function chatBubbles(clip, tl, put, {split, Y}) {
  const list = opts(clip).chats ? (clip.edit?.chats || []) : []
  if (!list.length) return
  const baseY = split ? panelRect(clip, 'game')[0] + 40 : Y(380)
  for (const c of list) {
    const text = String(c.text || '').trim()
    if (!text) continue
    const t = wrap(text, 14)
    const body = textBox(t, 60, 18), label = textBox(CHAT_LABEL, 40, 18)
    const box = {w: Math.max(body.w, label.w), h: body.h + 40 * 1.2}
    for (const [a, b] of tl.spans(c.start, c.end, {teaserToo: false})) {
      const fadeOut = Math.round(Math.min(250, (b - a) * 300))
      put(4, a, b, 'ChatBox', {an: 7, x: 56, y: baseY, ...box, prio: 3, down: true,
        text: (x, y) => `{\\an7\\move(-640,${y},${x},${y},0,220)\\fad(0,${fadeOut})}{\\fs40\\1c&HE0782A&}${CHAT_LABEL}\\N{\\fs60\\1c&H141414&}` + esc(t)})
    }
  }
}

// 효과음 → 출력 시간 목록 (잘린 곳의 효과음은 뺀다). 티저 끝에는 '휙'을 자동으로 넣는다
export function sfxEvents(clip, tl = buildTimeline(clip)) {
  const o = opts(clip)
  const out = []
  if (o.sfx) for (const s of clip.edit?.sfx || []) {
    const t = tl.mapMain(s.t)
    if (t != null && t < tl.duration - 0.05) out.push({t: +t.toFixed(3), kind: s.kind, gain: s.gain ?? 1})
  }
  if (tl.teaser) out.push({t: Math.max(0, tl.teaserDur - 0.25), kind: 'whoosh', gain: 0.9})
  return out.sort((a, b) => a.t - b.t)
}
