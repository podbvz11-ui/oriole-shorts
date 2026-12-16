// GPT-6.3 Astra로 후보 구간을 보고 들으며 쇼츠감인지 판단하고, 자막을 받아쓴다.
// Codex 앱 서버 + 사용자 본인의 ChatGPT 구독 로그인(꾀꼬리와 같은 연결 코드)을 쓴다. API 키는 쓰지 않는다.
import {Astra, PROFILES, SLIM, objectSchema} from './astra.mjs'
import {COLORS, CAPTION_STYLES, SFX_KINDS, EFFECT_KINDS, EFFECT_TARGETS} from './edit.mjs'

const BASE = {sandbox: 'read-only', approvalPolicy: 'never', environments: [], config: SLIM, maxTurns: 1}
export const WORKERS = 3 // 동시에 검토할 후보 수
for (let i = 0; i < WORKERS; i++) PROFILES['shorts_review' + i] = {...BASE, effort: 'low', timeout: 150000}
PROFILES.shorts_sub = {...BASE, effort: 'low', timeout: 150000}
PROFILES.shorts_sub2 = {...BASE, effort: 'low', timeout: 150000}
PROFILES.shorts_plan = {...BASE, effort: 'medium', timeout: 240000}
PROFILES.shorts_plan2 = {...BASE, effort: 'medium', timeout: 240000}
PROFILES.shorts_suggest = {...BASE, effort: 'low', timeout: 150000}
PROFILES.shorts_suggest2 = {...BASE, effort: 'low', timeout: 150000}
PROFILES.shorts_dyn = {...BASE, effort: 'low', timeout: 180000}
PROFILES.shorts_topic = {...BASE, effort: 'low', timeout: 240000}
PROFILES.shorts_topic2 = {...BASE, effort: 'low', timeout: 240000}

const num = {type: 'number'}
const str = {type: 'string'}
const box = objectSchema({x: num, y: num, w: num, h: num})

export const REVIEW_SCHEMA = objectSchema({
  good: {type: 'boolean'},
  score: {type: 'integer'},
  start: num,
  end: num,
  title: str,
  description: str,
  hashtags: {type: 'array', items: str},
  reason: str,
  layout: {type: 'string', enum: ['crop', 'fit', 'split']},
  crop_x: num,
  has_cam: {type: 'boolean'},
  cam: box,
  game: box,
})

const REVIEW_INSTRUCTIONS = `너는 인터넷 방송(SOOP) 다시보기에서 유튜브 쇼츠·틱톡용 클립을 뽑는 베테랑 편집자다.
사용자가 주는 프레임(시간 표시 포함)을 보고, 오디오를 직접 들으며(말투·웃음·비명·효과음·음악), 시청자 채팅 반응도 참고해 판단한다.
- 쇼츠감: 빵 터지는 웃음, 리액션, 명장면 플레이, 반전, 명언·드립, 감동, 사고 장면처럼 앞뒤 맥락 없이도 15~60초 안에 재미가 전달되는 순간.
- 그냥 잡담, 로딩·대기 화면, 광고 읽기, 맥락 없이는 이해 안 되는 장면은 good=false.
- score는 쇼츠로 올렸을 때의 재미·화제성 점수(0~10). 10=누가 봐도 빵 터지는 명장면, 7~8=확실히 재밌음, 5~6=무난, 4 이하=쇼츠로 부족. good=false면 score는 4 이하.
- start/end는 구간 시작 기준 초. 빌드업(상황 설명)이 시작되는 지점부터 펀치라인·리액션이 끝나는 지점까지. 말이 문장 중간에서 잘리지 않게 오디오를 듣고 정한다. 길이 15~60초.
- 제목은 한국어 28자 이내, 클릭하고 싶게 하되 내용과 다른 낚시·과장 금지. 스트리머 이름은 꼭 필요할 때만.
- description은 1~2문장, hashtags는 #없이 3~6개.
- 세로(9:16) 화면 구성:
  · split: 게임·화면 공유에 스트리머 캠(얼굴)이 작게 따로 있을 때. cam=캠 영역, game=중요한 게임/화면 영역.
  · crop: 화면 전체가 스트리머 캠이거나 볼거리가 한 곳에 모여 있을 때. crop_x=세로로 자를 중심의 가로 위치.
  · fit: 화면 전체를 다 보여 줘야 할 때(글씨가 많거나 넓은 게임 화면).
  · 영역(cam, game)과 crop_x는 원본 화면 전체 대비 0~1 비율(x,y는 왼쪽 위). 캠이 없으면 has_cam=false, cam은 0으로 채운다.`

const fmt = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0') }

