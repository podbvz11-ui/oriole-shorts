import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseVodUrl, parseChatXml, locate} from '../engine/vod.mjs'
import {signals, pickCandidates, chatSample} from '../engine/highlights.mjs'
import {normalizeReview, normalizeSegments, normalizeBox} from '../engine/ai.mjs'
import {buildAss, wrap} from '../engine/subs.mjs'

test('다시보기 주소에서 번호를 꺼낸다', () => {
  assert.equal(parseVodUrl('https://vod.sooplive.com/player/213314385'), '213314385')
  assert.equal(parseVodUrl('https://vod.sooplive.co.kr/player/123456/catchstory'), '123456')
  assert.equal(parseVodUrl('https://vod.afreecatv.com/PLAYER/STATION/20515605'), '20515605')
  assert.equal(parseVodUrl(' 213314385 '), '213314385')
  assert.equal(parseVodUrl('https://play.sooplive.com/devil0108'), null)
  assert.equal(parseVodUrl('https://example.com/player/123456'), null)
})

test('채팅 XML: 채팅과 별풍선을 구분하고 파트 시작 시간을 더한다', () => {
  const xml = '<?xml version="1.0"?><root><version>1.1.0</version>' +
    '<chat><m><![CDATA[ㅋㅋㅋㅋ 미쳤다]]></m><u>a</u><t>12.5</t></chat>' +
    '<balloon><u>b</u><c>100</c><t>13.0</t></balloon>' +
    '<chat><m>a &amp; b</m><t>14</t></chat></root>'
  const out = parseChatXml(xml, 1000)
  assert.deepEqual(out, [
    {t: 1012.5, m: 'ㅋㅋㅋㅋ 미쳤다', kind: 'chat'},
    {t: 1013, m: '', kind: 'gift'},
    {t: 1014, m: 'a & b', kind: 'chat'},
  ])
})

test('여러 파트로 나뉜 다시보기에서 전체 시간을 파트 시간으로 바꾼다', () => {
  const vod = {files: [{offset: 0, duration: 100}, {offset: 100, duration: 50}]}
  assert.equal(locate(vod, 30).local, 30)
  assert.equal(locate(vod, 120).file, vod.files[1])
  assert.equal(locate(vod, 120).local, 20)
  assert.equal(locate(vod, 999).file, vod.files[1]) // 끝을 넘으면 마지막 파트
})

test('채팅이 몰린 순간을 후보로 고르고, 사건이 채팅보다 앞서도록 구간을 앞쪽에 잡는다', () => {
  const chat = []
  for (let t = 0; t < 1200; t += 10) chat.push({t, m: '안녕', kind: 'chat'}) // 평소
  for (let i = 0; i < 80; i++) chat.push({t: 605 + i * 0.1, m: 'ㅋㅋㅋㅋㅋ', kind: 'chat'}) // 10분쯤 폭발
  const sig = signals(1200, chat, [])
  const c = pickCandidates(sig, 1200, {count: 3})
  assert.ok(c.length >= 1)
  const top = c.find(x => x.start <= 605 && x.end >= 605)
  assert.ok(top, '채팅 폭발 구간이 후보에 있어야 함')
  assert.ok(top.peak - top.start > top.end - top.peak, '앞쪽(빌드업)을 더 길게')
  // 후보끼리는 겹치지 않을 만큼 떨어진다
  for (let i = 1; i < c.length; i++) assert.ok(c[i].peak - c[i - 1].peak >= 90)
})

test('후보 구간은 파트 경계를 넘지 않는다', () => {
  const chat = Array.from({length: 60}, (_, i) => ({t: 98 + i * 0.05, m: 'ㅋㅋㅋ', kind: 'chat'}))
  const sig = signals(200, chat, [])
  const [c] = pickCandidates(sig, 200, {count: 1, bounds: [{start: 0, end: 100}, {start: 100, end: 200}]})
  assert.ok(c.end <= 100 || c.start >= 100)
})

test('채팅 표본은 최대 개수를 지키고 고르게 뽑는다', () => {
  const chat = Array.from({length: 500}, (_, i) => ({t: i / 10, m: 'x' + i, kind: 'chat'}))
  const s = chatSample(chat, 0, 50, 40)
  assert.equal(s.length, 40)
  assert.ok(s.at(-1).t > 40)
})

