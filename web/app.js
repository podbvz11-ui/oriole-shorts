'use strict'
// 꾀꼬리 쇼츠 웹 화면. 모든 처리는 사용자 PC의 엔진(127.0.0.1)이 한다.

const $ = s => document.querySelector(s)
const ENGINE_PORT = 7870
const servedByEngine = ['127.0.0.1', 'localhost'].includes(location.hostname) && Number(location.port) === ENGINE_PORT
let ENGINE = servedByEngine ? '' : (localStorage.getItem('shorts.engine') || `http://127.0.0.1:${ENGINE_PORT}`)

const S = {
  status: null, project: null, signals: null, clipId: null,
  part: 0, hls: null, playEnd: null, frameT: null, saveTimer: null, poll: null, lastSegJson: '',
}

// ------------------------------------------------------------ 도우미
async function api(path, {method = 'GET', body} = {}) {
  const r = await fetch(ENGINE + path, {method, headers: body ? {'Content-Type': 'application/json'} : {}, body: body ? JSON.stringify(body) : undefined})
  const text = await r.text()
  let data
  try { data = text ? JSON.parse(text) : {} } catch { data = {error: text} }
  if (!r.ok) throw Error(data.error || `엔진 오류 (${r.status})`)
  return data
}

function fmt(s, dec = 1) {
  s = Math.max(0, Number(s) || 0)
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60
  const ss = sec.toFixed(dec).padStart(dec ? 3 + dec : 2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
const fmtShort = s => fmt(s, 0)
function parseTime(str) {
  const parts = String(str).trim().split(':').map(Number)
  if (parts.some(x => !Number.isFinite(x))) return null
  return parts.reduce((a, x) => a * 60 + x, 0)
}
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]))
const layoutName = {crop: '가운데 자르기', fit: '전체+흐린 배경', split: '캠+게임'}

let toastTimer
function toast(msg, ms = 2600) {
  const t = $('#toast')
  t.textContent = msg
  t.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { t.hidden = true }, ms)
}

function show(view) {
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== 'view-' + view
}

// ------------------------------------------------------------ 엔진·계정
async function checkEngine(withAccount = true) {
  try {
    const s = await api('/api/status' + (withAccount ? '?account=1' : ''))
    S.status = {...S.status, ...s, account: s.account || S.status?.account}
    $('#engine-pill').textContent = '엔진 연결됨'
    $('#engine-pill').className = 'pill ok'
    renderAccount()
    return true
  } catch (e) {
    $('#engine-pill').textContent = '엔진 꺼짐'
    $('#engine-pill').className = 'pill bad'
    $('#engine-error').textContent = '연결 실패: ' + e.message
    S.status = null
    return false
  }
}

function renderAccount() {
  const a = S.status?.account
  const pill = $('#account-pill')
  if (S.status?.login) {
    pill.hidden = false
    pill.className = 'pill'
    pill.textContent = '브라우저에서 ChatGPT 로그인 중…'
    $('#login-btn').hidden = true
    $('#logout-btn').hidden = true
    return
  }
  if (a?.loggedIn) {
    const u = S.status.usage
    const used = u?.windows?.length ? Math.max(...u.windows.map(w => w.used ?? 0)) : null
    pill.hidden = false
    pill.className = 'pill ok'
    pill.textContent = `${a.email}${a.plan ? ' · ' + a.plan : ''}${used != null ? ` · 사용량 ${Math.round(used)}%` : ''}`
    pill.title = u?.windows?.map(w => `${w.mins ? Math.round(w.mins / 60) + '시간' : ''} 한도 ${Math.round(w.used)}%${w.resetsAt ? ' (초기화 ' + new Date(w.resetsAt).toLocaleString() + ')' : ''}`).join('\n') || ''
    $('#login-btn').hidden = true
    $('#logout-btn').hidden = false
  } else {
    pill.hidden = false
    pill.className = 'pill bad'
    pill.textContent = 'ChatGPT 로그인 필요'
    $('#login-btn').hidden = false
    $('#logout-btn').hidden = true
  }
}

$('#login-btn').onclick = async () => {
  try {
    await api('/api/login', {method: 'POST'})
    toast('브라우저에 열린 ChatGPT 로그인 페이지에서 로그인해 주세요.', 5000)
    S.status.login = true
    renderAccount()
    const t = setInterval(async () => {
      await checkEngine(true)
      if (!S.status?.login) { clearInterval(t); if (S.status?.account?.loggedIn) toast('로그인했어요.') }
    }, 2500)
  } catch (e) { toast(e.message) }
}
$('#logout-btn').onclick = async () => {
  await api('/api/logout', {method: 'POST'}).catch(e => toast(e.message))
  checkEngine(true)
}

// ------------------------------------------------------------ 화면 이동
async function route() {
  // 공개 사이트에서는 브라우저가 "로컬 네트워크 접근" 허용을 물어보는 동안 연결이 멈춰 있다 → 잠시 뒤 안내를 보여 준다
  let waiting = null
  if (!S.status && !servedByEngine) waiting = setTimeout(() => {
    if (S.status) return
    $('#engine-url').value = ENGINE
    $('#lna-hint').hidden = false
    $('#engine-pill').textContent = '연결 허용 기다리는 중'
    show('noengine')
  }, 1500)
  const ok = S.status || await checkEngine(true)
  clearTimeout(waiting)
  if (!ok) {
    $('#lna-hint').hidden = servedByEngine
    $('#engine-url').value = ENGINE || location.origin
    show('noengine')
    return
  }
  const m = location.hash.match(/^#\/p\/(\d+)/)
  if (m) return openProject(m[1])
  closeProject()
  show('home')
  loadRecent()
}
window.addEventListener('hashchange', route)
$('#home-link').onclick = e => { e.preventDefault(); location.hash = '' }
$('#engine-retry').onclick = () => {
  const v = $('#engine-url').value.trim().replace(/\/$/, '')
  if (!servedByEngine && v) { ENGINE = v; localStorage.setItem('shorts.engine', v) }
  route()
}

async function loadRecent() {
  const list = await api('/api/projects').catch(() => [])
  $('#recent-title').hidden = !list.length
  $('#recent').innerHTML = list.map(p => `
    <div class="recent" data-id="${esc(p.id)}">
      <img src="${esc(p.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">
      <div class="body"><div class="t">${esc(p.title)}</div>
      <div class="muted small">${esc(p.streamer)} · ${fmtShort(p.duration)} · 클립 ${p.clips}개${p.running ? ' · 분석 중' : ''}</div></div>
    </div>`).join('')
  for (const el of document.querySelectorAll('.recent')) el.onclick = () => { location.hash = '#/p/' + el.dataset.id }
}

$('#new-form').onsubmit = async e => {
  e.preventDefault()
  const url = $('#new-url').value.trim()
  if (!url) return
  $('#new-btn').disabled = true
  $('#new-error').textContent = ''
  try {
    const p = await api('/api/projects', {method: 'POST', body: {url}})
    location.hash = '#/p/' + p.id
  } catch (err) { $('#new-error').textContent = err.message } finally { $('#new-btn').disabled = false }
}

// ------------------------------------------------------------ 프로젝트
function closeProject() {
  clearInterval(S.poll)
  S.poll = null
  if (S.hls) { S.hls.destroy(); S.hls = null }
  const v = $('#player'); v.removeAttribute('src'); v.load()
  S.project = null; S.signals = null; S.clipId = null
}

async function openProject(id) {
  delete $('#p-topic').dataset.touched
  S.pick = null
  $('#combo-picking').hidden = true
  if (S.project?.id !== id) {
    closeProject()
    show('project')
    try { S.project = await api('/api/projects/' + id) } catch (e) { toast(e.message); location.hash = ''; return }
    S.signals = await api(`/api/projects/${id}/signals`).catch(() => null)
    const p = S.project
    $('#p-thumb').src = p.vod.thumb
    $('#p-thumb').referrerPolicy = 'no-referrer'
    $('#p-title').textContent = p.vod.title
    $('#p-meta').textContent = `${p.vod.streamer} · ${fmtShort(p.vod.duration)}${p.vod.date ? ' · ' + p.vod.date.slice(0, 10) : ''}`
    const sw = $('#part-switch')
    sw.hidden = p.vod.files.length < 2
    sw.innerHTML = p.vod.files.map((f, i) => `<button data-part="${i}">${i + 1}부</button>`).join('')
    for (const b of sw.querySelectorAll('button')) b.onclick = () => seek(p.vod.files[b.dataset.part].offset + 0.1)
    loadPart(0, 0)
    loadAssets()
    loadBgm()
    S.poll = setInterval(pollProject, 1000)
  }
  show('project')
  renderProject()
}

function busy(p) {
  return p.task?.running || p.clips.some(c => c.segBusy || c.planBusy || c.dynBusy || c.suggestBusy || ['queued', 'working'].includes(c.render?.status)) ||
    (p.combos || []).some(k => ['queued', 'working'].includes(k.render?.status))
}

let pollTick = 0
async function pollProject() {
  const p = S.project
  if (!p) return
  pollTick++
  if (!busy(p) && pollTick % 15) return // 한가할 때는 15초마다만
  try {
    const wasRunning = p.task?.running
    const np = await api('/api/projects/' + p.id)
    if (S.project?.id !== np.id) return
    S.project = np
    if (wasRunning && !np.task?.running) S.signals = await api(`/api/projects/${np.id}/signals`).catch(() => S.signals)
    if (!S.clipId && np.clips.length) S.clipId = null
    renderProject(true)
  } catch {}
  if (pollTick % 15 === 0) checkEngine(false)
}

function renderProject(fromPoll = false) {
  const p = S.project
  const t = p.task
  const running = !!t?.running
  $('#p-task').hidden = !running
  $('#p-analyze').hidden = running
  $('#p-cancel').hidden = !running
  $('#p-analyze').textContent = $('#p-topic').value.trim() ? '주제로 하이라이트 찾기' : p.candidates?.length ? 'AI 하이라이트 다시 찾기' : 'AI 하이라이트 찾기'
  if (!fromPoll && document.activeElement !== $('#p-topic') && !$('#p-topic').dataset.touched) $('#p-topic').value = p.topic || ''
  $('#p-topic-note').textContent = p.topic && p.topicNote ? `AI가 본 영상 내용: ${p.topicNote}` : ''
  if (running) {
    $('#p-step').textContent = t.step || '작업 중'
    $('#p-pct').textContent = Math.round((t.progress || 0) * 100) + '%'
    $('#p-bar').style.width = ((t.progress || 0) * 100) + '%'
  }
  $('#p-error').textContent = !running && t?.error ? t.error : ''
  renderClips()
  drawTimeline()
  const c = currentClip()
  $('#editor').hidden = !c
  if (c) fromPoll ? refreshEditorStatus(c) : fillEditor(c)
}

$('#p-analyze').onclick = async () => {
  if (!S.status?.account?.loggedIn) return toast('먼저 오른쪽 위에서 ChatGPT 로그인을 해 주세요.', 4000)
  try {
    const count = Number($('#p-count').value) || undefined
    const topic = $('#p-topic').value.trim()
    S.project = await api(`/api/projects/${S.project.id}/analyze`, {method: 'POST', body: {count, topic}})
    renderProject()
  } catch (e) { toast(e.message) }
}
$('#p-topic').oninput = e => {
  e.target.dataset.touched = '1'
  $('#p-analyze').textContent = e.target.value.trim() ? '주제로 하이라이트 찾기' : S.project?.candidates?.length ? 'AI 하이라이트 다시 찾기' : 'AI 하이라이트 찾기'
}
$('#p-cancel').onclick = () => api(`/api/projects/${S.project.id}/cancel`, {method: 'POST'}).catch(e => toast(e.message))
$('#p-delete').onclick = async () => {
  if (!confirm('이 프로젝트와 만든 쇼츠 파일을 모두 지울까요?')) return
  await api('/api/projects/' + S.project.id, {method: 'DELETE'}).catch(e => toast(e.message))
  location.hash = ''
}

// ------------------------------------------------------------ 클립 목록
function currentClip() { return S.project?.clips.find(c => c.id === S.clipId) || null }

function renderClips() {
  const p = S.project
  const clips = p.clips
  $('#clip-count').textContent = clips.length ? `${clips.length}개` : ''
  updateZip()
  if (!clips.length) {
    $('#clips').innerHTML = `<div class="empty">${p.task?.running ? 'AI가 찾는 대로 여기에 나타나요.' : '"AI 하이라이트 찾기"를 누르거나<br>원하는 위치에서 "새 클립"을 만드세요.'}</div>`
  } else {
    $('#clips').innerHTML = clips.map(c => {
      const r = c.render
      const st = c.segBusy ? '자막 받아쓰는 중' : r?.status === 'done' ? '<span class="done">✓ 완성</span>' : r?.status === 'working' ? `만드는 중 ${Math.round((r.progress || 0) * 100)}%` : r?.status === 'queued' ? '대기 중' : r?.status === 'error' ? '<span class="error">실패</span>' : ''
      const made = r?.status === 'done'
      const pk = S.pick ? S.pick.indexOf(c.id) : -1
      return `<div class="clip${c.id === S.clipId ? ' on' : ''}${made ? ' made' : ''}" data-id="${c.id}">
        <div class="row1">${S.pick ? `<span class="pick-no${pk >= 0 ? ' on' : ''}">${pk >= 0 ? pk + 1 : ''}</span>` : ''}${c.score != null ? `<span class="badge${c.score >= 8 ? ' hi' : ''}">${c.score}</span>` : '<span class="badge">직접</span>'}<span class="title">${esc(c.title || '(제목 없음)')}</span>${c.topic ? `<span class="topic-badge" title="주제: ${esc(c.topic)}">주제</span>` : ''}${made ? '<span class="made-badge">쇼츠 완성</span>' : ''}</div>
        ${c.reason ? `<div class="why">${esc(c.reason)}</div>` : ''}
        <div class="meta"><span>${fmtShort(c.start)}</span><span>${Math.round(c.end - c.start)}초</span><span>${layoutName[c.layout] || ''}</span><span style="margin-left:auto">${st}</span></div>
      </div>`
    }).join('')
    for (const el of document.querySelectorAll('#clips .clip')) el.onclick = () => S.pick ? togglePick(el.dataset.id) : selectClip(el.dataset.id, true)
  }
  renderCombos()
  const rej = (p.candidates || []).filter(c => c.status === 'error' || (c.review && !(c.review.good && c.review.score >= 5)))
  $('#rejected').hidden = !rej.length
  $('#rejected-list').innerHTML = rej.map(c => `<div class="clip" data-id="${c.id}">
      <div class="row1"><span class="badge">${c.review ? c.review.score : '!'}</span><span class="title">${esc(c.review?.title || fmtShort(c.start))}</span><button class="ghost small" data-add="${c.id}">그래도 추가</button></div>
      <div class="why">${esc(c.review?.reason || c.error || '')}</div>
      <div class="meta"><span>${fmtShort(c.review?.start ?? c.start)}</span></div></div>`).join('')
  for (const b of document.querySelectorAll('[data-add]')) b.onclick = async e => {
    e.stopPropagation()
    const cand = p.candidates.find(x => x.id === b.dataset.add)
    const r = cand.review || {start: cand.start, end: cand.end}
    try {
      const c = await api(`/api/projects/${p.id}/clips`, {method: 'POST', body: {start: r.start, end: r.end, ai: false}})
      const patch = r.title ? {title: r.title, description: r.description, hashtags: r.hashtags, layout: r.layout, crop_x: r.crop_x, cam: r.cam, game: r.game} : {}
      const c2 = Object.keys(patch).length ? await api(`/api/projects/${p.id}/clips/${c.id}`, {method: 'PATCH', body: patch}) : c
      S.project.clips.unshift(c2)
      selectClip(c2.id, true)
    } catch (err) { toast(err.message) }
  }
}

function selectClip(id, seekTo = false) {
  S.clipId = id
  const c = currentClip()
  renderClips()
  drawTimeline()
  $('#editor').hidden = !c
  if (!c) return
  fillEditor(c)
  if (seekTo) seek(c.start)
}

$('#add-clip').onclick = async () => {
  if (!S.status?.account?.loggedIn) return toast('먼저 ChatGPT 로그인을 해 주세요.', 4000)
  const now = currentTime()
  const start = Math.max(0, now - 10), end = Math.min(S.project.vod.duration, start + 30)
  const btn = $('#add-clip')
  btn.disabled = true
  toast('AI가 제목과 화면 구성을 정하는 중…', 15000)
  try {
    const c = await api(`/api/projects/${S.project.id}/clips`, {method: 'POST', body: {start, end, ai: true}})
    S.project.clips.unshift(c)
    selectClip(c.id)
    toast('클립을 만들었어요. 구간을 다듬어 보세요.')
  } catch (e) { toast(e.message, 5000) } finally { btn.disabled = false }
}

// ------------------------------------------------------------ 플레이어
function loadPart(part, local, play = false) {
  const p = S.project
  const v = $('#player')
  S.part = part
  for (const b of document.querySelectorAll('#part-switch button')) b.classList.toggle('on', Number(b.dataset.part) === part)
  const src = `${ENGINE}/api/projects/${p.id}/hls/${part}/720.m3u8`
  if (S.hls) { S.hls.destroy(); S.hls = null }
  const start = () => { v.currentTime = local; if (play) v.play().catch(() => {}) }
  if (window.Hls?.isSupported()) {
    S.hls = new Hls({maxBufferLength: 20, startPosition: local})
    S.hls.loadSource(src)
    S.hls.attachMedia(v)
    S.hls.on(Hls.Events.MANIFEST_PARSED, () => { if (play) v.play().catch(() => {}) })
    S.hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) toast('영상 재생 오류: ' + d.details) })
  } else {
    v.src = src
    v.addEventListener('loadedmetadata', start, {once: true})
  }
}