export function reviewPrompt({start, end, frames, chat, vod, fixed, topic}) {
  const lines = [
    `방송: ${vod.title || '(제목 없음)'} / 스트리머: ${vod.streamer || '?'}`,
    `구간: 다시보기 ${fmt(start)} ~ ${fmt(end)} (길이 ${Math.round(end - start)}초). 아래 시간은 모두 구간 시작 기준 초.`,
    '프레임: ' + frames.map((f, i) => `${i + 1}번=${(f.t - start).toFixed(1)}초`).join(', '),
    chat.length ? '시청자 채팅(구간 시작 기준 초):\n' + chat.map(c => `${(c.t - start).toFixed(0)}초 ${c.m.slice(0, 40)}`).join('\n') : '시청자 채팅: 없음',
  ]
  if (topic && !fixed) lines.push(`사용자가 원하는 주제: "${topic}"\n이 구간이 그 주제의 콘텐츠·상황(예: 특정 게임, 특정 활동)에 맞지 않으면 good=false, score 3 이하로 해. 맞으면 그 주제의 요구(예: 재밌는 부분, 무서운 부분)에 가장 잘 맞는 클립을 골라.`)
  if (fixed) lines.push(`이 구간은 사용자가 직접 고른 클립이다. good=true, start=0, end=${Math.round(end - start)}로 두고 제목·설명·해시태그·화면 구성만 정해.`)
  else lines.push('이 구간에서 가장 좋은 쇼츠 클립 하나를 골라.')
  return lines.join('\n')
}

export const SUB_SCHEMA = objectSchema({segments: {type: 'array', items: objectSchema({start: num, end: num, text: str, sound: {type: 'boolean'}})}})

const SUB_BASE = `너는 한국어 방송 쇼츠 자막 작가다. 오디오를 직접 듣고 스트리머(와 함께 있는 사람)의 말소리를 받아쓴다.
- 자막 한 개는 한 줄 16자 이내의 짧은 구절. 긴 문장은 여러 자막으로 나눈다.
- start/end는 오디오 시작 기준 초(소수점 1자리). 실제로 말하는 시점에 정확히 맞춘다.
- 들리는 그대로 쓰되 군말(음, 어)은 뺀다. 욕설은 ㅅㅂ처럼 초성으로 순화한다.
- 배경 음악 가사·게임 대사·후원 TTS는 쓰지 않는다.`

// 비명·웃음·한숨 같은 소리를 어떻게 쓸지
const SUB_SOUNDS = {
  literal: `- 비명·웃음·한숨·탄성·신음·괴성·흥얼거림처럼 말이 아닌 소리도 자막으로 넣는다. 이때 (비명) (웃음) (한숨)처럼 설명하지 말고, 실제로 들리는 소리를 한글로 그대로 옮긴다.
  예: 비명 → "으아아아악", "끄아악", "아아아아악" / 웃음 → "크하하하하", "푸핫", "끅끅끅", "히히히" / 한숨 → "하아…", "후우…" / 놀람 → "헉!", "엥?", "어어어?!" / 괴성·흥얼 → "아라라랅", "우가가가", "랄랄라~"
  · 소리 길이만큼 글자를 늘이고(짧으면 "악!", 길면 "으아아아아악"), 높낮이·떨림이 있으면 그대로 살린다("으아아↗악", "끄으으윽").
  · 이런 소리 자막은 sound=true, 말 자막은 sound=false.`,
  off: `- 비명·웃음·한숨처럼 말이 아닌 소리는 자막으로 넣지 않는다. sound는 항상 false.`,
}
export const subInstructions = (sounds = 'literal') => SUB_BASE + '\n' + (SUB_SOUNDS[sounds] || SUB_SOUNDS.literal)

const range = objectSchema({start: num, end: num})
export const PLAN_SCHEMA = objectSchema({
  hook: str,
  outro: str,
  teaser_use: {type: 'boolean'},
  teaser: range,
  cuts: {type: 'array', items: range},
  zooms: {type: 'array', items: objectSchema({start: num, end: num, scale: num, x: num, y: num})},
  emphasis: {type: 'array', items: objectSchema({index: {type: 'integer'}, word: str, color: {type: 'string', enum: COLORS}})},
  captions: {type: 'array', items: objectSchema({start: num, end: num, text: str, pos: {type: 'string', enum: ['top', 'middle', 'bottom']}, style: {type: 'string', enum: CAPTION_STYLES}, x: num, y: num})},
  sfx: {type: 'array', items: objectSchema({t: num, kind: {type: 'string', enum: SFX_KINDS}})},
  effects: {type: 'array', items: objectSchema({start: num, end: num, kind: {type: 'string', enum: EFFECT_KINDS}, target: {type: 'string', enum: EFFECT_TARGETS}})},
  chats: {type: 'array', items: objectSchema({start: num, end: num, text: str})},
})

// 스트리머가 시청자 채팅을 읽거나 대답할 때 그 채팅을 화면에 보여 준다
const CHAT_GUIDE = `- chats(시청자 채팅 보여주기): 스트리머가 채팅을 읽거나, 채팅에 대답·반응하는 순간에만 그 채팅을 화면에 말풍선으로 띄운다. 클립당 0~5개.
  · 아래 "시청자 채팅" 목록에 실제로 있는 채팅 글을 그대로 text에 쓴다(지어내지 않는다, 욕설은 초성으로 순화 가능).
  · 채팅은 화면에 늦게 올라오므로, 스트리머가 그 채팅에 반응하기 시작하는 시점 0.3~1초 전부터 2~4초 동안(start~end, 클립 기준 초).
  · 스트리머가 채팅과 상관없이 혼자 말하는 장면에는 넣지 않는다.`

