// 하이라이트 후보 찾기: 채팅이 몰리고(웃음·놀람 반응 가중) 소리가 커진 순간을 고른다.
// AI(Astra)는 이 후보 구간만 보고 듣는다 → 긴 다시보기도 구독 사용량을 아끼며 분석.
export const BIN = 5 // 초

const REACT = /ㅋㅋㅋ|ㅎㅎㅎ|ㄷㄷ|ㅗㅜㅑ|미친|ㅁㅊ|와+|헐|대박|레전드|개웃|ㅠㅠㅠ|\?\?|!!|클립|저장|쇼츠/i

function zscores(arr) {
  const n = arr.length || 1
  const mean = arr.reduce((a, b) => a + b, 0) / n
  const sd = Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / n) || 1
  return arr.map(x => (x - mean) / sd)
}

function smooth(arr, r = 1) {
  return arr.map((_, i) => {
    let s = 0, c = 0
    for (let j = i - r; j <= i + r; j++) if (j >= 0 && j < arr.length) { s += arr[j]; c++ }
    return s / c
  })
}

// 구간별 신호 (화면 타임라인 표시에도 쓴다)
export function signals(duration, chat = [], loud = []) {
  const n = Math.max(1, Math.ceil(duration / BIN))
  const chatN = new Array(n).fill(0), react = new Array(n).fill(0), gifts = new Array(n).fill(0), vol = new Array(n).fill(-90)
  for (const c of chat) {
    const i = Math.floor(c.t / BIN)
    if (i < 0 || i >= n) continue
    if (c.kind === 'gift') { gifts[i]++; continue }
    chatN[i]++
    if (REACT.test(c.m)) react[i]++
  }
  if (loud.length) for (let i = 0; i < n; i++) {
    // 구간 안 초당 소리 크기의 에너지 평균(dB)
    let e = 0, c = 0
    for (let s = i * BIN; s < (i + 1) * BIN && s < loud.length; s++) { e += 10 ** (loud[s] / 10); c++ }
    vol[i] = c ? 10 * Math.log10(e / c + 1e-12) : -90
  }
  return {bin: BIN, chat: chatN, react, gifts, vol}
}

// 점수: 채팅 반응은 사건보다 몇 초 늦게 몰리므로 앞쪽 구간에 점수를 돌려준다
export function scores(sig) {
  const n = sig.chat.length
  const zc = zscores(smooth(sig.chat.map((c, i) => c + 2 * sig.react[i] + 3 * sig.gifts[i]), 1))
  const hasVol = sig.vol.some(v => v > -89)
  const zv = hasVol ? zscores(smooth(sig.vol, 1)) : new Array(n).fill(0)
  const out = new Array(n).fill(0)
  for (let i = 0; i < n; i++) {
    const lagged = Math.max(zc[i], zc[i + 1] ?? -9, zc[i + 2] ?? -9) // 5~10초 뒤의 채팅 반응
    out[i] = (hasVol ? 0.7 : 1) * lagged + (hasVol ? 0.3 : 0) * zv[i]
  }
  return out
}

// 후보 구간 고르기. count: 원하는 후보 수. 이미 고른 구간과 minGap초 이상 떨어지게.
// only=true면 bounds(주제에 맞는 구간) 밖의 순간은 고르지 않는다
// exclude: 이미 만든 클립 구간 (겹치는 순간은 건너뛰고 그다음으로 좋은 순간을 고른다)
export function pickCandidates(sig, duration, {count, before = 50, after = 25, minGap = 90, bounds = [], only = false, exclude = []} = {}) {
  const sc = scores(sig)
  const want = count || Math.max(3, Math.min(20, Math.round(duration / 600)))
  const order = sc.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0])
  const picked = []
  for (const [s, i] of order) {
    if (picked.length >= want) break
    const peak = (i + 0.5) * sig.bin
    if (picked.some(p => Math.abs(p.peak - peak) < minGap)) continue
    // 파트 경계를 넘지 않게 자른다
    const part = bounds.find(b => peak >= b.start && peak < b.end) || (only ? null : {start: 0, end: duration})
    if (!part) continue
    let start = Math.max(part.start, peak - before), end = Math.min(part.end, peak + after)
    if (end - start < 20) continue
    if (exclude.some(x => x.start < end && start < x.end)) continue
    picked.push({peak: +peak.toFixed(1), start: +start.toFixed(1), end: +end.toFixed(1), signal: +s.toFixed(2)})
  }
  return picked.sort((a, b) => a.start - b.start)
}

// 후보 구간의 채팅 일부 (AI에게 시청자 반응으로 보여 준다)
export function chatSample(chat, start, end, max = 60) {
  const inWin = chat.filter(c => c.kind === 'chat' && c.t >= start && c.t <= end + 10 && c.m)
  if (inWin.length <= max) return inWin
  const step = inWin.length / max
  return Array.from({length: max}, (_, k) => inWin[Math.floor(k * step)])
}