function currentTime() {
  const f = S.project?.vod.files[S.part]
  return (f?.offset || 0) + ($('#player').currentTime || 0)
}

function seek(t, play = false) {
  const files = S.project.vod.files
  let part = files.findIndex(f => t < f.offset + f.duration)
  if (part < 0) part = files.length - 1
  const local = Math.max(0, t - files[part].offset)
  if (part !== S.part || (!S.hls && !$('#player').src)) loadPart(part, local, play)
  else { $('#player').currentTime = local; if (play) $('#player').play().catch(() => {}) }
}

$('#player').addEventListener('timeupdate', () => {
  const t = currentTime()
  $('#t-now').textContent = fmt(t)
  if (S.playEnd != null && t >= S.playEnd) { $('#player').pause(); S.playEnd = null }
  requestAnimationFrame(drawTimeline)
  requestAnimationFrame(drawTrack)
})

// ------------------------------------------------------------ 타임라인
function drawTimeline() {
  const cv = $('#timeline')
  const p = S.project
  if (!p || cv.offsetParent === null) return
  const dpr = devicePixelRatio || 1
  const W = cv.clientWidth, H = cv.clientHeight
  if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr) }
  const g = cv.getContext('2d')
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.clearRect(0, 0, W, H)
  const dur = p.vod.duration || 1
  const x = t => t / dur * W
  const sig = S.signals
  const css = getComputedStyle(document.documentElement)
  if (sig?.chat?.length) {
    const val = sig.chat.map((c, i) => c + 2 * (sig.react[i] || 0) + 3 * (sig.gifts[i] || 0))
    const sorted = [...val].sort((a, b) => a - b)
    const top = sorted[Math.floor(sorted.length * 0.985)] || 1
    const bw = Math.max(1, W / val.length)
    g.fillStyle = css.getPropertyValue('--chat')
    for (let i = 0; i < val.length; i++) {
      const h = clamp(val[i] / top, 0, 1) * 40
      if (h > 0.5) { g.globalAlpha = 0.35 + 0.65 * clamp(val[i] / top, 0, 1); g.fillRect(i * sig.bin / dur * W, 46 - h, bw, h) }
    }
    g.globalAlpha = 1
    const vols = sig.vol.filter(v => v > -89)
    if (vols.length) {
      const vs = [...vols].sort((a, b) => a - b)
      const lo = vs[Math.floor(vs.length * 0.05)], hi = vs[vs.length - 1]
      g.strokeStyle = css.getPropertyValue('--vol')
      g.globalAlpha = 0.45
      g.lineWidth = 1
      g.beginPath()
      sig.vol.forEach((v, i) => { const y = 46 - clamp((v - lo) / (hi - lo || 1), 0, 1) * 40; i ? g.lineTo(i * sig.bin / dur * W, y) : g.moveTo(0, y) })
      g.stroke()
      g.globalAlpha = 1
    }
  } else {
    g.fillStyle = css.getPropertyValue('--muted')
    g.font = '12px sans-serif'
    g.fillText('AI 하이라이트 찾기를 하면 채팅 반응과 소리 크기가 표시돼요', 10, 28)
  }
  // 후보(제외된 것) 표시
  g.fillStyle = '#5b6273'
  for (const c of p.candidates || []) if (!p.clips.some(k => k.candidate === c.id)) g.fillRect(x(c.peak) - 1, 50, 2, 6)
  // 클립
  for (const c of p.clips) {
    const on = c.id === S.clipId
    g.fillStyle = css.getPropertyValue('--clip')
    g.globalAlpha = on ? 1 : 0.55
    g.fillRect(x(c.start), 58, Math.max(2, x(c.end) - x(c.start)), 12)
    if (on) { g.globalAlpha = 0.12; g.fillRect(x(c.start), 0, Math.max(2, x(c.end) - x(c.start)), H) }
  }
  g.globalAlpha = 1
  // 재생 위치
  g.fillStyle = '#fff'
  g.fillRect(x(currentTime()) - 0.5, 0, 1.5, H)
}
$('#timeline').addEventListener('click', e => {
  const r = e.currentTarget.getBoundingClientRect()
  seek((e.clientX - r.left) / r.width * S.project.vod.duration)
})
window.addEventListener('resize', () => drawTimeline())

// ------------------------------------------------------------ 클립 편집
function patchClip(patch, delay = 500) {
  const c = currentClip()
  if (!c) return
  Object.assign(c, patch)
  S.pending = {...(S.pending || {}), ...patch}
  clearTimeout(S.saveTimer)
  const id = c.id, pid = S.project.id
  S.saveTimer = setTimeout(async () => {
    const body = S.pending
    S.pending = null
    try {
      const saved = await api(`/api/projects/${pid}/clips/${id}`, {method: 'PATCH', body})
      const cur = S.project?.clips.find(x => x.id === id)
      if (cur) { cur.start = saved.start; cur.end = saved.end }
    } catch (e) { toast('저장 실패: ' + e.message) }
  }, delay)
  renderClips()
  drawTimeline()
}

function fillEditor(c) {
  $('#e-score').textContent = c.score != null ? `AI 점수 ${c.score}` : '직접 고른 구간'
  $('#e-score').className = 'badge' + (c.score >= 8 ? ' hi' : '')
  $('#e-reason').textContent = c.reason || ''
  $('#e-title').value = c.title || ''
  $('#e-desc').value = c.description || ''
  $('#e-tags').value = (c.hashtags || []).map(h => '#' + h).join(' ')
  fillTimes(c)
  $('#e-subs').checked = c.subtitles !== false
  $('#e-showtitle').checked = c.show_title !== false
  $('#e-style').value = c.sub_style || 'basic'
  $('#e-split').value = c.split_ratio ?? 0.4
  S.lastSegJson = JSON.stringify(c.segments || [])
  renderSegments(c)
  fillSubExtras(c)
  S.lastEditJson = JSON.stringify(c.edit || null)
  fillEdit(c)
  fillBand(c)
  renderLayout(c)
  loadFrame(c)
  refreshEditorStatus(c)
}

function fillTimes(c) {
  if (document.activeElement !== $('#e-start')) $('#e-start').value = fmt(c.start)
  if (document.activeElement !== $('#e-end')) $('#e-end').value = fmt(c.end)
  $('#e-len').textContent = `${(c.end - c.start).toFixed(1)}초`
  $('#e-len').style.color = c.end - c.start > 60 ? 'var(--danger)' : ''
}

function refreshEditorStatus(c) {
  // 자막: AI가 새로 만든 경우에만 목록을 다시 채운다(편집 중인 입력은 건드리지 않음)
  const sj = JSON.stringify(c.segments || [])
  if (sj !== S.lastSegJson && !document.activeElement?.closest('#e-segments')) { S.lastSegJson = sj; renderSegments(c) }
  const covered = c.segRange && c.segRange[0] <= c.start + 0.5 && c.segRange[1] >= c.end - 0.5
  $('#e-gen-subs').disabled = !!c.segBusy
  $('#e-gen-subs').textContent = c.segments?.length ? 'AI 자막 다시 만들기' : 'AI 자막 만들기'
  $('#e-sub-status').textContent = c.segBusy ? 'AI가 소리를 듣고 받아쓰는 중…' : c.segments?.length ? `자막 ${c.segments.length}줄${!covered && !c.segEdited ? ' · 구간이 바뀌어 만들 때 다시 받아써요' : ''}` : (c.subtitles !== false ? '만들 때 자동으로 받아써요' : '')
  $('#e-dyn').disabled = !!c.dynBusy
  const nd = (c.segments || []).filter(s => s.dyn).length
  $('#e-dyn').textContent = nd ? '🎬 AI 역동적 자막 다시 만들기' : '🎬 AI 역동적 자막'
  $('#e-dyn-status').textContent = c.dynBusy ? 'AI가 말투·감정·상황을 듣고 보며 연출하는 중…' : nd ? `연출된 자막 ${nd}줄${c.sub_dynamic ? '' : ' (꺼짐)'}` : ''
  // 쇼츠 편집: AI가 새 계획을 만든 경우에만 다시 채운다
  const ej = JSON.stringify(c.edit || null)
  if (ej !== S.lastEditJson && !document.activeElement?.closest('#x-body')) { S.lastEditJson = ej; fillEdit(c) }
  $('#x-plan').disabled = !!c.planBusy
  $('#x-plan').textContent = c.edit?.range ? 'AI 편집 다시 만들기' : 'AI 편집 만들기'
  $('#x-status').textContent = c.planBusy ? 'AI가 영상을 보고 들으며 편집을 계획하는 중…' : c.edit?.on === false ? '' : !c.edit?.range ? '만들 때 AI가 자동으로 편집해요' : editStale(c) ? '구간이 바뀌어 만들 때 다시 계획해요' : c.edit.edited ? '직접 고친 편집' : 'AI 편집 완료'
  const r = c.render
  const working = ['queued', 'working'].includes(r?.status)
  $('#e-render').disabled = working
  $('#e-render').textContent = r?.status === 'done' ? '다시 만들기' : '쇼츠 만들기'
  $('#e-render-status').innerHTML = working ? `<div>${esc(r.status === 'queued' ? '차례를 기다리는 중' : r.step || '만드는 중')} ${r.status === 'working' ? Math.round((r.progress || 0) * 100) + '%' : ''}</div><div class="bar"><div style="width:${(r.progress || 0) * 100}%"></div></div>`
    : r?.status === 'error' ? `<span class="error">실패: ${esc(r.error)}</span>` : ''
  $('#e-result').hidden = !(r?.status === 'done')
  if (r?.status === 'done') {
    const src = `${ENGINE}/api/projects/${S.project.id}/file/${r.file}`
    const v = $('#result-video')
    if (v.dataset.file !== r.file) { v.dataset.file = r.file; v.src = src }
    $('#e-download').href = src + '?download=1'
    $('#e-result-info').textContent = `${r.seconds}초 · 1080×1920 · ${new Date(r.at).toLocaleTimeString()}`
  }
}