// 캠 속 사람·캐릭터의 표정·자세를 보고 그 옆에 붙이는 상황 자막
const SITUATION_GUIDE = `  · 상황 자막: 캠(사람)이나 게임 캐릭터의 표정·자세·행동을 프레임에서 직접 보고, 그 대상 바로 위에 붙는 재밌는 한마디(12자 이내)를 넣는다. 클립당 1~4개.
    note=흰 상자 속 상황 설명, thought=하늘색 속마음, label=노란 이름표·지목(예: "↓ 범인", "↓ 오늘의 피해자").
    예: 눈 감음·엎드림·쓰러진 자세 → note "(죽은 거 아님)" / 멍하니 정지 → note "(로딩 중…)" / 얼굴 가림 → note "(부끄)" / 갑자기 일어섬 → note "(벌떡)"
        입 벌리고 굳음 → thought "이게 되네?" / 딴청 → thought "(모르는 척)" / 게임 캐릭터가 쓰러짐 → label "↓ 방금 죽음" / 혼자 신남 → label "↓ 텐션 담당"
    x,y는 그 대상 머리 바로 위의 원본 화면 위치(0~1, 프레임에서 정확히 보고 정한다). pos는 top으로 둔다.`

const EFFECT_GUIDE = `- effects(화면 효과): 결정적 순간을 더 살리는 화면 효과. 남발하면 촌스러우니 클립당 0~4개, 0.3~2.5초.
  shake=화면 흔들림(충격·분노·쾅·비명), flash=하얗게 번쩍(반전·깨달음·장면 전환), gray=흑백(현타·절망·회상·정적), red=빨간 화면(분노·위험·빡침),
  blur=흐릿하게(멍함·어지러움·정신 나감), lines=만화 집중선(놀람·강조·결정적 한마디), glitch=지지직 화면 깨짐(오류·멘붕·어이없음), dark=가장자리 어둡게(긴장·진지·불길).
  · target: 세로 화면 구성이 split(캠+게임 위아래)일 때만 cam(위쪽 캠)·game(아래쪽 게임 화면)·all(둘 다) 중 고른다. 스트리머 리액션이면 cam, 게임 속 사건이면 game. split이 아니면 all.`

const PLAN_INSTRUCTIONS = `너는 구독자 100만 유튜브 쇼츠 채널의 한국인 편집자다. 인터넷 방송 클립을 "그냥 자른 영상"이 아니라 템포 빠르고 재밌는 쇼츠로 편집한다.
프레임(시간 표시)을 보고, 오디오를 직접 들으며(말투·웃음·정적·리액션), 받아쓴 자막과 무음 구간 목록을 참고해 편집 계획을 세운다. 모든 시간은 클립 시작 기준 초.

- cuts(컷 편집): 말 사이 늘어지는 공백, 군말, "어… 그러니까" 같은 머뭇거림, 이야기와 상관없는 잡담을 잘라 템포를 빠르게 한다.
  · 무음 구간 목록을 우선 활용하되 앞뒤 0.1~0.15초는 남겨 말이 잘리지 않게.
  · 정적·표정·한숨·어이없는 침묵이 웃음 포인트면 절대 자르지 않는다. 펀치라인과 리액션은 온전히 남긴다.
  · 빌드업(상황 설명)이 이해될 만큼은 남긴다. 전체 길이의 10~35%를 자르는 게 보통.
- zooms(펀치인 줌): 펀치라인, 리액션, 표정, 결정적 장면에 1.25~1.6배로 확 당긴다(0.7~4초). 클립당 2~6회. 같은 배율이 계속되면 지루하니 섞는다.
  · x,y는 확대해서 보여 줄 대상의 중심(원본 화면 전체 대비 0~1). 사람이면 얼굴(눈 높이) 위치를 프레임에서 정확히 보고 정한다. 그 구간 동안 사람이 움직이면(일어서기·춤) 배율을 낮게.
- emphasis(강조 자막): 자막 중 핵심 단어 하나를 색으로 강조. index는 자막 번호, word는 그 자막에 실제로 있는 글자 그대로.
  yellow=핵심, red=충격·분노·욕, cyan=정보·숫자, green=긍정, pink=귀여움·설렘. 자막의 30~50%에만.
- captions(효과 자막): 상황을 살리는 짧은 밈 문구(9자 이내) 2~5개. 예: "(정적)", "???", "ㅋㅋㅋㅋㅋ", "팩폭", "갑분싸", "레전드", "현타", "동공지진".
  비명·웃음 같은 소리는 이미 자막에 들리는 그대로("으아아악") 들어가 있으니 같은 내용을 효과 자막으로 또 넣지 않는다.
  impact=노란 큰 글씨, shake=흔들리는 글씨, big=아주 큰 빨간 글씨(??? 같은 것), small=상자 속 작은 설명((정적) 같은 것).
  pos는 말 자막·얼굴을 가리지 않는 위치. 0.8~2.5초 동안. 이런 화면 고정 자막은 x=-1, y=-1.
${SITUATION_GUIDE}
- sfx(효과음): 줌·효과 자막·펀치라인 시점에 3~8개. pop=뿅(자막·등장), whoosh=휙(전환·줌), ding=띠링(정답·깨달음), boing=띠용(황당·어이없음),
  impact=쿵(충격·팩폭), tada=짜잔(성공·자랑), dun=둥둥둥(긴장·불길), record=끼익 멈춤(분위기 깨짐), huh=물음표(의아함). 말소리를 덮지 않게.
- hook(훅): 첫 2초 화면 가운데 큰 문구(11자 이내). 끝까지 보게 만드는 호기심 문구. 제목과 똑같이 쓰지 않는다. 필요 없으면 빈 글자.
- outro(엔딩 문구): 마지막 2초에 뜨는 짧은 문구(14자 이내). 여운·반전 한마디나 자연스러운 구독 유도("다음 편에서 계속", "이게 사랑이지…"). 억지면 빈 글자.
${CHAT_GUIDE}
- teaser(티저): 가장 웃긴 1~3초를 맨 앞에 미리 보여 주면 좋을 때만 teaser_use=true (반전·결말이 스포일러되지 않을 때). 아니면 false, teaser는 0으로.
${EFFECT_GUIDE}`