test('AI 검토 결과: 구간 시간을 전체 시간으로 바꾸고 범위를 바로잡는다', () => {
  const r = normalizeReview({good: true, score: 12, start: -5, end: 200, title: '  재밌는 장면  ', description: '', hashtags: ['#롤', ' 웃김 '], reason: '',
    layout: 'split', crop_x: 2, has_cam: true, cam: {x: 0.7, y: 0.6, w: 0.5, h: 0.5}, game: {x: 0, y: 0, w: 0, h: 0}}, {start: 1000, end: 1075})
  assert.equal(r.start, 1000)
  assert.equal(r.end, 1060) // 60초 넘으면 자른다
  assert.equal(r.score, 10)
  assert.equal(r.title, '재밌는 장면')
  assert.deepEqual(r.hashtags, ['롤', '웃김'])
  assert.equal(r.crop_x, 1)
  assert.deepEqual(r.cam, {x: 0.7, y: 0.6, w: 0.3, h: 0.4}) // 화면 밖으로 나가지 않게
  assert.deepEqual(r.game, {x: 0, y: 0, w: 1, h: 1}) // 잘못된 영역은 화면 전체로
})

test('부적합 판정이면 점수는 4 이하, 캠이 없으면 split 대신 crop', () => {
  const r = normalizeReview({good: false, score: 10, start: 0, end: 30, layout: 'split', has_cam: false, cam: {x: 0, y: 0, w: 0, h: 0}, game: null}, {start: 0, end: 60})
  assert.equal(r.score, 4)
  assert.equal(r.layout, 'crop')
})

test('직접 고른 구간은 AI가 시간을 바꾸지 않는다', () => {
  const r = normalizeReview({good: true, score: 7, start: 10, end: 20, layout: 'fit', has_cam: false}, {start: 500, end: 590, fixed: true})
  assert.equal(r.start, 500)
  assert.equal(r.end, 590)
})

test('자막: 빈 줄 제거, 겹침 정리, 짧은 공백 메우기', () => {
  const s = normalizeSegments([
    {start: 2, end: 3, text: '둘'},
    {start: 0, end: 2.5, text: '하나'},
    {start: 3.3, end: 4, text: '셋'},
    {start: 6, end: 7, text: '  '},
    {start: 8, end: 20, text: '넷'},
  ], 10)
  assert.deepEqual(s.map(x => x.text), ['하나', '둘', '셋', '넷'])
  assert.equal(s[0].end, 2) // 겹침 제거
  assert.equal(s[1].end, 3.3) // 0.3초 공백은 메움
  assert.equal(s[2].end, 4) // 4초 공백은 그대로
  assert.equal(s[3].end, 10) // 오디오 길이를 넘지 않음
})

test('영역 정규화: 너무 작은 영역은 버린다', () => {
  assert.equal(normalizeBox({x: 0.5, y: 0.5, w: 0.01, h: 0.5}), null)
  assert.equal(normalizeBox(null), null)
})

test('ASS 자막: 클립 기준 시간, 줄바꿈, 특수문자 처리', () => {
  const ass = buildAss({start: 100, end: 130, title: '제목이 아주 길어서 두 줄로 나뉘는 경우', layout: 'crop',
    segments: [{start: 99, end: 101, text: '앞부분'}, {start: 105, end: 106.5, text: '{태그} 같은\\글자'}, {start: 140, end: 141, text: '범위 밖'}]})
  assert.match(ass, /PlayResX: 1080/)
  assert.match(ass, /Dialogue: 1,0:00:00\.00,0:00:30\.00,Title,,0,0,0,,제목이 아주 길어서\\N두 줄로 나뉘는 경우/)
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:01\.00,Sub,,0,0,0,,\{\\an2\\pos\(540,\d+\)\}앞부분/) // 시작 전부터 이어지는 자막은 0초부터
  assert.match(ass, /0:00:05\.00,0:00:06\.50,Sub,,0,0,0,,\{\\an2\\pos\(540,\d+\)\}｛태그｝ 같은＼글자/)
  assert.doesNotMatch(ass, /범위 밖/)
  const noSub = buildAss({start: 0, end: 10, title: '', subtitles: false, segments: [{start: 1, end: 2, text: '안 나옴'}]})
  assert.doesNotMatch(noSub, /안 나옴|Title,,/)
})

test('줄바꿈: 짧으면 그대로, 길면 가운데 띄어쓰기에서', () => {
  assert.equal(wrap('짧은 자막'), '짧은 자막')
  assert.equal(wrap('이건 한 줄에 다 들어가지 않는 긴 자막입니다'), '이건 한 줄에 다 들어가지\n않는 긴 자막입니다')
  assert.equal(wrap('띄어쓰기없는아주아주긴자막문장입니다'), '띄어쓰기없는아주아주긴자막문장입니다')
})