function renderSegments(c) {
  const box = $('#e-segments')
  const segs = c.segments || []
  $('#e-add-seg').hidden = c.subtitles === false
  box.hidden = c.subtitles === false
  const dynOpts = v => '<option value="">연출 없음</option>' + Object.entries(DYN_NAMES).map(([k, n]) => `<option value="${k}"${k === v ? ' selected' : ''}>${n}</option>`).join('')
  box.innerHTML = segs.map((s, i) => `<div class="seg${s.sound ? ' sound' : ''}" data-i="${i}">
    <input class="t" data-k="start" value="${(s.start - c.start).toFixed(1)}" title="클립 시작 기준 초">
    <input class="t" data-k="end" value="${(s.end - c.start).toFixed(1)}" title="클립 시작 기준 초">
    <input data-k="text" value="${esc(s.text)}">
    <input class="em" data-k="em" value="${esc((s.em || []).join(', '))}" placeholder="강조 단어" title="색으로 강조할 단어 (쉼표로 구분)">
    <input type="color" data-k="emc" value="${(EM_HEX[s.color] || normHex(s.color) || '#FFE100').toLowerCase()}" title="강조 단어 색">
    <label class="snd" title="소리 자막: 비명·웃음처럼 말이 아닌 소리 (더 크게 흔들리며 나와요)"><input type="checkbox" data-k="sound"${s.sound ? ' checked' : ''}>🔊</label>
    <select data-k="anim" title="역동적 자막 움직임 (AI 역동적 자막을 켜면 적용)"${c.sub_dynamic ? '' : ' disabled'}>${dynOpts(s.dyn?.anim)}</select>
    <button class="ghost" data-del="${i}" title="삭제">×</button></div>`).join('')
}
$('#e-segments').addEventListener('input', e => {
  const c = currentClip()
  const row = e.target.closest('.seg')
  if (!c || !row) return
  const s = c.segments[Number(row.dataset.i)]
  const k = e.target.dataset.k
  if (k === 'text') s.text = e.target.value
  else if (k === 'emc') s.color = e.target.value.toUpperCase()
  else if (k === 'sound') { if (e.target.checked) s.sound = true; else delete s.sound; row.classList.toggle('sound', e.target.checked) }
  else if (k === 'anim') { if (e.target.value) s.dyn = {size: 1, tilt: 0, color: null, ...(s.dyn || {}), anim: e.target.value}; else delete s.dyn }
  else if (k === 'em') { s.em = e.target.value.split(',').map(x => x.trim()).filter(Boolean); if (!s.color) s.color = 'yellow' }
  else { const v = Number(e.target.value); if (!Number.isFinite(v)) return; s[k] = +(c.start + v).toFixed(2) }
  S.lastSegJson = JSON.stringify(c.segments)
  patchClip({segments: c.segments}, 700)
  c.segEdited = true
})
$('#e-segments').addEventListener('click', e => {
  const i = e.target.dataset?.del
  if (i == null) return
  const c = currentClip()
  c.segments.splice(Number(i), 1)
  S.lastSegJson = JSON.stringify(c.segments)
  renderSegments(c)
  patchClip({segments: c.segments}, 0)
})
$('#e-add-seg').onclick = () => {
  const c = currentClip()
  const last = c.segments?.at(-1)
  const a = last ? Math.min(c.end - 0.5, last.end + 0.1) : c.start + Math.max(0, currentTime() - c.start)
  c.segments = [...(c.segments || []), {start: +a.toFixed(2), end: +Math.min(c.end, a + 2).toFixed(2), text: '자막'}]
  S.lastSegJson = JSON.stringify(c.segments)
  renderSegments(c)
  patchClip({segments: c.segments}, 0)
}