const chatList = (chat, start) => chat?.length ? '시청자 채팅(클립 시작 기준 초, 채팅이 올라온 시각):\n' + chat.map(c => `${(c.t - start).toFixed(1)} ${c.m.slice(0, 60)}`).join('\n') : '시청자 채팅: 없음'

export function planPrompt({seconds, frames, start, segments, silences, title, layout, chat}) {
  return [
    chatList(chat, start),
    `쇼츠 제목: ${title || '(없음)'} / 세로 화면 구성: ${layout} / 클립 길이: ${seconds.toFixed(1)}초`,
    '프레임: ' + frames.map((f, i) => `${i + 1}번=${(f.t - start).toFixed(1)}초`).join(', '),
    '자막(번호 시작~끝 내용):\n' + (segments.length ? segments.map((s, i) => `${i} ${(s.start - start).toFixed(1)}~${(s.end - start).toFixed(1)} ${s.text}`).join('\n') : '(없음)'),
    '무음 구간: ' + (silences.length ? silences.map(([a, b]) => `${a.toFixed(2)}~${b.toFixed(2)}`).join(', ') : '없음'),
    '이 클립의 쇼츠 편집 계획을 세워.',
  ].join('\n')
}

// AI 계획 → 다시보기 전체 시간으로 바꾸고, 범위·개수를 바로잡는다
export function normalizePlan(r, {start, seconds, segments = [], layout, chat = []}) {
  const T = x => +(start + clamp(x, 0, seconds)).toFixed(2)
  const ok = (a, b, min) => b - a >= min
  // 컷: 합쳐서 전체의 45%를 넘지 않게 (긴 것부터 버림)
  let cuts = (r.cuts || []).map(c => [clamp(c.start, 0, seconds), clamp(c.end, 0, seconds)]).filter(([a, b]) => ok(a, b, 0.2))
  cuts.sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]))
  let total = cuts.reduce((s, [a, b]) => s + b - a, 0)
  while (total > seconds * 0.45 && cuts.length) { const [a, b] = cuts.shift(); total -= b - a }
  cuts = cuts.sort((x, y) => x[0] - y[0]).map(([a, b]) => ({start: T(a), end: T(b)}))
  const zooms = (r.zooms || []).filter(z => ok(z.start, z.end, 0.3)).slice(0, 10).map(z => ({
    start: T(z.start), end: T(Math.min(z.end, z.start + 6)), scale: +clamp(z.scale, 1.1, 1.8).toFixed(2), x: +clamp(z.x, 0, 1).toFixed(3), y: +clamp(z.y, 0, 1).toFixed(3),
  }))
  const emphasis = []
  for (const em of r.emphasis || []) {
    const s = segments[em.index]
    const word = String(em.word || '').trim()
    if (s && word && s.text.includes(word)) emphasis.push({index: em.index, word, color: COLORS.includes(em.color) ? em.color : 'yellow'})
  }
  const captions = (r.captions || []).filter(c => String(c.text || '').trim() && ok(c.start, c.end, 0.3)).slice(0, 10).map(c => {
    const out = {start: T(c.start), end: T(Math.min(c.end, c.start + 4)), text: String(c.text).trim().slice(0, 16), pos: ['top', 'middle', 'bottom'].includes(c.pos) ? c.pos : 'top', style: CAPTION_STYLES.includes(c.style) ? c.style : 'impact'}
    // 대상(사람·캐릭터) 위치가 있으면 그 옆에 붙인다
    if (c.x >= 0 && c.x <= 1 && c.y >= 0 && c.y <= 1) { out.x = +(+c.x).toFixed(3); out.y = +(+c.y).toFixed(3) }
    return out
  })
  const sfx = (r.sfx || []).filter(s => SFX_KINDS.includes(s.kind)).slice(0, 14).map(s => ({t: T(s.t), kind: s.kind}))
  // 채팅: 실제 채팅 목록에 있는 글만 (지어낸 채팅은 버린다)
  const norm = t => String(t || '').replace(/\s+/g, '').toLowerCase()
  const real = chat.map(c => norm(c.m)).filter(Boolean)
  const chats = (r.chats || []).filter(x => String(x.text || '').trim() && ok(x.start, x.end, 0.5)).filter(x => {
    const n = norm(x.text)
    return !real.length ? false : real.some(m => m.includes(n) || (n.length >= 4 && n.includes(m)))
  }).slice(0, 6).map(x => ({start: T(x.start), end: T(Math.min(x.end, x.start + 5)), text: String(x.text).trim().slice(0, 40)}))
  const effects = (r.effects || []).filter(x => EFFECT_KINDS.includes(x.kind) && ok(x.start, x.end, 0.2)).slice(0, 8).map(x => ({
    start: T(x.start), end: T(Math.min(x.end, x.start + 4)), kind: x.kind, target: layout === 'split' && EFFECT_TARGETS.includes(x.target) ? x.target : 'all',
  }))
  let tz = r.teaser_use && r.teaser ? {start: T(r.teaser.start), end: T(Math.min(r.teaser.end, r.teaser.start + 4))} : null
  if (tz && !ok(tz.start, tz.end, 0.8)) tz = null
  return {hook: String(r.hook || '').trim().slice(0, 20), outro: String(r.outro || '').trim().slice(0, 20), teaser: tz, cuts, zooms, emphasis, captions, sfx, effects, chats}
}

// ---------------------------------------------------------------- 지금 위치 AI 추천
export const SUGGEST_KINDS = ['cut', 'zoom', 'caption', 'situation', 'sfx', 'effect', 'chat']
const SUGGEST_LABEL = {cut: '컷(cuts)', zoom: '줌(zooms)', caption: '밈 효과 자막(captions, impact/shake/big/small)', situation: '상황 자막(captions, note/thought/label + 대상 위치 x,y)',
  sfx: '효과음(sfx)', effect: '화면 효과(effects)', chat: '시청자 채팅 보여주기(chats)'}
const SITUATION_STYLES = ['note', 'thought', 'label']

const SUGGEST_INSTRUCTIONS = `너는 구독자 100만 유튜브 쇼츠 채널의 한국인 편집자다. 편집 중인 쇼츠의 "지금 재생 위치" 앞뒤 몇 초를 받아,
프레임(시간 표시)을 보고 오디오를 직접 들으며 이 순간을 살릴 편집 항목을 넣는다. 모든 시간은 첨부 구간 시작 기준 초.
- 요청받은 종류만 채우고 나머지 배열은 비운다. hook, outro, teaser_use=false, teaser 0, emphasis 빈 배열.
- 지금 재생 위치(focus) 근처의 실제 순간(리액션·펀치라인·비명·정적 등)에 정확히 맞춘다. 이미 있는 항목과 겹치게 또 넣지 않는다.
- 요청받은 종류마다 이 순간에 어울리는 것을 1~2개 넣는다. 정말 어울리지 않으면(예: 자를 공백이 없는데 컷 요청) 비워도 된다.
- cuts: 말 사이 공백·머뭇거림만. 말·리액션을 자르지 않는다. 앞뒤 0.1초 여유.
- zooms: 1.25~1.6배, 0.7~3초. x,y는 확대할 대상(사람이면 얼굴 눈 높이)의 원본 화면 전체 대비 0~1 위치.
- captions: 9자 이내 밈 문구, 0.8~2.5초. impact/shake/big/small, pos는 얼굴·말 자막을 가리지 않는 곳(x=-1, y=-1).
${SITUATION_GUIDE}
${CHAT_GUIDE}
- sfx: 소리가 날 정확한 시점 t. pop=뿅, whoosh=휙, ding=띠링, boing=띠용, impact=쿵, tada=짜잔, dun=둥둥둥, record=끼익, huh=물음표.
${EFFECT_GUIDE}`

// ---------------------------------------------------------------- 역동적 자막
export const DYN_ANIMS = ['pop', 'shout', 'whisper', 'shake', 'zoomin', 'bounce', 'slide', 'rise', 'typing', 'fade', 'spin', 'none']
export const DYN_SCHEMA = objectSchema({items: {type: 'array', items: objectSchema({index: {type: 'integer'}, anim: {type: 'string', enum: DYN_ANIMS}, size: num, color: str, tilt: num})}})