$('#e-title').oninput = e => { patchClip({title: e.target.value}); drawPreview() }
$('#e-desc').oninput = e => patchClip({description: e.target.value})
$('#e-tags').oninput = e => patchClip({hashtags: e.target.value.split(/[\s,]+/).map(x => x.replace(/^#/, '')).filter(Boolean)})
$('#e-subs').onchange = e => { patchClip({subtitles: e.target.checked}, 0); renderSegments(currentClip()); refreshEditorStatus(currentClip()) }
$('#e-showtitle').onchange = e => { patchClip({show_title: e.target.checked}, 0); drawPreview() }
$('#e-style').onchange = e => { patchClip({sub_style: e.target.value}, 0); fillBoxes(currentClip()); drawPreview() }
$('#e-split').oninput = e => { patchClip({split_ratio: Number(e.target.value)}); drawPreview() }

function setTime(which, t) {
  const c = currentClip()
  const dur = S.project.vod.duration
  t = clamp(t, 0, dur)
  if (which === 'start') patchClip({start: +Math.min(t, c.end - 1).toFixed(2)})
  else patchClip({end: +Math.max(t, c.start + 1).toFixed(2)})
  fillTimes(c)
  refreshEditorStatus(c)
  const mid = (c.start + c.end) / 2
  if (Math.abs(mid - (S.frameT ?? mid)) > 20) loadFrame(c)
}
for (const which of ['start', 'end']) {
  $('#e-' + which).onchange = e => { const t = parseTime(e.target.value); if (t != null) setTime(which, t); else fillTimes(currentClip()) }
  $(`#e-${which}-now`).onclick = () => setTime(which, currentTime())
}
for (const b of document.querySelectorAll('[data-n]')) b.onclick = () => {
  const [which, d] = b.dataset.n.split(',')
  const c = currentClip()
  setTime(which, c[which] + Number(d))
  seek(which === 'start' ? c.start : Math.max(c.start, c.end - 2))
}
$('#e-play').onclick = () => { const c = currentClip(); S.playEnd = c.end; seek(c.start, true) }

$('#e-delete').onclick = async () => {
  const c = currentClip()
  if (!c || !confirm('이 클립을 지울까요?')) return
  await api(`/api/projects/${S.project.id}/clips/${c.id}`, {method: 'DELETE'}).catch(e => toast(e.message))
  S.project.clips = S.project.clips.filter(x => x !== c)
  S.clipId = null
  renderProject()
}

$('#e-gen-subs').onclick = async () => {
  const c = currentClip()
  if (!S.status?.account?.loggedIn) return toast('먼저 ChatGPT 로그인을 해 주세요.', 4000)
  await flushSave()
  c.segBusy = true
  refreshEditorStatus(c)
  try {
    const saved = await api(`/api/projects/${S.project.id}/clips/${c.id}/subtitles`, {method: 'POST'})
    Object.assign(c, {segments: saved.segments, segRange: saved.segRange, segBusy: false, segEdited: false})
    S.lastSegJson = JSON.stringify(c.segments)
    renderSegments(c)
  } catch (e) { toast(e.message, 5000); c.segBusy = false }
  refreshEditorStatus(c)
}

async function flushSave() {
  if (!S.pending) return
  clearTimeout(S.saveTimer)
  const c = currentClip()
  const body = S.pending
  S.pending = null
  await api(`/api/projects/${S.project.id}/clips/${c.id}`, {method: 'PATCH', body}).catch(e => toast('저장 실패: ' + e.message))
}

$('#e-render').onclick = async () => {
  const c = currentClip()
  if (c.subtitles !== false && !c.segments?.length && !S.status?.account?.loggedIn) return toast('자막을 만들려면 ChatGPT 로그인이 필요해요. 자막 없이 만들려면 "자막 넣기"를 끄세요.', 5000)
  if (c.end - c.start > 60 && !confirm(`클립이 ${Math.round(c.end - c.start)}초예요. 유튜브 쇼츠는 3분까지 되지만 60초 이하가 보통이에요. 그대로 만들까요?`)) return
  await flushSave()
  try {
    const r = await api(`/api/projects/${S.project.id}/clips/${c.id}/render`, {method: 'POST'})
    Object.assign(c, r)
    refreshEditorStatus(c)
    renderClips()
  } catch (e) { toast(e.message) }
}
$('#e-copy').onclick = () => {
  const c = currentClip()
  const text = [c.title, c.description, (c.hashtags || []).map(h => '#' + h).join(' ')].filter(Boolean).join('\n\n')
  navigator.clipboard.writeText(text).then(() => toast('복사했어요.'), () => toast('복사하지 못했어요.'))
}

// ------------------------------------------------------------ 쇼츠 편집 (컷·줌·효과 자막·효과음·훅·티저)
const EDIT_OPTS = ['cuts', 'zooms', 'emphasis', 'captions', 'sfx', 'effects', 'chats', 'hook', 'outro', 'teaser', 'progress', 'bgm']
const EM_HEX = {yellow: '#FFE100', red: '#FF4D4D', cyan: '#4DD9FF', green: '#7CFF6B', pink: '#FF6BD5'}
const DYN_NAMES = {pop: '톡 튀어나옴', shout: '쾅! 소리침', whisper: '속삭임', shake: '부들부들', zoomin: '확 커짐', bounce: '통통', slide: '옆에서 쓱', rise: '스르륵', typing: '한 글자씩', fade: '천천히', spin: '빙글', none: '효과 없음'}
const FX_NAMES = {shake: '흔들림', flash: '번쩍', gray: '흑백', red: '빨간 화면', blur: '흐림', lines: '집중선', glitch: '글리치', dark: '어둡게'}
const FX_TARGET = {all: '전체', cam: '캠만', game: '게임만'}
const CAP_AREA = {auto: '화면 기준', cam: '캠 안', game: '게임 안'}
const SFX_NAMES = {pop: '뿅', whoosh: '휙', ding: '띠링', boing: '띠용', impact: '쿵', tada: '짜잔', dun: '둥둥둥', record: '끼익', huh: '물음표'}
const CAP_STYLES = {impact: '노란 큰 글씨', shake: '흔들림', big: '아주 크게', small: '작은 상자', note: '상황 메모', thought: '속마음', label: '이름표'}
const CAP_POS = {top: '위', middle: '가운데', bottom: '아래'}

function editOn(c) { return c.edit?.on !== false }
function editOpt(c, k) { return editOn(c) && (c.edit?.opts?.[k] ?? true) }
function editStale(c) { const r = c.edit?.range; return !!r && !c.edit.edited && !(r[0] <= c.start + 0.5 && r[1] >= c.end - 0.5) }

function mergedCuts(c) {
  const rs = (c.edit?.cuts || []).map(r => [Math.max(c.start, r.start), Math.min(c.end, r.end)]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])
  const out = []
  for (const r of rs) { const l = out.at(-1); if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else out.push([...r]) }
  return out
}

function finalLength(c) {
  let len = c.end - c.start
  if (editOpt(c, 'cuts')) len -= mergedCuts(c).reduce((s, [a, b]) => s + b - a, 0)
  const tz = c.edit?.teaser
  if (editOpt(c, 'teaser') && tz) len += tz.end - tz.start
  return len
}

function fillEdit(c) {
  const e = c.edit || {}
  $('#x-on').checked = editOn(c)
  $('#x-body').hidden = !editOn(c)
  for (const el of document.querySelectorAll('#x-opts [data-opt]')) el.checked = e.opts?.[el.dataset.opt] ?? true
  if (document.activeElement !== $('#x-hook')) $('#x-hook').value = e.hook || ''
  if (document.activeElement !== $('#x-outro')) $('#x-outro').value = e.outro || ''
  pick('x-bar', e.bar_color, '#FF3B5C')
  fillBgm(c)
  renderEvents(c)
  drawTrack()
}

function editSummary(c) {
  const e = c.edit || {}
  const parts = [`${(c.end - c.start).toFixed(1)}초 → <b>${finalLength(c).toFixed(1)}초</b>`]
  if (editOpt(c, 'cuts') && e.cuts?.length) parts.push(`컷 ${e.cuts.length}`)
  if (editOpt(c, 'zooms') && e.zooms?.length) parts.push(`줌 ${e.zooms.length}`)
  if (editOpt(c, 'captions') && e.captions?.length) parts.push(`효과 자막 ${e.captions.length}`)
  if (editOpt(c, 'sfx') && e.sfx?.length) parts.push(`효과음 ${e.sfx.length}`)
  if (editOpt(c, 'effects') && e.effects?.length) parts.push(`화면 효과 ${e.effects.length}`)
  if (editOpt(c, 'chats') && e.chats?.length) parts.push(`채팅 ${e.chats.length}`)
  if (editOpt(c, 'emphasis')) { const n = (c.segments || []).filter(s => s.em?.length).length; if (n) parts.push(`강조 ${n}`) }
  if (editOpt(c, 'teaser') && e.teaser) parts.push('티저')
  return parts.join(' · ')
}

// 편집 항목 목록 (시간순)
function editEvents(c) {
  const e = c.edit || {}
  const list = []
  ;(e.cuts || []).forEach((x, i) => list.push({type: 'cut', i, t: x.start, x}))
  ;(e.zooms || []).forEach((x, i) => list.push({type: 'zoom', i, t: x.start, x}))
  ;(e.captions || []).forEach((x, i) => list.push({type: 'caption', i, t: x.start, x}))
  ;(e.sfx || []).forEach((x, i) => list.push({type: 'sfx', i, t: x.t, x}))
  ;(e.effects || []).forEach((x, i) => list.push({type: 'effect', i, t: x.start, x}))
  ;(e.chats || []).forEach((x, i) => list.push({type: 'chat', i, t: x.start, x}))
  if (e.teaser) list.push({type: 'teaser', i: 0, t: e.teaser.start, x: e.teaser})
  return list.sort((a, b) => a.t - b.t)
}

const KIND_LABEL = {cut: '컷', zoom: '줌', caption: '효과 자막', sfx: '효과음', effect: '화면 효과', chat: '시청자 채팅', teaser: '티저'}
const SIT_STYLES = ['note', 'thought', 'label']
const opt = (map, v) => Object.entries(map).map(([k, n]) => `<option value="${k}"${k === v ? ' selected' : ''}>${n}</option>`).join('')

function renderEvents(c) {
  const rel = t => (t - c.start).toFixed(1)
  $('#x-summary').innerHTML = editSummary(c)
  $('#x-events').innerHTML = editEvents(c).map(ev => {
    const x = ev.x
    let fields = ''
    const dur = `<input class="dur" data-f="dur" type="number" step="0.1" min="0.2" max="8" value="${(x.end - x.start).toFixed(1)}" title="길이(초)">초`
    if (ev.type === 'teaser') fields = `<span class="muted">${rel(x.start)}초 ~ ${rel(x.end)}초 (${(x.end - x.start).toFixed(1)}초)</span>`
    if (ev.type === 'cut') fields = `${dur} <span class="muted">잘라내기</span>`
    if (ev.type === 'zoom') fields = `${dur} <input class="num" data-f="scale" type="number" step="0.05" min="1.1" max="1.8" value="${x.scale}" title="배율">배`
    if (ev.type === 'caption') fields = `<input class="txt" data-f="text" value="${esc(x.text)}" maxlength="16"><select data-f="style">${opt(CAP_STYLES, x.style)}</select>` +
      (x.x >= 0 ? '<span class="muted" title="AI가 찾은 대상 위치 옆에 붙어요">📍대상 옆</span>' : `<select data-f="pos">${opt(CAP_POS, x.pos)}</select>` + (isSplit(c) ? `<select data-f="area">${opt(CAP_AREA, x.area || 'auto')}</select>` : '')) +
      `<input type="color" data-f="color" value="${(normHex(x.color) || '#FFE100').toLowerCase()}" title="글자색">${dur}`
    if (ev.type === 'chat') fields = `<input class="txt" data-f="text" value="${esc(x.text)}" maxlength="40" title="화면에 보일 채팅 글">${dur}`
    if (ev.type === 'sfx') fields = `<select data-f="kind">${opt(SFX_NAMES, x.kind)}</select>`
    if (ev.type === 'effect') fields = `<select data-f="kind">${opt(FX_NAMES, x.kind)}</select>` + (isSplit(c) ? `<select data-f="target">${opt(FX_TARGET, x.target || 'all')}</select>` : '') + dur
    return `<div class="ev" data-type="${ev.type}" data-i="${ev.i}">
      <span class="kind k-${ev.type}${ev.type === 'caption' && SIT_STYLES.includes(x.style) ? ' sit' : ''}">${ev.type === 'caption' && SIT_STYLES.includes(x.style) ? '상황 자막' : KIND_LABEL[ev.type]}</span>
      <span class="t" data-seek="${ev.t}" title="이 위치로 이동">${rel(ev.t)}초</span>
      <span class="fields">${fields}</span>
      <button class="ghost" data-delx title="지우기">×</button></div>`
  }).join('') || '<div class="muted small">편집 항목이 없어요. "AI 편집 만들기"를 누르거나 직접 추가하세요.</div>'
}

const LISTS = {cut: 'cuts', zoom: 'zooms', caption: 'captions', sfx: 'sfx', effect: 'effects', chat: 'chats'}

// 편집 계획을 직접 고쳤을 때 (AI가 다시 덮어쓰지 않게 표시)
function touchEdit(c, rerender = true) {
  c.edit.edited = true
  S.lastEditJson = JSON.stringify(c.edit)
  patchClip({edit: c.edit, editTouched: true}, 500)
  if (rerender) renderEvents(c)
  else $('#x-summary').innerHTML = editSummary(c)
  drawTrack()
  refreshEditorStatus(c)
}

function ensureEdit(c) {
  if (!c.edit) c.edit = {on: true, opts: {}}
  for (const k of ['cuts', 'zooms', 'captions', 'sfx', 'effects', 'chats']) c.edit[k] ||= []
  c.edit.opts ||= {}
  if (!c.edit.range) c.edit.range = [c.start, c.end] // 직접 만든 계획도 이 구간용
  return c.edit
}

$('#x-on').onchange = e => {
  const c = currentClip()
  ensureEdit(c).on = e.target.checked
  S.lastEditJson = JSON.stringify(c.edit)
  patchClip({edit: c.edit}, 0)
  fillEdit(c)
  refreshEditorStatus(c)
}
$('#x-opts').addEventListener('change', e => {
  const k = e.target.dataset.opt
  if (!k) return
  const c = currentClip()
  ensureEdit(c).opts[k] = e.target.checked
  S.lastEditJson = JSON.stringify(c.edit)
  patchClip({edit: c.edit}, 0)
  $('#x-summary').innerHTML = editSummary(c)
  drawTrack()
})
$('#x-hook').oninput = e => { const c = currentClip(); ensureEdit(c).hook = e.target.value; touchEdit(c, false) }
$('#x-events').addEventListener('input', e => {
  const f = e.target.dataset.f
  const row = e.target.closest('.ev')
  if (!f || !row) return
  const c = currentClip()
  const item = c.edit[LISTS[row.dataset.type]][Number(row.dataset.i)]
  if (f === 'dur') { const v = Number(e.target.value); if (!(v > 0)) return; item.end = +(item.start + Math.min(8, Math.max(0.2, v))).toFixed(2) }
  else if (f === 'scale') item.scale = Math.min(1.8, Math.max(1.1, Number(e.target.value) || 1.3))
  else if (f === 'color') item.color = e.target.value.toUpperCase()
  else item[f] = e.target.value
  touchEdit(c, f === 'style' || f === 'pos')
})
$('#x-events').addEventListener('click', e => {
  const row = e.target.closest('.ev')
  if (!row) return
  const c = currentClip()
  if (e.target.dataset.seek != null) return seek(Number(e.target.dataset.seek))
  if (e.target.dataset.delx == null) return
  if (row.dataset.type === 'teaser') c.edit.teaser = null
  else c.edit[LISTS[row.dataset.type]].splice(Number(row.dataset.i), 1)
  touchEdit(c)
})
for (const b of document.querySelectorAll('[data-addx]')) b.onclick = () => {
  if (b.dataset.addx === 'chat') return openChatPick()
  const c = currentClip()
  const e = ensureEdit(c)
  const t = clamp(currentTime(), c.start, c.end - 0.3)
  const r2 = x => +x.toFixed(2)
  if (b.dataset.addx === 'cut') e.cuts.push({start: r2(t), end: r2(Math.min(c.end, t + 1))})
  if (b.dataset.addx === 'effect') e.effects.push({start: r2(t), end: r2(Math.min(c.end, t + 1)), kind: 'shake', target: isSplit(c) ? 'cam' : 'all'})
  if (b.dataset.addx === 'situation') e.captions.push({start: r2(t), end: r2(Math.min(c.end, t + 2)), text: '(죽은 거 아님)', pos: 'top', style: 'note', area: isSplit(c) ? 'cam' : 'auto'})
  if (b.dataset.addx === 'zoom') {
    const cx = c.layout === 'crop' ? c.crop_x : c.layout === 'split' && c.game ? c.game.x + c.game.w / 2 : 0.5
    e.zooms.push({start: r2(t), end: r2(Math.min(c.end, t + 2)), scale: 1.35, x: cx, y: 0.45})
  }
  if (b.dataset.addx === 'caption') e.captions.push({start: r2(t), end: r2(Math.min(c.end, t + 1.5)), text: 'ㅋㅋㅋㅋ', pos: 'top', style: 'impact'})
  if (b.dataset.addx === 'sfx') e.sfx.push({t: r2(t), kind: 'pop'})
  touchEdit(c)
  if (!editOn(c)) { $('#x-on').checked = true; $('#x-on').onchange({target: $('#x-on')}) }
}
$('#x-plan').onclick = async () => {
  const c = currentClip()
  if (!S.status?.account?.loggedIn) return toast('먼저 ChatGPT 로그인을 해 주세요.', 4000)
  if (c.edit?.edited && !confirm('직접 고친 편집 내용이 AI가 새로 만든 계획으로 바뀌어요. 계속할까요?')) return
  await flushSave()
  c.planBusy = true
  refreshEditorStatus(c)
  try {
    const saved = await api(`/api/projects/${S.project.id}/clips/${c.id}/plan`, {method: 'POST'})
    Object.assign(c, {edit: saved.edit, segments: saved.segments, segRange: saved.segRange, planBusy: false})
    S.lastEditJson = JSON.stringify(c.edit)
    S.lastSegJson = JSON.stringify(c.segments)
    renderSegments(c)
    fillEdit(c)
  } catch (err) { toast(err.message, 5000); c.planBusy = false }
  refreshEditorStatus(c)
}

// 클립 안의 편집 표시 (잘라낼 곳·줌·효과 자막·효과음·티저·자막)
function drawTrack() {
  const c = currentClip()
  const cv = $('#x-track')
  if (!c || cv.offsetParent === null) return
  const dpr = devicePixelRatio || 1
  const W = cv.clientWidth, H = cv.clientHeight
  if (cv.width !== Math.round(W * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr) }
  const g = cv.getContext('2d')
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.clearRect(0, 0, W, H)
  const len = c.end - c.start || 1
  const x = t => (t - c.start) / len * W
  const e = c.edit || {}
  // 자막 (얇은 회색 막대)
  g.fillStyle = '#3a4150'
  for (const s of c.segments || []) if (s.end > c.start && s.start < c.end) g.fillRect(x(s.start), 57, Math.max(1, x(s.end) - x(s.start)), 4)
  if (editOn(c)) {
    if (editOpt(c, 'teaser') && e.teaser) { g.fillStyle = 'rgba(62,207,142,.55)'; g.fillRect(x(e.teaser.start), 2, x(e.teaser.end) - x(e.teaser.start), 8) }
    if (editOpt(c, 'zooms')) { g.fillStyle = 'rgba(79,163,255,.75)'; for (const z of e.zooms || []) g.fillRect(x(z.start), 12, Math.max(2, x(z.end) - x(z.start)), 10) }
    if (editOpt(c, 'captions')) { g.fillStyle = 'rgba(255,107,213,.8)'; for (const z of e.captions || []) g.fillRect(x(z.start), 24, Math.max(2, x(z.end) - x(z.start)), 4) }
    if (editOpt(c, 'chats')) { g.fillStyle = 'rgba(62,214,196,.85)'; for (const z of e.chats || []) g.fillRect(x(z.start), 29, Math.max(2, x(z.end) - x(z.start)), 4) }
    if (editOpt(c, 'effects')) { g.fillStyle = 'rgba(180,140,255,.85)'; for (const z of e.effects || []) g.fillRect(x(z.start), 34, Math.max(2, x(z.end) - x(z.start)), 8) }
    if (editOpt(c, 'sfx')) { g.fillStyle = '#ffcc33'; for (const s of e.sfx || []) g.fillRect(x(s.t) - 1, 44, 3, 10) }
    if (editOpt(c, 'cuts')) {
      for (const [a, b] of mergedCuts(c)) {
        g.fillStyle = 'rgba(15,17,21,.72)'
        g.fillRect(x(a), 0, Math.max(2, x(b) - x(a)), H)
        // 빗금
        g.save()
        g.beginPath()
        g.rect(x(a), 0, Math.max(2, x(b) - x(a)), H)
        g.clip()
        g.strokeStyle = 'rgba(138,146,165,.7)'
        g.beginPath()
        for (let k = x(a) - H; k < x(b); k += 6) { g.moveTo(k, H); g.lineTo(k + H, 0) }
        g.stroke()
        g.restore()
      }
    }
  }
  const now = currentTime()
  if (now >= c.start && now <= c.end) { g.fillStyle = '#fff'; g.fillRect(x(now) - 0.5, 0, 1.5, H) }
}
$('#x-track').addEventListener('click', e => {
  const c = currentClip()
  const r = e.currentTarget.getBoundingClientRect()
  seek(c.start + (e.clientX - r.left) / r.width * (c.end - c.start))
})

// ------------------------------------------------------------ 화면 구성 편집
const frameImg = $('#frame-img')

function loadFrame(c) {
  const t = Math.round((c.start + c.end) / 2)
  if (S.frameT === t && frameImg.src) return drawPreview()
  S.frameT = t
  $('#frame-loading').hidden = false
  frameImg.onload = () => { $('#frame-loading').hidden = true; renderLayout(currentClip()); drawPreview() }
  frameImg.onerror = () => { $('#frame-loading').textContent = '장면을 불러오지 못했어요.' }
  frameImg.crossOrigin = 'anonymous'
  frameImg.src = `${ENGINE}/api/projects/${S.project.id}/frame?t=${t}`
}

for (const b of document.querySelectorAll('#e-layout button')) b.onclick = () => {
  const c = currentClip()
  const patch = {layout: b.dataset.l}
  if (b.dataset.l === 'split' && !c.cam) patch.cam = {x: 0.7, y: 0.65, w: 0.28, h: 0.33}
  if (b.dataset.l === 'split' && !c.game) patch.game = {x: 0, y: 0, w: 1, h: 1}
  patchClip(patch, 0)
  renderLayout(c)
  drawPreview()
}

const LAYOUT_HELP = {
  crop: '노란 상자를 좌우로 끌어 세로로 보여 줄 부분을 고르세요.',
  fit: '화면 전체를 가운데에 놓고, 위아래는 흐리게 채워요. 글씨가 많거나 넓은 화면에 좋아요.',
  split: '노란 상자(캠)는 위쪽에, 파란 상자(게임)는 아래쪽에 들어가요. 상자를 끌어 옮기고, 오른쪽 아래 모서리로 크기를 바꾸세요.',
}

function renderLayout(c) {
  for (const b of document.querySelectorAll('#e-layout button')) b.classList.toggle('on', b.dataset.l === c.layout)
  $('#layout-help').textContent = LAYOUT_HELP[c.layout] || ''
  $('#split-ctl').hidden = c.layout !== 'split'
  const wrap = $('#frame-edit')
  for (const el of wrap.querySelectorAll('.box')) el.remove()
  if (c.layout === 'crop') {
    const ar = frameAspect()
    const w = (9 / 16) / ar // 원본 너비 대비 세로 화면 비율
    addBox(wrap, 'crop', {x: clamp(c.crop_x - w / 2, 0, 1 - w), y: 0, w, h: 1}, false, r => patchClip({crop_x: +(r.x + r.w / 2).toFixed(4)}))
  } else if (c.layout === 'split') {
    addBox(wrap, 'game', c.game || {x: 0, y: 0, w: 1, h: 1}, true, r => patchClip({game: r}), 'second', '게임')
    addBox(wrap, 'cam', c.cam || {x: 0.7, y: 0.65, w: 0.28, h: 0.33}, true, r => patchClip({cam: r}), 'cam', '캠')
  }
}

function frameAspect() { return frameImg.naturalWidth ? frameImg.naturalWidth / frameImg.naturalHeight : 16 / 9 }

function addBox(wrap, name, r, resizable, onChange, cls = '', tag = '') {
  const el = document.createElement('div')
  el.className = 'box ' + cls
  if (tag) el.innerHTML = `<span class="tag">${tag}</span>`
  if (resizable) el.insertAdjacentHTML('beforeend', '<span class="handle"></span>')
  const place = () => Object.assign(el.style, {left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%'})
  place()
  wrap.appendChild(el)
  el.addEventListener('pointerdown', e => {
    e.preventDefault()
    el.setPointerCapture(e.pointerId)
    const rect = wrap.getBoundingClientRect()
    const sx = e.clientX, sy = e.clientY, o = {...r}
    const resize = e.target.classList.contains('handle')
    const move = ev => {
      const dx = (ev.clientX - sx) / rect.width, dy = (ev.clientY - sy) / rect.height
      if (resize) { r.w = clamp(o.w + dx, 0.05, 1 - r.x); r.h = clamp(o.h + dy, 0.05, 1 - r.y) }
      else { r.x = clamp(o.x + dx, 0, 1 - r.w); r.y = clamp(o.y + (name === 'crop' ? 0 : dy), 0, 1 - r.h) }
      place()
      drawPreview(name, r)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      const out = {x: +r.x.toFixed(4), y: +r.y.toFixed(4), w: +r.w.toFixed(4), h: +r.h.toFixed(4)}
      onChange(out)
      drawPreview()
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  })
}

// 엔진(media.py)과 같은 방식으로 영역을 목표 비율에 맞춘다
function fitRegion(r, outW, outH, sw, sh) {
  let rx = r.x * sw, ry = r.y * sh, rw = r.w * sw, rh = r.h * sh
  const target = outW / outH
  if (rw / rh > target) { const nw = rh * target; rx += (rw - nw) / 2; rw = nw } else { const nh = rw / target; ry += (rh - nh) / 2; rh = nh }
  rw = Math.min(rw, sw); rh = Math.min(rh, sh)
  return [clamp(rx, 0, sw - rw), clamp(ry, 0, sh - rh), rw, rh]
}

// 미리보기 화면의 영역 계산 (엔진 subs.mjs와 같은 방식, 1920 기준을 미리보기 크기로)
function previewGeom(c, W) {
  const k = W / 1080
  const b = c.band?.on ? bandOf(c) : null
  const bh = b ? Math.round(clamp(Number(b.size) || 0.16, 0.06, 0.4) * 1920 / 4) * 4 : 0
  return {k, b, bh: bh * k, vy0: (b && b.pos === 'top' ? bh : 0) * k, vh: (1920 - bh) * k}
}
function panelOf(c, G, panel) {
  if (isSplit(c) && (panel === 'cam' || panel === 'game')) {
    const top = Math.round((c.split_ratio ?? 0.4) * G.vh)
    return panel === 'cam' ? [G.vy0, top] : [G.vy0 + top, G.vh - top]
  }
  return [G.vy0, G.vh]
}
// 말 자막 기준점: 직접 정했으면 가운데(an5), 아니면 아래 가운데(an2)
function subAnchor(c, G, W) {
  const p = c.sub_pos
  if (p) { const [y0, h] = panelOf(c, G, p.panel); return {an: 5, x: (p.x ?? 0.5) * W, y: y0 + p.y * h} }
  const kk = G.vh / (1920 * G.k)
  let base
  if (isSplit(c)) base = G.vy0 / G.k + (c.split_ratio ?? 0.4) * G.vh / G.k + 260 * kk
  else if (c.layout === 'fit') base = G.vy0 / G.k + 1450 * kk
  else base = G.vy0 / G.k + 1540 * kk
  return {an: 2, x: W / 2, y: base * G.k}
}

function drawPreview(liveName, liveRect) {
  const c = currentClip()
  const cv = $('#preview')
  const g = cv.getContext('2d')
  const W = cv.width, FH = cv.height
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.fillStyle = '#000'
  g.fillRect(0, 0, W, FH)
  if (!c || !frameImg.naturalWidth) return
  const G = previewGeom(c, W)
  const H = G.vh
  const sw = frameImg.naturalWidth, sh = frameImg.naturalHeight
  const live = (name, v) => (liveName === name ? liveRect : v)
  g.save()
  g.beginPath(); g.rect(0, G.vy0, W, H); g.clip()
  g.translate(0, G.vy0)
  if (c.layout === 'crop') {
    const cw = Math.min(sw, sh * W / H)
    const cr = live('crop', null)
    const cx = cr ? cr.x + cr.w / 2 : c.crop_x
    g.drawImage(frameImg, clamp(cx * sw - cw / 2, 0, sw - cw), 0, cw, sh, 0, 0, W, H)
  } else if (c.layout === 'fit') {
    const s = Math.max(W / sw, H / sh)
    g.filter = 'blur(6px) brightness(0.88)'
    g.drawImage(frameImg, (W - sw * s) / 2, (H - sh * s) / 2, sw * s, sh * s)
    g.filter = 'none'
    const fh = W * sh / sw
    g.drawImage(frameImg, 0, (H - fh) * (c.fit_y ?? 0.5), W, fh)
  } else {
    const topH = Math.round(H * (c.split_ratio ?? 0.4))
    const cam = live('cam', c.cam) || {x: 0.7, y: 0.65, w: 0.28, h: 0.33}
    const game = live('game', c.game) || {x: 0, y: 0, w: 1, h: 1}
    g.drawImage(frameImg, ...fitRegion(cam, W, topH, sw, sh), 0, 0, W, topH)
    g.drawImage(frameImg, ...fitRegion(game, W, H - topH, sw, sh), 0, topH, W, H - topH)
  }
  g.restore()

  // 꾸미기 공간
  if (G.b) {
    const b = G.b
    const y0 = b.pos === 'top' ? 0 : FH - G.bh
    if (b.bg2) { const gr = g.createLinearGradient(0, y0, 0, y0 + G.bh); gr.addColorStop(0, b.bg || '#111'); gr.addColorStop(1, b.bg2); g.fillStyle = gr } else g.fillStyle = b.bg || '#111'
    g.fillRect(0, y0, W, G.bh)
    let x0 = 40 * G.k, x1 = W - 40 * G.k
    const img = b.logo ? logoImage(b.cutout === false ? b.logo.replace(/\.png$/, '_full.png') : b.logo) : null
    if (b.logo) {
      const lh = G.bh * (b.logo_size || 0.8)
      const lw = Math.min(W * 0.6, lh * (b.logo_aspect || 1))
      const lx = b.logo_pos === 'right' ? W - 40 * G.k - lw : b.logo_pos === 'center' ? (W - lw) / 2 : 40 * G.k
      if (img) g.drawImage(img, lx, y0 + (G.bh - lh) / 2, lw, lh)
      if (b.logo_pos === 'right') x1 = lx - 30 * G.k
      else if (b.logo_pos !== 'center') x0 = lx + lw + 30 * G.k
    }
    if (b.text) {
      const size = (b.text_size || 64) * G.k
      g.font = `${b.text_italic ? 'italic ' : ''}${b.text_bold === false ? '' : 'bold '}${size}px "${b.text_font || 'Malgun Gothic'}", sans-serif`
      const align = b.text_align === 'left' ? 'left' : b.text_align === 'right' ? 'right' : 'center'
      g.textAlign = align
      g.textBaseline = 'middle'
      const tx = align === 'left' ? x0 : align === 'right' ? x1 : (x0 + x1) / 2
      const lines = String(b.text).split('\n')
      lines.forEach((ln, i) => {
        const ty = y0 + G.bh / 2 + (i - (lines.length - 1) / 2) * size * 1.15
        const L = boxLook(c, 'band', b.text_style === 'box', b.text_outline || '#000000', 0)
        const st = L.boxed ? 'box' : b.text_style === 'box' ? 'outline' : (b.text_style || 'outline')
        if (st === 'box') { const m = g.measureText(ln).width; g.fillStyle = L.color; g.globalAlpha = L.op; const bx = align === 'left' ? tx : align === 'right' ? tx - m : tx - m / 2; g.fillRect(bx - 6 * G.k, ty - size * 0.62, m + 12 * G.k, size * 1.24); g.globalAlpha = 1 }
        if (st === 'neon') { g.shadowColor = b.text_color || '#fff'; g.shadowBlur = 10 }
        if (st === 'shadow' || st === '3d') { g.shadowColor = st === '3d' ? (b.text_outline || '#000') : 'rgba(0,0,0,.7)'; g.shadowOffsetX = g.shadowOffsetY = st === '3d' ? 2 : 1.5 }
        if ((st === 'outline' || st === 'shadow' || st === '3d') && (b.text_bord ?? 6) > 0) { g.lineWidth = (b.text_bord ?? 6) * G.k * 2; g.strokeStyle = b.text_outline || '#000'; g.lineJoin = 'round'; g.strokeText(ln, tx, ty) }
        g.fillStyle = st === 'neon' ? '#fff' : (b.text_color || '#fff')
        g.fillText(ln, tx, ty)
        g.shadowBlur = 0; g.shadowOffsetX = g.shadowOffsetY = 0
      })
      g.textBaseline = 'alphabetic'
    }
  }

  // 글자 미리보기
  g.textAlign = 'center'
  g.lineJoin = 'round'
  const wrap = (t, max) => {
    t = String(t).trim()
    if (t.length <= max) return [t]
    let best = -1
    for (let i = 0; i < t.length; i++) if (t[i] === ' ' && (best < 0 || Math.abs(i - t.length / 2) < Math.abs(best - t.length / 2))) best = i
    return best > 0 ? [t.slice(0, best), t.slice(best + 1)] : [t]
  }
  const k = G.k
  if (c.show_title !== false && c.title) {
    const lines = wrap(c.title, 12), size = 96 * k
    g.font = `bold ${size}px "Malgun Gothic", sans-serif`
    g.lineWidth = size / 5; g.strokeStyle = '#000'; g.fillStyle = '#fff'
    const ty = G.vy0 + (c.layout === 'fit' ? 300 : 120) * k * (G.vh / (1920 * k))
    lines.forEach((ln, i) => { const yy = ty + size * (i + 0.9); g.strokeText(ln, W / 2, yy); g.fillText(ln, W / 2, yy) })
  }
  S.subBox = null
  if (c.subtitles !== false) {
    const seg = (c.segments || []).find(s => s.start <= currentTime() && s.end > currentTime()) || c.segments?.[0]
    const def = STYLE_COLORS[c.sub_style] || STYLE_COLORS.basic
    const size = (c.sub_style === 'box' ? 80 : 86) * k
    const lines = wrap(seg?.text || '자막이 여기에 나와요', 14)
    const A = subAnchor(c, G, W)
    g.font = `bold ${size}px "Malgun Gothic", sans-serif`
    const tw = Math.max(...lines.map(l => g.measureText(l).width))
    const th = lines.length * size * 1.15
    const top = A.an === 5 ? A.y - th / 2 : A.y - th
    const L = boxLook(c, 'sub', c.sub_style === 'box', c.sub_outline || def[1], 38)
    if (L.boxed) { g.fillStyle = L.color; g.globalAlpha = L.op; g.fillRect(A.x - tw / 2 - 6, top - 2, tw + 12, th + 4); g.globalAlpha = 1 }
    g.lineWidth = size / 5
    g.strokeStyle = c.sub_style === 'box' && !L.boxed ? L.color : (c.sub_outline || def[1])
    g.fillStyle = c.sub_color || def[0]
    lines.forEach((ln, i) => { const yy = top + size * (i + 0.95); if (!L.boxed) g.strokeText(ln, A.x, yy); g.fillText(ln, A.x, yy) })
    // 끌어서 옮기는 반투명 자막 상자
    const bx = {x0: A.x - tw / 2 - 8, y0: top - 6, x1: A.x + tw / 2 + 8, y1: top + th + 6}
    S.subBox = bx
    g.save()
    g.fillStyle = 'rgba(255,204,51,.14)'
    g.strokeStyle = 'rgba(255,204,51,.95)'
    g.setLineDash([4, 3]); g.lineWidth = 1.2
    g.fillRect(bx.x0, bx.y0, bx.x1 - bx.x0, bx.y1 - bx.y0)
    g.strokeRect(bx.x0, bx.y0, bx.x1 - bx.x0, bx.y1 - bx.y0)
    g.restore()
    // 캠·게임 경계선
    if (isSplit(c) && S.dragSub) {
      const [cy0, ch] = panelOf(c, G, 'cam')
      g.strokeStyle = 'rgba(79,163,255,.9)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(0, cy0 + ch); g.lineTo(W, cy0 + ch); g.stroke(); g.setLineDash([])
    }
  }
}

// 미리보기에서 자막 상자 끌기 → 영역(캠·게임·전체)과 영역 안 위치로 저장
;(() => {
  const cv = $('#preview')
  const toCanvas = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height] }
  const inBox = ([x, y]) => S.subBox && x >= S.subBox.x0 && x <= S.subBox.x1 && y >= S.subBox.y0 && y <= S.subBox.y1
  let start = null
  cv.addEventListener('pointermove', e => {
    const p = toCanvas(e)
    if (!S.dragSub) { cv.classList.toggle('drag-sub', inBox(p)); return }
    const c = currentClip()
    const G = previewGeom(c, cv.width)
    const cx = start.ax + (p[0] - start.p[0]), cy = start.ay + (p[1] - start.p[1])
    let panel = 'screen'
    if (isSplit(c)) { const [y0, h] = panelOf(c, G, 'cam'); panel = cy < y0 + h ? 'cam' : 'game' }
    const [y0, h] = panelOf(c, G, panel)
    c.sub_pos = {panel, x: +clamp(cx / cv.width, 0.08, 0.92).toFixed(3), y: +clamp((cy - y0) / h, 0.03, 0.97).toFixed(3)}
    drawPreview()
    fillSubPos(c)
  })
  cv.addEventListener('pointerdown', e => {
    const p = toCanvas(e)
    if (!inBox(p)) return
    const c = currentClip()
    const G = previewGeom(c, cv.width)
    const A = subAnchor(c, G, cv.width)
    // 아래 기준점(an2)이면 상자 가운데로 바꿔 잡는다
    const ay = A.an === 5 ? A.y : (S.subBox.y0 + S.subBox.y1) / 2
    start = {p, ax: A.x, ay}
    S.dragSub = true
    cv.setPointerCapture(e.pointerId)
  })
  const end = () => {
    if (!S.dragSub) return
    S.dragSub = false
    const c = currentClip()
    if (c?.sub_pos) setSubPos(c.sub_pos)
  }
  cv.addEventListener('pointerup', end)
  cv.addEventListener('pointercancel', end)
})()

// ------------------------------------------------------------ 색 고르기 (팔레트 · 색 상자 · 색상 코드)
const PALETTE = ['#FFFFFF', '#FFE100', '#FF9A2E', '#FF4D4D', '#FF6BD5', '#B48CFF', '#4DD9FF', '#7CFF6B', '#111111']
const pickers = {}
const normHex = v => {
  const m = String(v || '').trim().match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i)
  if (!m) return null
  const h = m[1].length === 3 ? [...m[1]].map(x => x + x).join('') : m[1]
  return '#' + h.toUpperCase()
}
function initColorPicks() {
  for (const el of document.querySelectorAll('.color-pick[data-target]')) {
    el.innerHTML = PALETTE.map(c => `<button type="button" class="sw" data-c="${c}" style="background:${c}" title="${c}"></button>`).join('') +
      '<input type="color" title="색 고르기"><input class="hex" maxlength="7" placeholder="#RRGGBB" title="색상 코드 (#RRGGBB)">' +
      (el.dataset.reset ? '<button type="button" class="ghost reset" title="스타일 기본색으로">기본</button>' : '')
    const pk = {value: null, fallback: '#FFFFFF', onChange: null}
    pk.set = (v, fire) => {
      const h = v == null ? null : normHex(v)
      pk.value = h
      el.querySelector('input[type=color]').value = (h || pk.fallback).toLowerCase()
      const hx = el.querySelector('.hex')
      if (document.activeElement !== hx) hx.value = h || ''
      hx.placeholder = pk.fallback
      for (const b of el.querySelectorAll('.sw')) b.classList.toggle('on', b.dataset.c === (h || pk.fallback))
      if (fire) pk.onChange?.(h)
    }
    el.addEventListener('click', e => {
      if (e.target.dataset.c) pk.set(e.target.dataset.c, true)
      else if (e.target.classList.contains('reset')) pk.set(null, true)
    })
    el.querySelector('input[type=color]').addEventListener('input', e => pk.set(e.target.value, true))
    el.querySelector('.hex').addEventListener('input', e => { const h = normHex(e.target.value); if (h) pk.set(h, true) })
    pickers[el.dataset.target] = pk
  }
}
initColorPicks()
function pick(id, value, fallback = '#FFFFFF') { const p = pickers[id]; p.fallback = fallback; p.set(value, false) }
function onPick(id, fn) { pickers[id].onChange = fn }

// ------------------------------------------------------------ 자막 꾸미기 (색 · 소리 자막 · 역동적 자막 · 위치)
const STYLE_COLORS = {basic: ['#FFFFFF', '#000000'], yellow: ['#FFE100', '#000000'], box: ['#FFFFFF', '#000000']}
function fillSubExtras(c) {
  const d = STYLE_COLORS[c.sub_style] || STYLE_COLORS.basic
  pick('e-color', c.sub_color, d[0])
  pick('e-outline', c.sub_outline, d[1])
  $('#e-sounds').value = c.sub_sounds === 'off' ? 'off' : 'literal'
  $('#e-dyn-on').checked = !!c.sub_dynamic
  fillSubPos(c)
  fillBoxes(c)
}

// 자막 상자: 종류마다 상자 넣기·빼기·투명도·색
const BOX_CATS = [
  ['sub', '말 자막', '아래에 나오는 말 자막(소리 자막·역동적 자막 포함)'],
  ['title', '제목', '맨 위 쇼츠 제목'],
  ['hook', '훅·엔딩 문구', '처음 2초 큰 문구와 마지막 마무리 문구'],
  ['caption', '효과·상황 자막', '밈 문구, 상황 메모, 속마음, 이름표 (상황 메모·이름표·작은 상자는 원래 상자가 있어요)'],
  ['chat', '시청자 채팅', '시청자 채팅 말풍선'],
  ['band', '꾸미기 공간 글자', '위·아래 꾸미기 공간의 글자'],
]
const BOX_MODES = {auto: '기본 모양', box: '상자 넣기', none: '상자 빼기'}
// 기본 모양일 때 상자의 투명도(표시용)
function boxDefault(c, k) {
  if (k === 'sub') return c.sub_style === 'box' ? 38 : null
  if (k === 'chat') return 3
  if (k === 'band') return c.band?.text_style === 'box' ? 0 : null
  if (k === 'caption') return 0
  return null
}
function fillBoxes(c) {
  const bx = c.boxes || {}
  $('#e-box-rows').innerHTML = BOX_CATS.map(([k, name, tip]) => {
    const b = bx[k] || {}
    const mode = BOX_MODES[b.mode] ? b.mode : 'auto'
    const def = boxDefault(c, k)
    const hasBox = mode === 'box' || (mode === 'auto' && def !== null)
    const a = b.alpha ?? (mode === 'box' && def === null ? 40 : def ?? 40)
    return `<span title="${esc(tip)}">${name}</span>
      <select data-box="${k}" data-f="mode">${opt(BOX_MODES, mode)}</select>
      <input type="range" min="0" max="100" step="5" data-box="${k}" data-f="alpha" value="${a}" ${hasBox ? '' : 'disabled'} title="투명도 (0% 꽉 찬 상자 ~ 100% 안 보임)">
      <span class="pct${b.alpha == null ? ' def' : ''}">${hasBox ? a + '%' : '상자 없음'}</span>
      <input type="color" data-box="${k}" data-f="color" value="${(normHex(b.color) || (k === 'chat' || k === 'caption' ? '#ffffff' : '#000000')).toLowerCase()}" title="상자 색" ${hasBox || mode === 'none' ? '' : 'disabled'}>
      <button class="ghost small" data-box="${k}" data-f="reset" title="이 종류를 기본 모양으로">기본</button>`
  }).join('')
}
// 미리보기용: 상자를 그릴지, 색, 불투명도(0~1). 엔진(subs.mjs styleWithBox)과 같은 규칙
function boxLook(c, k, defBoxed, defColor, defAlpha) {
  const b = c.boxes?.[k] || {}
  const mode = BOX_MODES[b.mode] ? b.mode : 'auto'
  const alpha = b.alpha ?? (defBoxed ? defAlpha : 40)
  const boxed = (mode === 'box' || (mode === 'auto' && defBoxed)) && alpha < 100
  return {boxed, color: normHex(b.color) || (defBoxed ? defColor : '#000000'), op: 1 - alpha / 100}
}
function setBox(k, patch) {
  const c = currentClip()
  const boxes = {...(c.boxes || {})}
  boxes[k] = patch === null ? undefined : {...(boxes[k] || {}), ...patch}
  if (!boxes[k]) delete boxes[k]
  patchClip({boxes}, 300)
  fillBoxes(c)
  drawPreview()
}
$('#e-box-rows').addEventListener('input', e => {
  const {box: k, f} = e.target.dataset
  if (!k || f !== 'alpha') return
  e.target.nextElementSibling.textContent = e.target.value + '%'
  e.target.nextElementSibling.classList.remove('def')
  const c = currentClip()
  c.boxes = {...(c.boxes || {}), [k]: {...(c.boxes?.[k] || {}), alpha: Number(e.target.value)}}
  patchClip({boxes: c.boxes}, 400)
  drawPreview()
})
$('#e-box-rows').addEventListener('change', e => {
  const {box: k, f} = e.target.dataset
  if (!k) return
  if (f === 'mode') setBox(k, {mode: e.target.value})
  if (f === 'color') setBox(k, {color: e.target.value.toUpperCase()})
})
$('#e-box-rows').addEventListener('click', e => {
  const {box: k, f} = e.target.dataset
  if (k && f === 'reset') setBox(k, null)
})
$('#e-box-reset').onclick = () => { patchClip({boxes: null}, 0); fillBoxes(currentClip()); drawPreview() }
// 자막 모양(글꼴·색·테두리·위치·소리 자막)과 자막 상자 설정을 다른 클립에도 똑같이
const SUB_LOOK = ['sub_style', 'sub_color', 'sub_outline', 'sub_sounds', 'sub_pos', 'boxes']
$('#e-box-all').onclick = async () => {
  const c = currentClip()
  const others = S.project.clips.filter(x => x.id !== c.id)
  if (!others.length) return toast('다른 클립이 없어요.')
  if (!confirm(`이 클립의 자막 모양(글꼴·색·테두리·위치)과 자막 상자 설정을 다른 클립 ${others.length}개에도 똑같이 적용할까요?`)) return
  await flushSave()
  const body = Object.fromEntries(SUB_LOOK.map(k => [k, c[k] ?? null]))
  const done = []
  for (const x of others) {
    try { await api(`/api/projects/${S.project.id}/clips/${x.id}`, {method: 'PATCH', body}); Object.assign(x, structuredClone(body)); done.push(x) } catch {}
  }
  await afterApplyAll([c, ...done], `클립 ${done.length}개에 적용했어요.`)
}

// 모든 클립에 적용한 뒤: 이미 완성된 쇼츠는 새 설정으로 다시 만들어야 바뀐다 → 한 번에 다시 만들기
async function afterApplyAll(clips, msg) {
  renderClips()
  const made = clips.filter(x => x.render?.status === 'done' || x.render?.status === 'error')
  if (!made.length) return toast(msg, 3000)
  if (!confirm(`${msg}\n\n이미 완성된 쇼츠 ${made.length}개는 다시 만들어야 새 설정이 들어가요. 지금 다시 만들까요?`))
    return toast('완성된 쇼츠는 "다시 만들기"를 눌러야 새 설정으로 바뀌어요.', 4500)
  let ok = 0
  for (const x of made) {
    try { Object.assign(x, await api(`/api/projects/${S.project.id}/clips/${x.id}/render`, {method: 'POST'})); ok++ } catch (e) { toast(e.message) }
  }
  renderClips()
  const cur = currentClip()
  if (cur) refreshEditorStatus(cur)
  toast(`쇼츠 ${ok}개를 다시 만들고 있어요.`, 3000)
}
onPick('e-color', h => { patchClip({sub_color: h}, 300); drawPreview() })
onPick('e-outline', h => { patchClip({sub_outline: h}, 300); drawPreview() })
$('#e-sounds').onchange = e => {
  patchClip({sub_sounds: e.target.value}, 0)
  const c = currentClip()
  if (c.segments?.length) toast('바꾼 방식은 "AI 자막 다시 만들기"를 누르면 적용돼요.', 3500)
}
$('#e-dyn-on').onchange = e => { patchClip({sub_dynamic: e.target.checked}, 0); renderSegments(currentClip()) }
$('#e-dyn').onclick = async () => {
  const c = currentClip()
  if (!S.status?.account?.loggedIn) return toast('먼저 ChatGPT 로그인을 해 주세요.', 4000)
  await flushSave()
  c.dynBusy = true
  refreshEditorStatus(c)
  try {
    const saved = await api(`/api/projects/${S.project.id}/clips/${c.id}/dynamic`, {method: 'POST'})
    Object.assign(c, {segments: saved.segments, segRange: saved.segRange, sub_dynamic: true, dynBusy: false})
    S.lastSegJson = JSON.stringify(c.segments)
    $('#e-dyn-on').checked = true
    renderSegments(c)
    toast('AI가 자막마다 연출을 정했어요. 자막 줄 오른쪽에서 움직임을 바꿀 수 있어요.', 3500)
  } catch (e) { toast(e.message, 5000); c.dynBusy = false }
  refreshEditorStatus(c)
}

// 말 자막 위치: 영역(캠·게임·전체) + 위·가운데·아래, 미리보기에서 끌어 세밀하게
function isSplit(c) { return c.layout === 'split' && !!c.cam }
function fillSubPos(c) {
  const p = c.sub_pos
  const sel = $('#e-pos-panel')
  for (const o of sel.options) o.hidden = (o.value === 'cam' || o.value === 'game') && !isSplit(c)
  sel.value = p ? (isSplit(c) && (p.panel === 'cam' || p.panel === 'game') ? p.panel : 'screen') : ''
  for (const b of document.querySelectorAll('#e-pos-y button')) b.classList.toggle('on', !!p && Math.abs(Number(b.dataset.v) - p.y) < 0.02)
  $('#e-pos-info').textContent = p ? `가로 ${Math.round((p.x ?? 0.5) * 100)}% · 세로 ${Math.round(p.y * 100)}%` : '미리보기의 점선 상자를 끌어 옮길 수 있어요'
}
function setSubPos(pos) {
  const c = currentClip()
  patchClip({sub_pos: pos}, 300)
  fillSubPos(c)
  drawPreview()
}
$('#e-pos-panel').onchange = e => {
  const c = currentClip()
  const v = e.target.value
  if (!v) return setSubPos(null)
  setSubPos({panel: v, x: c.sub_pos?.x ?? 0.5, y: c.sub_pos?.y ?? (v === 'cam' ? 0.82 : 0.8)})
}
for (const b of document.querySelectorAll('#e-pos-y button')) b.onclick = () => {
  const c = currentClip()
  const panel = c.sub_pos?.panel || (isSplit(c) ? 'game' : 'screen')
  setSubPos({panel, x: c.sub_pos?.x ?? 0.5, y: Number(b.dataset.v)})
}

// ------------------------------------------------------------ 위·아래 꾸미기 공간
const BAND_DEFAULT = {on: true, pos: 'bottom', size: 0.16, bg: '#111111', bg2: null, logo: null, logo_aspect: 1, cutout: true, logo_pos: 'left', logo_size: 0.8,
  text: '', text_font: 'Malgun Gothic', text_size: 64, text_color: '#FFFFFF', text_outline: '#000000', text_bord: 6, text_style: 'outline', text_anim: 'none', text_align: 'auto', text_bold: true, text_italic: false}
let ASSETS = []
const bandOf = c => ({...BAND_DEFAULT, ...(c.band || {}), on: !!c.band?.on})
const assetUrl = name => `${ENGINE}/api/assets/${encodeURIComponent(name)}`
function fillBand(c) {
  const b = bandOf(c)
  $('#b-on').checked = b.on
  $('#b-body').hidden = !b.on
  for (const x of document.querySelectorAll('#b-pos button')) x.classList.toggle('on', x.dataset.v === b.pos)
  for (const x of document.querySelectorAll('#b-logo-pos button')) x.classList.toggle('on', x.dataset.v === b.logo_pos)
  $('#b-size').value = b.size
  pick('b-bg', b.bg, '#111111')
  $('#b-grad').checked = !!b.bg2
  $('#b-bg2-wrap').hidden = !b.bg2
  pick('b-bg2', b.bg2 || '#3A2A6B', '#3A2A6B')
  $('#b-cutout').checked = b.cutout !== false
  $('#b-logo-size').value = b.logo_size
  if (document.activeElement !== $('#b-text')) $('#b-text').value = b.text || ''
  $('#b-font').value = b.text_font
  $('#b-style').value = b.text_style
  $('#b-anim').value = b.text_anim
  $('#b-align').value = b.text_align
  pick('b-color', b.text_color, '#FFFFFF')
  pick('b-outline', b.text_outline, '#000000')
  $('#b-tsize').value = b.text_size
  $('#b-bord').value = b.text_bord
  $('#b-bold').checked = b.text_bold !== false
  $('#b-italic').checked = !!b.text_italic
  renderAssets(c)
}
function setBand(patch, delay = 300) {
  const c = currentClip()
  const b = {...bandOf(c), ...patch}
  patchClip({band: b}, delay)
  $('#b-body').hidden = !b.on
  drawPreview()
}
$('#b-on').onchange = e => { setBand({on: e.target.checked}, 0); fillBand(currentClip()) }
for (const x of document.querySelectorAll('#b-pos button')) x.onclick = () => { setBand({pos: x.dataset.v}); fillBand(currentClip()) }
for (const x of document.querySelectorAll('#b-logo-pos button')) x.onclick = () => { setBand({logo_pos: x.dataset.v}); fillBand(currentClip()) }
$('#b-size').oninput = e => setBand({size: Number(e.target.value)})
$('#b-logo-size').oninput = e => setBand({logo_size: Number(e.target.value)})
onPick('b-bg', h => setBand({bg: h || '#111111'}))
onPick('b-bg2', h => setBand({bg2: h}))
$('#b-grad').onchange = e => { setBand({bg2: e.target.checked ? (pickers['b-bg2'].value || '#3A2A6B') : null}); fillBand(currentClip()) }
$('#b-cutout').onchange = e => {
  const c = currentClip()
  const a = ASSETS.find(x => x.name === bandOf(c).logo)
  setBand({cutout: e.target.checked, logo_aspect: a ? (e.target.checked ? a.aspect : a.full_aspect || a.aspect) : 1})
  renderAssets(c)
}
$('#b-text').oninput = e => setBand({text: e.target.value}, 500)
$('#b-font').onchange = e => setBand({text_font: e.target.value})
$('#b-style').onchange = e => { setBand({text_style: e.target.value}); fillBoxes(currentClip()) }
$('#b-anim').onchange = e => setBand({text_anim: e.target.value})
$('#b-align').onchange = e => setBand({text_align: e.target.value})
onPick('b-color', h => setBand({text_color: h || '#FFFFFF'}))
onPick('b-outline', h => setBand({text_outline: h || '#000000'}))
$('#b-tsize').oninput = e => setBand({text_size: Number(e.target.value)})
$('#b-bord').oninput = e => setBand({text_bord: Number(e.target.value)})
$('#b-bold').onchange = e => setBand({text_bold: e.target.checked})
$('#b-italic').onchange = e => setBand({text_italic: e.target.checked})
$('#b-all').onclick = async () => {
  const c = currentClip()
  if (!confirm('지금 꾸미기 공간 설정을 이 방송의 모든 클립에 적용하고, 새 클립의 기본값으로 쓸까요?')) return
  await flushSave()
  try {
    const band = c.band ? bandOf(c) : null
    const r = await api(`/api/projects/${S.project.id}/band-all`, {method: 'POST', body: {band}})
    for (const k of S.project.clips) k.band = band ? structuredClone(band) : null
    drawPreview()
    await afterApplyAll(S.project.clips, `클립 ${r.count}개에 적용했어요.`)
  } catch (e) { toast(e.message) }
}

// 로고·사진 목록
const logoImgs = {}
function logoImage(name) {
  if (!name) return null
  if (!logoImgs[name]) { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => drawPreview(); im.src = assetUrl(name); logoImgs[name] = im }
  return logoImgs[name].complete && logoImgs[name].naturalWidth ? logoImgs[name] : null
}
async function loadAssets() { ASSETS = await api('/api/assets').catch(() => []); const c = currentClip(); if (c) renderAssets(c) }
function renderAssets(c) {
  const b = bandOf(c)
  const shown = name => (b.cutout === false ? name.replace(/\.png$/, '_full.png') : name)
  $('#b-assets').innerHTML = `<div class="asset none${!b.logo ? ' on' : ''}" data-asset="">없음</div>` + ASSETS.map(a =>
    `<div class="asset${a.name === b.logo ? ' on' : ''}" data-asset="${a.name}" title="${esc(a.label || '')} (${{solid: '단색 배경 지움', person: '사람만 남김', grabcut: '배경 지움', keep: '원래 투명', none: '지울 배경 없음'}[a.method] || ''})">
      <img src="${assetUrl(shown(a.name))}" alt=""><button class="x" data-del-asset="${a.name}" title="그림 지우기">×</button></div>`).join('')
}
$('#b-assets').addEventListener('click', async e => {
  const del = e.target.dataset.delAsset
  if (del) {
    e.stopPropagation()
    if (!confirm('이 그림을 지울까요? 이 그림을 쓰는 다른 클립에서도 사라져요.')) return
    await api('/api/assets/' + del, {method: 'DELETE'}).catch(err => toast(err.message))
    const c = currentClip()
    if (bandOf(c).logo === del) setBand({logo: null})
    return loadAssets()
  }
  const el = e.target.closest('[data-asset]')
  if (!el) return
  const name = el.dataset.asset || null
  const a = ASSETS.find(x => x.name === name)
  const c = currentClip()
  setBand({logo: name, logo_aspect: a ? (bandOf(c).cutout === false ? a.full_aspect || a.aspect : a.aspect) : 1})
  renderAssets(currentClip())
})
$('#b-upload').onchange = async e => {
  const f = e.target.files[0]
  e.target.value = ''
  if (!f) return
  $('#b-up-status').textContent = '배경 지우는 중…'
  try {
    const r = await fetch(`${ENGINE}/api/assets?label=${encodeURIComponent(f.name)}`, {method: 'POST', headers: {'Content-Type': f.type || 'application/octet-stream'}, body: f})
    const data = await r.json()
    if (!r.ok) throw Error(data.error || '올리지 못했어요.')
    $('#b-up-status').textContent = {solid: '단색 배경을 지웠어요', person: '사람만 남겼어요', grabcut: '배경을 지웠어요', keep: '원래 투명한 그림이에요', none: '지울 배경이 없었어요'}[data.method] || ''
    await loadAssets()
    const c = currentClip()
    if (!bandOf(c).on) setBand({on: true}, 0)
    setBand({logo: data.name, logo_aspect: bandOf(currentClip()).cutout === false ? data.full_aspect : data.aspect})
    fillBand(currentClip())
  } catch (err) { $('#b-up-status').textContent = ''; toast(err.message, 4000) }
}

// ------------------------------------------------------------ AI가 이 위치 보고 넣기
const AI_KIND_LABEL = {cut: '컷', zoom: '줌', caption: '효과 자막', situation: '상황 자막', sfx: '효과음', effect: '화면 효과', chat: '시청자 채팅'}
for (const b of document.querySelectorAll('[data-aix]')) b.onclick = async () => {
  const c = currentClip()
  if (!S.status?.account?.loggedIn) return toast('먼저 ChatGPT 로그인을 해 주세요.', 4000)
  const t = currentTime()
  if (t < c.start - 0.5 || t > c.end + 0.5) return toast('플레이어를 이 클립 구간 안의 장면에 두고 눌러 주세요.', 3500)
  const kinds = b.dataset.aix === 'all' ? Object.keys(AI_KIND_LABEL) : [b.dataset.aix]
  await flushSave()
  c.suggestBusy = true
  aiRowBusy(true, `AI가 ${fmt(t - c.start)}초 근처를 보고 듣는 중…`)
  try {
    const r = await api(`/api/projects/${S.project.id}/clips/${c.id}/suggest`, {method: 'POST', body: {t, kinds}})
    c.edit = r.edit
    S.lastEditJson = JSON.stringify(c.edit)
    fillEdit(c)
    const a = r.added
    const parts = [['컷', a.cuts], ['줌', a.zooms], ['자막', a.captions], ['효과음', a.sfx], ['화면 효과', a.effects], ['채팅', a.chats]].filter(([, n]) => n).map(([k, n]) => `${k} ${n}개`)
    toast(parts.length ? `AI가 ${parts.join(', ')}를 넣었어요.` : 'AI가 보기엔 이 순간엔 넣을 만한 게 없대요. 다른 장면에서 해 보세요.', 4000)
  } catch (e) { toast(e.message, 5000) }
  c.suggestBusy = false
  aiRowBusy(false, '')
  refreshEditorStatus(c)
}
// 직접 넣기: 지금 위치 25초 전 ~ 5초 뒤 채팅 중에서 골라 넣는다 (채팅은 화면에 늦게 올라오니 조금 앞부터 보여 준다)
async function openChatPick() {
  const c = currentClip()
  const box = $('#x-chat-pick')
  if (!box.hidden) { box.hidden = true; return }
  const t = clamp(currentTime(), c.start, c.end - 0.3)
  box.hidden = false
  box.innerHTML = '<div class="muted small">채팅 기록을 불러오는 중…</div>'
  let chats = []
  try { chats = (await api(`/api/projects/${S.project.id}/chat?from=${(t - 25).toFixed(1)}&to=${(t + 5).toFixed(1)}`)).chats } catch (e) { box.innerHTML = `<div class="muted small">${esc(e.message)}</div>`; return }
  const head = `<div class="head"><span class="small">지금 위치(${(t - c.start).toFixed(1)}초) 근처 채팅 — 누르면 지금 위치에 3초 동안 보여요</span><button class="ghost small" data-close>닫기</button></div>`
  box.innerHTML = head + (chats.length ? chats.slice().reverse().map(x => `<div class="row" data-text="${esc(x.m)}"><span class="t">${x.t >= t ? "+" : ""}${(x.t - t).toFixed(0)}초</span><span>${esc(x.m)}</span></div>`).join('')
    : '<div class="muted small">이 근처에는 채팅 기록이 없어요. 다시보기에 채팅이 없거나 아직 분석 전일 수 있어요. 아래 목록에서 글을 직접 써도 돼요.</div><button class="ghost small" data-blank>빈 채팅 말풍선 넣기</button>')
  box.onclick = ev => {
    if (ev.target.closest('[data-close]')) { box.hidden = true; return }
    const row = ev.target.closest('.row'), blank = ev.target.closest('[data-blank]')
    if (!row && !blank) return
    const e = ensureEdit(c)
    const r2 = x => +x.toFixed(2)
    e.chats.push({start: r2(t), end: r2(Math.min(c.end, t + 3)), text: row ? row.dataset.text.slice(0, 40) : '채팅 내용'})
    box.hidden = true
    touchEdit(c)
    if (!editOn(c)) { $('#x-on').checked = true; $('#x-on').onchange({target: $('#x-on')}) }
  }
}

function aiRowBusy(on, text) {
  for (const b of document.querySelectorAll('[data-aix]')) b.disabled = on
  $('#x-ai-status').textContent = text
}

// ------------------------------------------------------------ 배경 음악
let BGMS = []
async function loadBgm() {
  const r = await api('/api/bgm').catch(() => ({files: []}))
  BGMS = r.files || []
  const c = currentClip()
  if (c) fillBgm(c)
}
function fillBgm(c) {
  const e = c.edit || {}
  $('#x-bgm').innerHTML = `<option value="">${BGMS.length ? '없음' : '없음 (bgm 폴더가 비어 있어요)'}</option>` + BGMS.map(f => `<option value="${esc(f)}">${esc(f)}</option>`).join('')
  $('#x-bgm').value = BGMS.includes(e.bgm) ? e.bgm : ''
  $('#x-bgm-db').value = e.bgm_db ?? -30
}
$('#x-bgm').onchange = e => { const c = currentClip(); ensureEdit(c).bgm = e.target.value || null; saveEditSetting(c) }
$('#x-bgm-db').oninput = e => { const c = currentClip(); ensureEdit(c).bgm_db = Number(e.target.value); saveEditSetting(c) }
$('#x-bgm-refresh').onclick = () => loadBgm().then(() => toast(BGMS.length ? `음악 ${BGMS.length}개를 찾았어요.` : 'shorts\\bgm 폴더에 mp3·wav 파일을 넣어 주세요.', 3500))
onPick('x-bar', h => { const c = currentClip(); ensureEdit(c).bar_color = h; saveEditSetting(c) })
$('#x-outro').oninput = e => { const c = currentClip(); ensureEdit(c).outro = e.target.value; touchEdit(c, false) }
// 편집 설정(음악·색)은 AI 계획을 "직접 고친 것"으로 바꾸지 않는다
function saveEditSetting(c) { S.lastEditJson = JSON.stringify(c.edit); patchClip({edit: c.edit}, 400) }

// ------------------------------------------------------------ 클립 목록: 모두 내려받기
function updateZip() {
  const p = S.project
  const n = p.clips.filter(c => c.render?.status === 'done').length + (p.combos || []).filter(k => k.render?.status === 'done').length
  const a = $('#zip-btn')
  a.hidden = !n
  a.textContent = `⬇ 완성된 쇼츠 모두 받기 (${n}개)`
  a.href = `${ENGINE}/api/projects/${p.id}/zip`
}

// ------------------------------------------------------------ 모음 쇼츠 (여러 클립 → 쇼츠 하나)
const TRANSITIONS = {flash: '번쩍 + 휙', whoosh: '휙 소리만', fade: '어둡게 넘기기', cut: '바로 붙이기'}
$('#combo-pick').onclick = () => {
  if (S.pick) return endPick()
  if ((S.project?.clips || []).length < 2) return toast('클립이 2개 이상 있어야 해요.')
  S.pick = []
  $('#combo-picking').hidden = false
  $('#clips').classList.add('picking')
  updatePick()
  renderClips()
}
$('#combo-cancel').onclick = () => endPick()
$('#combo-make').onclick = async () => {
  try {
    const k = await api(`/api/projects/${S.project.id}/combos`, {method: 'POST', body: {clips: S.pick}})
    ;(S.project.combos ||= []).unshift(k)
    endPick()
    toast('모음 쇼츠를 만들었어요. 아래에서 순서·제목·전환을 고르고 "쇼츠 만들기"를 누르세요.', 4500)
  } catch (e) { toast(e.message) }
}
function endPick() {
  S.pick = null
  $('#combo-picking').hidden = true
  $('#clips').classList.remove('picking')
  renderClips()
}
function togglePick(id) {
  const i = S.pick.indexOf(id)
  if (i >= 0) S.pick.splice(i, 1); else S.pick.push(id)
  updatePick()
  renderClips()
}
function updatePick() {
  const clips = S.pick.map(id => S.project.clips.find(c => c.id === id)).filter(Boolean)
  const sec = clips.reduce((s, c) => s + finalLength(c), 0)
  $('#combo-picked').textContent = clips.length ? `${clips.length}개 선택 · 약 ${Math.round(sec)}초${sec > 180 ? ' (3분이 넘어요)' : sec > 60 ? ' (1분이 넘어요)' : ''}` : '클립을 누르는 순서대로 들어가요'
  $('#combo-make').disabled = clips.length < 2
}

function comboStatus(k) {
  const r = k.render
  return r?.status === 'done' ? `<span class="done">✓ 완성 ${r.seconds ? Math.round(r.seconds) + '초' : ''}</span>` : r?.status === 'working' ? `${esc(r.step || '만드는 중')} ${Math.round((r.progress || 0) * 100)}%`
    : r?.status === 'queued' ? '대기 중' : r?.status === 'error' ? `<span class="error" title="${esc(r.error)}">실패: ${esc(r.error)}</span>` : ''
}

function renderCombos() {
  const p = S.project
  const box = $('#combos')
  const list = p.combos || []
  // 내용이 그대로거나 입력 중이면 상태 글자만 바꾼다 (입력·영상 재생이 끊기지 않게)
  const sig = JSON.stringify([p.id, list.map(k => [k.id, k.title, k.clips, k.transition, k.show_title, k.progress, k.render?.status, k.render?.file])])
  if (box.dataset.sig === sig || (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && box.dataset.n === String(list.length))) {
    for (const k of list) {
      const el = box.querySelector(`.combo[data-k="${k.id}"] .st`)
      if (el) el.innerHTML = comboStatus(k)
    }
    return
  }
  box.dataset.sig = sig
  box.dataset.n = list.length
  box.innerHTML = list.map(k => {
    const clips = k.clips.map(id => p.clips.find(c => c.id === id))
    const sec = clips.reduce((s, c) => s + (c ? finalLength(c) : 0), 0)
    const r = k.render
    const src = r?.status === 'done' && r.file ? `${ENGINE}/api/projects/${p.id}/file/${r.file}` : ''
    const busy = r?.status === 'working' || r?.status === 'queued'
    return `<div class="combo" data-k="${k.id}">
      <div class="head"><span class="tag">모음</span><input data-f="title" value="${esc(k.title)}" maxlength="40" placeholder="모음 쇼츠 제목"></div>
      <ol>${clips.map((c, i) => `<li><span title="${esc(c?.title || '')}">${c ? esc(c.title || '(제목 없음)') : '<i class="muted">지워진 클립</i>'}</span>
        <button class="ghost small" data-mv="${i}" data-d="-1" title="위로"${i === 0 ? ' disabled' : ''}>↑</button>
        <button class="ghost small" data-mv="${i}" data-d="1" title="아래로"${i === clips.length - 1 ? ' disabled' : ''}>↓</button>
        <button class="ghost small" data-rm="${i}" title="빼기">×</button></li>`).join('')}</ol>
      <div class="opts">
        <label>전환 <select data-f="transition">${opt(TRANSITIONS, k.transition)}</select></label>
        <label class="inline"><input type="checkbox" data-f="show_title"${k.show_title !== false ? ' checked' : ''}> 제목</label>
        <label class="inline"><input type="checkbox" data-f="progress"${k.progress !== false ? ' checked' : ''}> 진행 바</label>
        <span class="muted small">약 ${Math.round(sec)}초${sec > 180 ? ' · 3분이 넘어요' : sec > 60 ? ' · 1분이 넘어요' : ''}</span>
      </div>
      <div class="actions">
        <button class="primary small" data-render${busy ? ' disabled' : ''}>${r?.status === 'done' ? '다시 만들기' : '쇼츠 만들기'}</button>
        ${src ? `<a class="ghost-btn small" href="${src}?download=1">⬇ 받기</a>` : ''}
        <button class="ghost danger small" data-del>삭제</button>
        <span class="st muted">${comboStatus(k)}</span>
      </div>
      ${src ? `<video controls preload="metadata" src="${src}"></video>` : ''}
    </div>`
  }).join('')
}

async function patchCombo(k, body, rerender = true) {
  Object.assign(k, body)
  try { Object.assign(k, await api(`/api/projects/${S.project.id}/combos/${k.id}`, {method: 'PATCH', body})) } catch (e) { toast(e.message) }
  if (rerender) { document.activeElement?.blur?.(); renderCombos() }
}
const comboOf = el => { const card = el.closest('.combo'); return card && (S.project.combos || []).find(k => k.id === card.dataset.k) }
let comboTitleTimer
$('#combos').addEventListener('input', e => {
  const k = comboOf(e.target)
  if (!k || e.target.dataset.f !== 'title') return
  k.title = e.target.value
  clearTimeout(comboTitleTimer)
  comboTitleTimer = setTimeout(() => patchCombo(k, {title: k.title}, false), 500)
})
$('#combos').addEventListener('change', e => {
  const k = comboOf(e.target)
  const f = e.target.dataset.f
  if (!k || !f || f === 'title') return
  patchCombo(k, {[f]: e.target.type === 'checkbox' ? e.target.checked : e.target.value})
})
$('#combos').addEventListener('click', async e => {
  const k = comboOf(e.target)
  if (!k) return
  const b = e.target.closest('button')
  if (!b) return
  if (b.dataset.mv != null) {
    const i = Number(b.dataset.mv), j = i + Number(b.dataset.d)
    const clips = [...k.clips];[clips[i], clips[j]] = [clips[j], clips[i]]
    return patchCombo(k, {clips})
  }
  if (b.dataset.rm != null) {
    if (k.clips.length <= 2) return toast('모음에는 클립이 2개 이상 있어야 해요. 모음을 지우려면 "삭제"를 누르세요.', 3500)
    return patchCombo(k, {clips: k.clips.filter((_, i) => i !== Number(b.dataset.rm))})
  }
  if (b.dataset.del != null) {
    if (!confirm('이 모음 쇼츠를 지울까요? (클립은 그대로 남아요)')) return
    await api(`/api/projects/${S.project.id}/combos/${k.id}`, {method: 'DELETE'}).catch(err => toast(err.message))
    S.project.combos = S.project.combos.filter(x => x !== k)
    return renderCombos()
  }
  if (b.dataset.render != null) {
    if (!S.status?.account?.loggedIn) return toast('먼저 ChatGPT 로그인을 해 주세요.', 4000)
    await flushSave()
    try { Object.assign(k, await api(`/api/projects/${S.project.id}/combos/${k.id}/render`, {method: 'POST'})) } catch (err) { toast(err.message) }
    renderCombos()
  }
})

// ------------------------------------------------------------ 시작
route()
// 엔진이 꺼지거나 다시 켜지면 화면을 바꾼다
setInterval(async () => {
  if (S.project) return
  const ok = await checkEngine(false)
  if (ok === $('#view-noengine').hidden) return
  route()
}, 15000)