const DYN_INSTRUCTIONS = `너는 예능 자막을 만드는 한국인 쇼츠 편집자다. 받아쓴 말 자막을 "그냥 밑에 깔리는 자막"이 아니라 상황과 말투에 맞춰 살아 움직이는 예능 자막으로 바꾼다.
오디오를 직접 들으며 말투·크기·감정(소리침·속삭임·신남·당황·비꼼·울먹임·노래)과, 프레임에서 상황을 보고 자막마다 연출을 정한다.
- index: 자막 번호(모든 자막에 하나씩).
- anim: pop=톡 튀어나옴(기본 대사), shout=크게 흔들리며 쾅(소리침·분노·비명), whisper=작고 흐릿하게(속삭임·혼잣말·작게 중얼),
  shake=부들부들 떨림(당황·공포·억울), zoomin=확 커지며 등장(놀람·결정적 한마디), bounce=통통 튐(신남·귀여움·노래), slide=옆에서 쓱(빠른 말·덧붙임),
  rise=아래에서 스르륵(감동·잔잔), typing=한 글자씩(뜸 들이기·진지·반전 직전), fade=천천히 나타남(정적 뒤·현타), spin=빙글 돌며(어이없음·황당), none=효과 없음.
- size: 글자 크기 배율 0.7~1.6 (소리칠수록 크게, 속삭일수록 작게. 보통 1).
- color: 감정에 맞는 글자색 #RRGGBB, 기본색이면 빈 글자. (분노·비명=#FF4D4D, 신남=#FFE100, 당황=#4DD9FF, 설렘=#FF6BD5, 긍정=#7CFF6B 등)
- tilt: 기울기 -8~8도 (흥분·드립에 살짝, 평범하면 0).
- 전부 똑같이 하지 말고 리듬을 준다. 평범한 대사는 pop·size 1로 두고, 터지는 순간만 확 키운다. 읽기 어렵게 과하게 하지 않는다.`

export function dynPrompt({start, seconds, frames, segments}) {
  return [
    `클립 길이: ${seconds.toFixed(1)}초. 모든 시간은 클립 시작 기준 초.`,
    '프레임: ' + frames.map((f, i) => `${i + 1}번=${(f.t - start).toFixed(1)}초`).join(', '),
    '자막(번호 시작~끝 내용):\n' + segments.map((x, i) => `${i} ${(x.start - start).toFixed(1)}~${(x.end - start).toFixed(1)} ${x.text}${x.sound ? ' [소리]' : ''}`).join('\n'),
    '자막마다 역동적인 연출을 정해.',
  ].join('\n')
}

export function normalizeDyn(r, count) {
  const out = new Map()
  for (const it of r.items || []) {
    const i = Number(it.index)
    if (!(i >= 0 && i < count) || out.has(i)) continue
    const color = /^#?[0-9a-f]{6}$/i.test(String(it.color || '').trim()) ? '#' + String(it.color).trim().replace('#', '').toUpperCase() : null
    out.set(i, {anim: DYN_ANIMS.includes(it.anim) ? it.anim : 'pop', size: +clamp(it.size || 1, 0.7, 1.6).toFixed(2), color, tilt: +clamp(it.tilt || 0, -8, 8).toFixed(1)})
  }
  return out
}

export function suggestPrompt({start, seconds, focus, frames, segments, existing, layout, kinds, chat}) {
  return [
    `세로 화면 구성: ${layout} / 첨부 구간 길이: ${seconds.toFixed(1)}초 / 지금 재생 위치(focus): ${focus.toFixed(1)}초`,
    '넣을 종류: ' + kinds.map(k => SUGGEST_LABEL[k]).join(', '),
    '프레임: ' + frames.map((f, i) => `${i + 1}번=${(f.t - start).toFixed(1)}초`).join(', '),
    '자막: ' + (segments.length ? segments.map(s => `${(s.start - start).toFixed(1)}~${(s.end - start).toFixed(1)} ${s.text}`).join(' / ') : '(없음)'),
    '이미 있는 편집 항목: ' + (existing.length ? existing.join(' / ') : '(없음)'),
    chatList(chat, start),
  ].join('\n')
}

// ---------------------------------------------------------------- 주제로 찾기: 긴 영상을 듬성듬성 본 장면 중 주제에 맞는 번호 고르기
export const TOPIC_SCHEMA = objectSchema({matches: {type: 'array', items: {type: 'integer'}}, note: str})
const TOPIC_INSTRUCTIONS = `너는 긴 인터넷 방송 다시보기에서 사용자가 원하는 주제에 맞는 구간을 찾는 편집자다.
- 첨부 이미지는 방송을 일정한 간격으로 찍은 장면들을 노란 번호와 함께 격자로 모은 것이다. 각 번호의 다시보기 시각과 그 무렵 시청자 채팅이 글로 주어진다.
- 사용자 요청에서 "어떤 콘텐츠·게임·장소·활동·상황에서" 찾으라는 조건만 뽑아, 그 조건에 해당하는 장면 번호를 모두 matches에 넣는다.
- "재밌는", "웃긴" 같은 재미 조건은 여기서 따지지 않는다(나중에 따로 본다). 장면이 그 콘텐츠에 해당하는지만 본다.
- 게임 이름·장르는 화면(UI, 그래픽, 분위기, 글자)과 채팅을 함께 보고 판단한다. 예: 공포게임 = 어둡고 무서운 분위기의 공포 장르 게임.
- 요청이 장면을 제한하지 않으면(예: "웃긴 장면 위주로") 모든 번호를 넣는다.
- 그 콘텐츠의 로딩·메뉴·대기 화면으로 보이면 넣는다. 확실히 다른 콘텐츠(다른 게임, 잡담만, 광고)면 뺀다.
- note: 이 장면들에서 본 콘텐츠를 한 줄로 요약(예: "1~20 마인크래프트, 21~40 공포게임 프레디").`

export function topicPrompt({topic, items}) {
  return [
    `사용자 요청: "${topic}"`,
    '장면 번호 / 다시보기 시각 / 그 무렵 채팅:',
    ...items.map(x => `${x.id} / ${fmt(x.t)} / ${x.chat.length ? x.chat.join(' | ') : '-'}`),
    '요청한 콘텐츠에 해당하는 장면 번호를 모두 골라.',
  ].join('\n')
}

export class AI {
  constructor({onUsage} = {}) {
    this.onUsage = onUsage
    this.free = Array.from({length: WORKERS}, (_, i) => 'shorts_review' + i)
    this.waiters = []
  }

  async ensure() {
    if (this.astra && !this.astra.closed && this.astra.account) return this.astra
    if (this.connecting) return this.connecting
    this.connecting = (async () => {
      this.astra?.close()
      this.astra = new Astra({onUsage: u => this.onUsage?.(u)})
      try { await this.astra.connect(); return this.astra } catch (e) { this.astra.close(); this.astra = null; throw e }
    })().finally(() => { this.connecting = null })
    return this.connecting
  }

  // 로그인 관리용 (연결만, 로그인 없어도 됨)
  async raw() {
    if (this.astra && !this.astra.closed) return this.astra
    this.astra = new Astra({onUsage: u => this.onUsage?.(u)})
    await this.astra.open()
    return this.astra
  }

  async status() {
    try {
      const a = await this.raw()
      const who = await a.whoami()
      let usage = null
      if (who) try { usage = await a.readUsage() } catch {}
      return {loggedIn: !!who, email: who?.email || '', plan: who?.plan || '', usage}
    } catch (e) { return {loggedIn: false, error: e.message} }
  }

  async login(openUrl) {
    const a = await this.raw()
    const who = await a.login(openUrl)
    a.account = null // 다음 요청 때 connect()로 사용 가능 여부를 다시 확인
    this.reset()
    return who
  }

  async logout() { const a = await this.raw(); await a.logout(); this.reset() }

  reset() { this.astra?.close(); this.astra = null }

  async slot() {
    if (this.free.length) return this.free.pop()
    return new Promise(res => this.waiters.push(res))
  }

  release(kind) { const w = this.waiters.shift(); if (w) w(kind); else this.free.push(kind) }

  async review(ctx) {
    const a = await this.ensure()
    const kind = await this.slot()
    try {
      const r = await a.ask(kind, {instructions: REVIEW_INSTRUCTIONS, text: reviewPrompt(ctx), images: ctx.frames.map(f => f.path), audio: ctx.audio, schema: REVIEW_SCHEMA})
      return normalizeReview(r, ctx)
    } finally { this.release(kind) }
  }

  async subtitles({audio, seconds, title, sounds = 'literal'}) {
    const a = await this.ensure()
    const kind = a.busy('shorts_sub') ? 'shorts_sub2' : 'shorts_sub'
    const what = sounds === 'off' ? '말소리를' : '말소리와 비명·웃음 같은 소리를 들리는 그대로'
    const r = await a.ask(kind, {instructions: subInstructions(sounds), text: `쇼츠 제목: ${title || '(없음)'}\n첨부 오디오(길이 ${seconds}초)의 ${what} 자막으로 받아써.`, audio, schema: SUB_SCHEMA})
    return normalizeSegments(r.segments, seconds, {sounds})
  }

  // 역동적 자막: 자막마다 움직임·크기·색·기울기
  async topicScan(ctx) {
    const a = await this.ensure()
    const kind = ctx.lane ? 'shorts_topic2' : 'shorts_topic'
    const r = await a.ask(kind, {instructions: TOPIC_INSTRUCTIONS, text: topicPrompt(ctx), images: ctx.sheets, schema: TOPIC_SCHEMA})
    const ok = new Set(ctx.items.map(x => x.id))
    return {matches: [...new Set((r.matches || []).map(Number).filter(i => ok.has(i)))], note: String(r.note || '').slice(0, 200)}
  }

  async dynamic(ctx) {
    const a = await this.ensure()
    const r = await a.ask('shorts_dyn', {instructions: DYN_INSTRUCTIONS, text: dynPrompt(ctx), images: ctx.frames.map(f => f.path), audio: ctx.audio, schema: DYN_SCHEMA})
    return normalizeDyn(r, ctx.segments.length)
  }

  // 지금 재생 위치 근처에 넣을 편집 항목 (요청한 종류만)
  async suggest(ctx) {
    const a = await this.ensure()
    const kind = a.busy('shorts_suggest') ? 'shorts_suggest2' : 'shorts_suggest'
    const r = await a.ask(kind, {instructions: SUGGEST_INSTRUCTIONS, text: suggestPrompt(ctx), images: ctx.frames.map(f => f.path), audio: ctx.audio, schema: PLAN_SCHEMA})
    const p = normalizePlan(r, ctx)
    const want = new Set(ctx.kinds)
    const caps = p.captions.filter(c => SITUATION_STYLES.includes(c.style) ? want.has('situation') : want.has('caption'))
    return {cuts: want.has('cut') ? p.cuts : [], zooms: want.has('zoom') ? p.zooms : [], captions: caps,
      sfx: want.has('sfx') ? p.sfx : [], effects: want.has('effect') ? p.effects : [], chats: want.has('chat') ? p.chats : []}
  }

  // 쇼츠 편집 계획 (컷·줌·강조·효과 자막·효과음·훅·티저)
  async plan(ctx) {
    const a = await this.ensure()
    const kind = a.busy('shorts_plan') ? 'shorts_plan2' : 'shorts_plan'
    const r = await a.ask(kind, {instructions: PLAN_INSTRUCTIONS, text: planPrompt(ctx), images: ctx.frames.map(f => f.path), audio: ctx.audio, schema: PLAN_SCHEMA})
    return normalizePlan(r, ctx)
  }

  close() { this.reset() }
}

const clamp = (x, a, b) => Math.min(b, Math.max(a, Number(x) || 0))

export function normalizeBox(b) {
  if (!b) return null
  const x = clamp(b.x, 0, 1), y = clamp(b.y, 0, 1)
  const w = clamp(b.w, 0, 1 - x), h = clamp(b.h, 0, 1 - y)
  return w > 0.03 && h > 0.03 ? {x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4), h: +h.toFixed(4)} : null
}

// AI 결과를 다시보기 전체 시간으로 바꾸고 범위를 바로잡는다
export function normalizeReview(r, {start, end, fixed}) {
  const len = end - start
  let s = clamp(r.start, 0, len), e = clamp(r.end, 0, len)
  if (fixed) { s = 0; e = len }
  if (e - s < 10) { const mid = (s + e) / 2; s = clamp(mid - 15, 0, len); e = clamp(s + 30, 0, len) }
  if (e - s > 60 && !fixed) e = s + 60
  const cam = r.has_cam ? normalizeBox(r.cam) : null
  let layout = r.layout
  if (layout === 'split' && !cam) layout = 'crop'
  return {
    good: !!r.good, score: r.good ? clamp(Math.round(r.score), 0, 10) : Math.min(4, clamp(Math.round(r.score), 0, 10)),
    start: +(start + s).toFixed(1), end: +(start + e).toFixed(1),
    title: String(r.title || '').trim().slice(0, 40), description: String(r.description || '').trim(),
    hashtags: (r.hashtags || []).map(h => String(h).replace(/^#/, '').trim()).filter(Boolean).slice(0, 8),
    reason: String(r.reason || '').trim(),
    layout, crop_x: +clamp(r.crop_x || 0.5, 0, 1).toFixed(3), cam, game: normalizeBox(r.game) || {x: 0, y: 0, w: 1, h: 1},
  }
}

// (웃음) (비명)처럼 괄호로만 된 설명 자막
const DESCRIBED = /^[(（][^)）]{1,8}[)）]$/

export function normalizeSegments(segs, seconds, {sounds = 'literal'} = {}) {
  const out = []
  for (const s of segs || []) {
    const text = String(s.text || '').trim()
    let a = clamp(s.start, 0, seconds), b = clamp(s.end, 0, seconds)
    if (!text || b <= a) continue
    // 소리를 들리는 대로 쓰라고 했는데 (비명)처럼 설명만 했거나, 소리를 빼라고 했는데 넣었으면 버린다
    if (DESCRIBED.test(text) || (sounds === 'off' && s.sound)) continue
    if (b - a < 0.4) b = Math.min(seconds, a + 0.4)
    const seg = {start: +a.toFixed(2), end: +b.toFixed(2), text}
    if (s.sound) seg.sound = true
    out.push(seg)
  }
  out.sort((x, y) => x.start - y.start)
  // 겹치면 자르고, 0.6초 미만의 짧은 공백은 앞 자막을 늘려 메운다(깜빡임 방지)
  for (let i = 0; i + 1 < out.length; i++) {
    const gap = out[i + 1].start - out[i].end
    if (gap < 0 || gap < 0.6) out[i].end = out[i + 1].start
  }
  return out.filter(s => s.end - s.start >= 0.2)
}
