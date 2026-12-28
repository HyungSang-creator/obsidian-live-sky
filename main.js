'use strict'
const { Plugin, PluginSettingTab, Setting, Notice, Platform, getLanguage, requestUrl } = require('obsidian')

const CHECK_EVERY = 10 * 60 * 1000
const FRAME = 1000 / 30
const isKorean = getLanguage() === 'ko'
const say = (english, korean) => (isKorean ? korean : english)
const NAMES = { snow: say('Snow', '눈'), rain: say('Rain', '비'), weather: say('Weather', '날씨') }
const DEFAULTS = { mode: 'weather', strength: 100, isBlack: true, isPlayful: false, place: { name: say('Seoul', '서울'), lat: 37.57, lon: 126.98 } }

// Korean cities by name: the search takes some of them for other places.
const PLACES = {
  서울: [37.57, 126.98], 부산: [35.18, 129.08], 인천: [37.46, 126.71], 대구: [35.87, 128.6],
  대전: [36.35, 127.38], 광주: [35.16, 126.85], 울산: [35.54, 129.31], 세종: [36.48, 127.29],
  수원: [37.26, 127.03], 춘천: [37.88, 127.73], 강릉: [37.75, 128.88], 청주: [36.64, 127.49],
  전주: [35.82, 127.15], 제주: [33.5, 126.53],
}

/** What a WMO weather code has falling from the sky, if anything. */
function falling(code) {
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow'
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return 'rain'
  return null
}

async function getJson(url) {
  const answer = await requestUrl({ url, throw: false })
  if (answer.status !== 200) throw new Error(`HTTP ${answer.status}`)
  return answer.json
}

async function findPlace(name) {
  if (PLACES[name]) return { name, lat: PLACES[name][0], lon: PLACES[name][1] }
  const found = await getJson(
    `https://geocoding-api.open-meteo.com/v1/search?count=10&language=${isKorean ? 'ko' : 'en'}&name=${encodeURIComponent(name)}`
  )
  const best = (found.results || []).sort((a, b) => (b.population || 0) - (a.population || 0))[0]
  if (!best) return null
  // Two decimals is about a kilometer, all the weather needs.
  return {
    name: best.country ? `${best.name}, ${best.country}` : best.name,
    lat: Number(best.latitude.toFixed(2)),
    lon: Number(best.longitude.toFixed(2)),
  }
}

const COUNT = 150
const hash = (n) => { const v = Math.sin(n * 12.9898 + 4.1414) * 43758.5453; return v - Math.floor(v) }
const ease = (from, to, v) => { const t = Math.min(1, Math.max(0, (v - from) / (to - from))); return t * t * (3 - 2 * t) }

/** A small picture to stamp, `alphaAt(x, y)` giving how solid it is over 0..1 each way. */
function stamp(width, height, color, alphaAt) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const pen = canvas.getContext('2d')
  const image = pen.createImageData(width, height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    image.data.set([...color, 255 * alphaAt((x + 0.5) / width, (y + 0.5) / height)], (y * width + x) * 4)
  }
  pen.putImageData(image, 0, 0)
  return canvas
}
// A soft uneven slip of snow, and a drop bright at its foot and gone at its top: as in live-sky's simple scenes.
const flake = (color) => stamp(16, 16, color, (x, y) => 1 - ease(0.32, 0.5, Math.hypot(x - 0.5, (y - 0.5) * 1.6)))
const drop = (color) => stamp(6, 32, color, (x, y) => (0.15 + 0.85 * y) * (1 - ease(0.4, 1, Math.abs(x * 2 - 1))))

const clamp = (v, low, high) => Math.min(Math.max(v, low), high)
const mix = (a, b, t) => a + (b - a) * t
const shade = (r, g, b, a = 1) => `rgba(${r}, ${g}, ${b}, ${a})`

/** Snow's two whites in coarse specks, as a tile that repeats. */
function speckle(tone) {
  const [low, high] = tone === 'dark' ? [[222, 222, 220], [232, 232, 230]] : [[208, 219, 234], [222, 231, 243]]
  const size = 256
  const spot = (x, y, cells) => {
    const at = (cx, cy) => hash((cx % cells) * 7.13 + (cy % cells) * 31.7 + cells)
    const cx = Math.floor(x * cells), cy = Math.floor(y * cells)
    const tx = ease(0, 1, x * cells - cx), ty = ease(0, 1, y * cells - cy)
    return mix(mix(at(cx, cy), at(cx + 1, cy), tx), mix(at(cx, cy + 1), at(cx + 1, cy + 1), tx), ty)
  }
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const pen = canvas.getContext('2d')
  const image = pen.createImageData(size, size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const n = 0.7 * spot(x / size, y / size, 3) + 0.3 * spot(x / size, y / size, 11)
    const isHigh = ease(0.16, 0.8, n) - 0.16 > 0.68 * hash(x * 1.7 + y * 91.3)
    image.data.set([...(isHigh ? high : low), 255], (y * size + x) * 4)
  }
  pen.putImageData(image, 0, 0)
  return canvas
}

const BALLS = 6
const COLUMNS = 512
const SMALLEST = 5.5
const BIGGEST = 29
/** Snow a sweep leaves behind. */
const DUST = 1.2
/** A landing faster than this breaks a ball. */
const BREAKS = 480
/** About as high as a mound gets: the higher, the flatter it lies and the faster it packs down. */
const HIGHEST = 72
const GRAVITY = 1300

/**
 * Snow along the bottom of the notes, to be rolled into balls and stacked: live-sky's snow, worked
 * out here rather than on the GPU. Lengths are in points, x from its left end, y up from its floor.
 */
class Drift {
  constructor(width) {
    this.shape(width)
    this.pile = this.full.map((full) => full * 0.45)
    this.balls = []
    this.held = null
    this.bits = []
    this.slides = []
  }

  resize(width) {
    for (const ball of this.balls) ball.x *= width / this.width
    this.shape(width)
  }

  /** Works out, column by column, how deep falling snow gets and how steeply a mound can lie. */
  shape(width) {
    this.width = width
    const wide = width / COLUMNS
    this.full = Float32Array.from({ length: COLUMNS }, (_, c) => this.roof((c + 0.5) * wide))
    // What a mound's top would be if it lay level: rolling, never a straight line.
    this.lay = this.full.map((full, c) => 1.3 * (full - 25) + 4 * Math.sin(c * wide * 0.027 + 0.5) + 1.5 * Math.sin(c * wide * 0.063))
    this.steep = this.full.map((_, c) => 0.5 * wide * (1 + 0.3 * Math.sin(c * wide * 0.09) * Math.sin(c * wide * 0.031 + 1)))
  }

  /** The deepest snow falling alone gets, here and there. */
  roof(x) {
    return 25 + 3.4 * Math.sin(x * 0.0173 + 0.6) + 2 * Math.sin(x * 0.041 + 2) + 4.4 * Math.sin(x * 0.0071 + 4)
  }

  /** How deep the snow lies at `x`. */
  depth(x) {
    const u = clamp((x / this.width) * COLUMNS - 0.5, 0, COLUMNS - 1)
    const c = Math.floor(u)
    return mix(this.pile[c], this.pile[Math.min(COLUMNS - 1, c + 1)], u - c)
  }

  isOn(x) {
    return x > -3 && x < this.width + 3
  }

  ballAt(x, y) {
    let near = 5
    let found = null
    for (const ball of this.balls) {
      const d = Math.hypot(x - ball.x, y - ball.y) - ball.r
      if (d < near) [near, found] = [d, ball]
    }
    return found
  }

  /** Whether a press here is for the snow, and not for the note under it. */
  takes(x, y) {
    if (this.ballAt(x, y)) return true
    const deep = this.depth(x)
    return this.balls.length < BALLS && x > 4 && x < this.width - 4 && deep > 1.6 && y > 0 && y < deep + 4
  }

  covers(x, y) {
    return x > 0 && x < this.width && y < this.depth(x)
  }

  press(x, y) {
    let ball = this.ballAt(x, y)
    if (!ball) {
      ball = { x, y: 0, r: SMALLEST, vx: 0, vy: 0, turn: 0, on: null, lookX: 0, lookY: 0, isHead: false }
      this.balls.push(ball)
    }
    Object.assign(ball, { on: null, vx: 0, vy: 0, lookX: 0, lookY: 0, isHead: false })
    this.held = ball
  }

  over(ball) {
    return this.balls.find((other) => other.on === ball) || null
  }

  root(ball) {
    while (ball.on) ball = ball.on
    return ball
  }

  level(ball) {
    let high = 0
    for (; ball.on; ball = ball.on) high++
    return high
  }

  tower(root) {
    return this.balls.filter((ball) => this.root(ball) === root)
  }

  release() {
    const ball = this.held
    this.held = null
    if (!ball) return
    // Above another ball it falls onto that, else down.
    let near = Infinity
    for (const other of this.balls) {
      const off = Math.abs(other.x - ball.x)
      const isOver = ball.y > other.y + other.r * 0.2 && off < (other.r + ball.r) * 0.75
      if (other === ball || !isOver || off >= near || Math.abs(ball.vx) >= 260) continue
      if (this.over(other) || this.level(other) > 2 || this.root(other) === ball) continue
      near = off
      ball.on = other
    }
    ball.vx = ball.on ? 0 : clamp(ball.vx, -900, 900)
    ball.vy = ball.on ? 0 : clamp(ball.vy, -900, 700)
  }

  step(h, hand) {
    if (this.held) this.drag(h, hand)
    const broken = new Set()
    const comeDown = (ball) => this.tower(this.root(ball)).forEach((one) => broken.add(one))
    for (const ball of this.balls) if (!ball.on && ball !== this.held) this.fall(ball, h, broken, comeDown)
    const stacked = this.balls.filter((ball) => ball.on).sort((a, b) => this.level(a) - this.level(b))
    for (const ball of stacked) this.sit(ball, h, hand, broken, comeDown)
    if (broken.size) this.crumble(broken)
    for (const ball of this.balls) {
      const isTop = ball.on && !this.over(ball)
      ball.isHead = Boolean(isTop && (ball.isHead || Math.abs(ball.vy) < 1))
    }
    this.settle(h)
    for (const bit of this.bits) {
      bit.age += h
      bit.x += bit.vx * h
      bit.y += bit.vy * h
      bit.vy -= 700 * h
    }
    this.bits = this.bits.filter((bit) => bit.age < bit.life && bit.y > (this.isOn(bit.x) ? this.depth(bit.x) : -40))
  }

  /** The held ball trails the pointer on a spring; low down it rolls and takes up snow. */
  drag(h, hand) {
    const ball = this.held
    const was = ball.x
    const size = ball.r
    const floor = this.depth(ball.x) * 0.15 + size * 0.96
    const side = size * 0.6 + 10
    const around = Math.max(this.depth(ball.x - side), this.depth(ball.x + side))
    const isLow = this.isOn(ball.x) && ball.y > -size && hand.y < Math.max(floor + size * 0.8, around + 3)
    ball.vx = clamp(ball.vx + ((hand.x - ball.x) * 170 - ball.vx * 20) * h, -1500, 1500)
    ball.vy = clamp(ball.vy + (((isLow ? floor : hand.y) - ball.y) * 170 - ball.vy * 20) * h, -1500, 1500)
    ball.x += ball.vx * h
    ball.y += ball.vy * h
    if (!this.isOn(ball.x) && ball.y < size) {
      ball.y = size
      ball.vy = Math.max(0, ball.vy)
    }
    if (this.isOn(ball.x) && ball.y < floor) {
      ball.y = isLow ? floor : mix(ball.y, floor, 0.6)
      ball.vy = Math.max(0, ball.vy)
    }
    if (!isLow || ball.y >= floor + size * 0.6) return
    ball.turn -= (ball.x - was) / Math.max(4, size)
    const from = Math.min(was, ball.x) - size * 0.6
    const to = Math.max(was, ball.x) + size * 0.6
    let snow = 0
    for (let k = 0; k < 14; k++) snow += Math.max(0, this.depth(mix(from, to, (k + 0.5) / 14)) - DUST)
    ball.r = Math.min(BIGGEST, Math.sqrt(size * size + ((snow / 14) * (to - from) * 0.4) / Math.PI))
    for (let c = 0; c < COLUMNS; c++) {
      const x = ((c + 0.5) / COLUMNS) * this.width
      const out = Math.max(from - x, x - to)
      if (out < 9) this.pile[c] = Math.min(this.pile[c], mix(DUST, Math.max(DUST, this.pile[c]), ease(0, 9, out)))
    }
    if (Math.abs(ball.vx) > 80) {
      const way = -Math.sign(ball.vx)
      this.bits.push({
        x: ball.x + way * ball.r * 0.7, y: ball.y - ball.r * 0.6, size: 1.4 + 2 * Math.random(), age: 0, life: 0.38,
        vx: way * (50 + 90 * Math.random()), vy: 60 + 90 * Math.random(),
      })
    }
  }

  /** What stands free falls, hops a little and comes to rest; two never share a place. */
  fall(ball, h, broken, comeDown) {
    const was = ball.y
    const isTower = Boolean(this.over(ball))
    ball.vy -= GRAVITY * h
    ball.y += ball.vy * h
    if (this.isOn(ball.x)) {
      const deep = this.depth(ball.x)
      const rest = Math.max(Math.min(was, deep * 0.35 + ball.r * 0.96), ball.r * 0.96)
      const base = Math.max(rest, deep - ball.r * (isTower ? 0.85 : 0.6))
      if (ball.y <= base) {
        const hit = ball.vy
        if (hit < -BREAKS) isTower ? comeDown(ball) : broken.add(ball)
        ball.y = hit < -120 ? base : Math.min(base, Math.max(rest, was + 40 * h))
        ball.vy = hit < -120 ? hit * -0.34 : 0
        ball.vx *= Math.exp(-(1.6 + 0.12 * deep) * h)
      }
    } else if (ball.y <= ball.r) {
      ball.y = ball.r
      comeDown(ball)
    }
    if (Math.abs(ball.vx) < 3) ball.vx = 0
    let push = 0
    for (const other of this.balls) {
      if (other === ball || other.on || other === this.held) continue
      const gap = ball.r + other.r - Math.abs(ball.x - other.x)
      if (gap > 0 && Math.abs(ball.y - other.y) < ball.r + other.r) push += (ball.x >= other.x ? 1 : -1) * gap
    }
    const move = ball.vx * h + push * Math.min(0.3, h * 8)
    ball.x += move
    if (!isTower) ball.turn -= move / Math.max(4, ball.r)
  }

  /** What rests on another ball rides along with it, and the head watches the pointer. */
  sit(ball, h, hand, broken, comeDown) {
    const under = ball.on
    const seat = under.y + (under.r + ball.r) * 0.84
    const isFalling = ball.y > seat + 0.5 && this.root(ball) !== this.held && under.vy === 0
    ball.x = mix(ball.x, under.x, 1 - Math.exp(-22 * h))
    ball.vy -= GRAVITY * h
    ball.y += ball.vy * h
    if (ball.y <= seat) {
      const level = this.level(ball)
      if (isFalling && ball.vy < -BREAKS) {
        broken.add(ball)
        if (level > 1) broken.add(under)
      } else if (level > 2 || ball.r > under.r * 1.35) comeDown(ball)
      ball.y = seat
      ball.vy = isFalling && ball.vy < -120 ? ball.vy * -0.34 : 0
    }
    ball.turn *= Math.exp(-10 * h)
    const ex = hand.x - ball.x
    const ey = hand.y - ball.y
    const far = Math.max(Math.hypot(ex, ey), ball.r * 2)
    const quick = 1 - Math.exp(-9 * h)
    ball.lookX = mix(ball.lookX, hand.isSeen ? ex / far : 0, quick)
    ball.lookY = mix(ball.lookY, hand.isSeen ? ey / far : 0, quick)
  }

  /** What broke turns to loose snow, and slides down into a mound. */
  crumble(broken) {
    const isTower = broken.size > 1
    let snow = 0
    let at = 0
    for (const ball of broken) {
      at = ball.x
      if (this.isOn(ball.x)) snow += Math.PI * ball.r * ball.r * (isTower ? 1 : 0.6)
      for (let k = 0; k < 14; k++) {
        const way = Math.random() * 2 - 1
        this.bits.push({
          x: ball.x + way * ball.r * 0.8, y: ball.y + (Math.random() * 2 - 1) * ball.r * 0.8, size: 1.6 + 3 * Math.random(),
          vx: way * 70 + (Math.random() - 0.5) * 90, vy: 30 + 150 * Math.random(), age: 0, life: 1.4,
        })
      }
    }
    this.balls = this.balls.filter((ball) => !broken.has(ball))
    for (const ball of this.balls) if (broken.has(ball.on)) ball.on = null
    if (broken.has(this.held)) this.held = null
    if (snow) this.slides.push({ snow, at: clamp(at, 70, Math.max(70, this.width - 70)), left: 0.4, by: Math.random() })
  }

  settle(h) {
    const { pile } = this
    const old = Float32Array.from(pile)
    for (let c = 0; c < COLUMNS; c++) {
      const x = ((c + 0.5) / COLUMNS) * this.width
      const level = (old[Math.max(0, c - 1)] + old[Math.min(COLUMNS - 1, c + 1)]) / 2
      let deep = old[c] + (level - old[c]) * clamp((Math.abs(level - old[c]) - 0.12) * 1.5, 0, 0.45)
      const full = this.full[c]
      if (deep < full) deep = Math.min(full, deep + 0.34 * h * Math.min(1, 0.15 + (1.4 * (full - deep)) / full))
      for (const { snow, at, by } of this.slides) {
        const heap = (share, off, wide) => (share * Math.exp(-0.5 * ((x - at - off) / wide) ** 2)) / (wide * 2.507)
        deep += snow * 0.85 * (heap(0.5, 0, 52) + heap(0.26, -50 - 40 * by, 38) + heap(0.24, 92 - 44 * by, 44)) * (h / 0.4)
      }
      // More than falls by itself packs down in time.
      if (deep > full) deep -= (deep - full) * 0.03 * h
      const high = HIGHEST + this.lay[c]
      if (deep > high) deep -= (deep - high) * Math.min(1, 3 * h)
      pile[c] = Math.max(0, deep)
    }
    this.slump()
    for (const slide of this.slides) slide.left -= h
    this.slides = this.slides.filter((slide) => slide.left > 0)
  }

  /** Snow heaped up too steeply slides down to its sides, and none of it is lost. */
  slump() {
    const { pile, full, steep, lay } = this
    for (let turn = 0; turn < 90; turn++) {
      let isStill = true
      // Every other pair at a time, so that neither side goes first.
      for (let c = turn % 2; c < COLUMNS - 1; c += 2) {
        const [from, to] = pile[c] - lay[c] > pile[c + 1] - lay[c + 1] ? [c, c + 1] : [c + 1, c]
        const spare = pile[from] - full[from]
        if (spare <= 0) continue
        const high = pile[from] - lay[from]
        const over = high - (pile[to] - lay[to]) - steep[from] * Math.sqrt(clamp(1 - high / HIGHEST, 0, 1))
        if (over <= 0.01) continue
        const move = Math.min(spare, over / 2)
        pile[from] -= move
        pile[to] += move
        isStill = false
      }
      if (isStill && turn) return
    }
  }

  draw(pen, tone) {
    if (this.tone !== tone) {
      this.tone = tone
      this.white = pen.createPattern(speckle(tone), 'repeat')
    }
    for (const ball of [...this.balls].sort((a, b) => this.level(a) - this.level(b))) this.drawBall(pen, ball, tone)
    pen.beginPath()
    pen.moveTo(0, 0)
    for (let c = 0; c < COLUMNS; c++) pen.lineTo(c === 0 ? 0 : c === COLUMNS - 1 ? this.width : ((c + 0.5) / COLUMNS) * this.width, this.pile[c])
    pen.lineTo(this.width, 0)
    pen.fillStyle = this.white
    pen.fill()
    pen.fillStyle = tone === 'dark' ? shade(232, 231, 228) : shade(150, 172, 200)
    for (const bit of this.bits) {
      pen.beginPath()
      pen.arc(bit.x, bit.y, bit.size / 2, 0, 7)
      pen.fill()
    }
  }

  drawBall(pen, ball, tone) {
    const top = this.over(ball)
    pen.save()
    pen.translate(ball.x, ball.y)
    pen.scale(ball.r, ball.r)
    pen.lineCap = 'round'
    const line = (color, wide, ...points) => {
      pen.strokeStyle = color
      pen.lineWidth = wide
      pen.beginPath()
      points.forEach(([x, y], i) => (i ? pen.lineTo(x, y) : pen.moveTo(x, y)))
      pen.stroke()
    }
    // Twig arms, on the ball right under a head.
    if (top && top.isHead) for (const side of [-1, 1]) {
      const twig = tone === 'dark' ? shade(88, 85, 79) : shade(120, 105, 90)
      line(twig, 1.9 / ball.r, [side * 0.85, 0.12], [side * 1.5, 0.5])
      line(twig, 1.4 / ball.r, [side * 1.28, 0.37], [side * 1.32, 0.68])
      line(twig, 1.4 / ball.r, [side * 1.36, 0.42], [side * 1.62, 0.4])
    }
    pen.save()
    pen.rotate(ball.turn)
    pen.beginPath()
    for (let k = 0; k < 48; k++) {
      const a = (k / 48) * Math.PI * 2
      const r = 1 + 0.022 * Math.cos(2 * a) + 0.02 * Math.cos(3 * a) + 0.012 * Math.sin(a)
      pen.lineTo(Math.cos(a) * r, Math.sin(a) * r)
    }
    pen.closePath()
    pen.scale(1 / ball.r, 1 / ball.r)
    pen.fillStyle = this.white
    pen.fill()
    if (tone === 'light') {
      pen.strokeStyle = shade(120, 145, 180, 0.55)
      pen.lineWidth = 1
      pen.stroke()
    }
    pen.restore()
    const dim = pen.createLinearGradient(0, 0, 0.7, -0.75)
    dim.addColorStop(0.2, shade(20, 30, 50, 0))
    dim.addColorStop(1, shade(20, 30, 50, 0.1))
    pen.fillStyle = dim
    pen.beginPath()
    pen.arc(0, 0, 0.98, 0, 7)
    pen.fill()
    if (ball.isHead) {
      if (this.level(ball) > 1) {
        const scarf = (color, ...points) => {
          pen.fillStyle = color
          pen.beginPath()
          points.forEach((at, i) => (i ? (at.length > 2 ? pen.quadraticCurveTo(...at) : pen.lineTo(...at)) : pen.moveTo(...at)))
          pen.closePath()
          pen.fill()
        }
        scarf(shade(195, 98, 64), [0.2, -0.7], [0.6, -0.72], [0.72, -1.54], [0.34, -1.5])
        scarf(shade(217, 119, 87), [-0.84, -0.47], [0, -0.67, 0.84, -0.47], [0.86, -0.8], [0, -1.02, -0.86, -0.8])
      }
      const x = ball.lookX * 0.34
      const y = ball.lookY * 0.2
      pen.fillStyle = shade(48, 48, 46)
      for (const side of [-1, 1]) {
        pen.beginPath()
        pen.arc(x + side * 0.27, y + 0.2, 0.09, 0, 7)
        pen.fill()
      }
      // The carrot points where it looks.
      const nx = ball.lookX * 0.5 + (ball.lookX >= 0 ? 0.1 : -0.1)
      const ny = ball.lookY * 0.22 - 0.09
      const long = Math.max(0.01, Math.hypot(nx, ny + 0.06))
      const [ax, ay] = [(-(ny + 0.06) / long) * 0.115, (nx / long) * 0.115]
      pen.fillStyle = shade(217, 119, 87)
      pen.beginPath()
      pen.arc(x, y - 0.06, 0.115, 0, 7)
      pen.fill()
      pen.beginPath()
      pen.moveTo(x + ax, y - 0.06 + ay)
      pen.lineTo(x + nx, y + ny)
      pen.lineTo(x - ax, y - 0.06 - ay)
      pen.fill()
    }
    pen.restore()
  }
}

const WAVES = 256
const LOW = 14
const FULL = 24
/** The umbrella: half its width, its height, and how far the hand is below its rim. */
const WIDE = 45
const TALL = 27
const GRIP = 36
/** How far the boat's peak stands out of the water: a press up to there opens the umbrella. */
const MAST = 27
/** A fall into the water faster than this turns the boat right over. */
const FLIPS = 560
/** How far rain drifts sideways for each point it falls. */
const SLANT = 0.06

/** A pool along the bottom of the notes, with a paper boat and an umbrella that can stand in it. */
class Pool {
  constructor(width) {
    this.width = width
    this.time = 0
    this.level = LOW
    this.high = new Float32Array(WAVES)
    this.speed = new Float32Array(WAVES)
    this.boat = { x: width * 0.7, y: LOW, angle: 0, vx: 0, vy: 0, spin: 0, sinceSplash: 9 }
    this.umbrella = { x: 0, y: 0, open: 0, lean: 0, vx: 0, vy: 0, set: 0 }
    this.holds = null
    this.age = 0
    this.dents = []
    this.bits = []
    this.was = null
  }

  resize(width) {
    this.boat.x *= width / this.width
    this.width = width
  }

  /** How high the water stands at `x`. */
  surface(x) {
    const u = clamp((x / this.width) * WAVES - 0.5, 0, WAVES - 1)
    const c = Math.floor(u + 0.5)
    const f = u - c
    const at = (k) => this.high[clamp(k, 0, WAVES - 1)]
    const wave = at(c - 1) * 0.5 * (0.5 - f) ** 2 + at(c) * (0.75 - f * f) + at(c + 1) * 0.5 * (0.5 + f) ** 2
    return Math.max(3, this.level + wave + 1.1 * Math.sin(x * 0.021 + this.time * 0.9) + 0.6 * Math.sin(x * 0.047 - this.time * 1.3))
  }

  isOnUmbrella(x, y) {
    const { umbrella } = this
    if (!umbrella.set) return false
    const gx = x - umbrella.x
    const gy = y - umbrella.y + GRIP
    const cs = Math.cos(umbrella.lean)
    const sn = Math.sin(umbrella.lean)
    const ux = gx * cs + gy * sn
    const uy = gy * cs - gx * sn - GRIP
    return (Math.hypot(ux / (WIDE + 4), uy / (TALL + 8)) < 1 && uy > -6) || (Math.abs(ux) < 8 && uy <= -6 && uy > 27 - GRIP)
  }

  isOnBoat(x, y) {
    return Math.hypot(x - this.boat.x, y - this.boat.y - 6) < 30
  }

  takes(x, y) {
    if (this.isOnUmbrella(x, y) || this.isOnBoat(x, y)) return true
    return !this.umbrella.set && x > 0 && x < this.width && y > 0 && y < this.surface(x) + MAST
  }

  covers(x, y) {
    return (x > 0 && x < this.width && y < this.surface(x)) || this.shelter(x, y)
  }

  /** Whether the umbrella keeps the rain off here. */
  shelter(x, y) {
    const { umbrella } = this
    if (umbrella.open < 0.4 || Math.cos(umbrella.lean) < 0.6) return false
    const middle = umbrella.x - GRIP * Math.sin(umbrella.lean)
    const rim = umbrella.y - GRIP + GRIP * Math.cos(umbrella.lean)
    const at = (x - (y - rim) * SLANT - middle) / (WIDE * umbrella.open)
    return Math.abs(at) < 1 && y < rim + TALL * Math.sqrt(1 - at * at)
  }

  /** A raindrop has landed here. */
  land(x) {
    if (this.shelter(x, this.level + 1)) return
    this.dents.push([x, 0.8 + 0.9 * Math.random(), 5])
    for (let k = 0; k < 2; k++) this.splash(x, this.surface(x) + 1, 34, 55 + 50 * Math.random(), 0.24, 1.5 + 0.9 * Math.random())
  }

  splash(x, y, across, up, life, size) {
    this.bits.push({ x, y, vx: (Math.random() * 2 - 1) * across, vy: up, age: 0, life, size })
  }

  press(x, y) {
    this.age = 0
    if (this.isOnUmbrella(x, y)) {
      this.umbrella.set = 0
      this.holds = 'umbrella'
    } else this.holds = this.isOnBoat(x, y) ? 'boat' : 'umbrella'
  }

  release() {
    const { umbrella, boat } = this
    // Let go with its foot over the boat, it stays there.
    const foot = umbrella.y - GRIP - boat.y
    if (this.holds === 'umbrella' && umbrella.open > 0.5 && Math.abs(umbrella.x - boat.x) < 32 && foot > -20 && foot < 38) umbrella.set = 0.01
    this.holds = null
  }

  step(h, hand) {
    this.time += h
    this.age += h
    this.level = Math.min(FULL, this.level + 0.22 * h)
    this.moveBoat(h, hand)
    this.moveUmbrella(h, hand)
    const { umbrella, was } = this
    const speed = was && hand.isSeen ? { x: clamp((hand.x - was.x) / h, -900, 900), y: clamp((hand.y - was.y) / h, -600, 600) } : { x: 0, y: 0 }
    this.was = hand.isSeen ? { x: hand.x, y: hand.y } : null
    const dip = hand.isSeen && this.holds !== 'boat' && hand.y > 0 && this.takesWater(hand) ? 1 : 0
    if (dip && Math.abs(speed.x) > 350) this.splash(hand.x + Math.sign(speed.x) * 6, this.level + 3, 90, 70 + 90 * Math.random(), 0.37, 1.6 + 1.8 * Math.random())
    if (umbrella.open > 0.6 && Math.cos(umbrella.lean) > 0.6 && Math.random() < h * 16) {
      const rim = [-1, -0.5, 0.5, 1][Math.floor(Math.random() * 4)]
      this.splash(
        umbrella.x + rim * WIDE * umbrella.open - GRIP * Math.sin(umbrella.lean),
        umbrella.y - GRIP + GRIP * Math.cos(umbrella.lean) + rim * WIDE * Math.sin(umbrella.lean) - 1, 0, 0, 0.6, 2.4
      )
    }
    this.wave(h, dip ? { ...speed, at: hand.x } : null)
    for (const bit of this.bits) {
      bit.age += h
      bit.x += bit.vx * h
      bit.y += bit.vy * h
      bit.vy -= 1050 * h
    }
    this.bits = this.bits.filter((bit) => bit.age < bit.life && bit.y > this.surface(bit.x) - 1)
  }

  takesWater({ x, y }) {
    return x > 0 && x < this.width && y < this.surface(x)
  }

  moveBoat(h, hand) {
    const { boat, umbrella } = this
    const surface = this.surface(boat.x)
    const slope = (this.surface(boat.x + 16) - this.surface(boat.x - 16)) / 32
    boat.sinceSplash += h
    if (this.holds === 'boat') {
      boat.vx = clamp(boat.vx + ((hand.x - boat.x) * 170 - boat.vx * 20) * h, -1500, 1500)
      boat.vy = clamp(boat.vy + ((hand.y - 6 - boat.y) * 170 - boat.vy * 20) * h, -1500, 1500)
      // It swings by its top as it is carried.
      boat.spin += (-70 * Math.sin(boat.angle - clamp(boat.vx * -0.0012, -0.7, 0.7)) - 9 * boat.spin) * h
    } else {
      const deep = surface - boat.y
      if (deep > -7) {
        if (boat.vy < -200 && boat.sinceSplash > 0.25) {
          const force = Math.min(1, boat.vy / -900)
          boat.sinceSplash = 0
          this.dents.push([boat.x, 8 * force, 20])
          for (let k = 0; k < 26; k++) this.splash(boat.x + (Math.random() * 2 - 1) * 20, this.level + 2, 60 + 130 * force, 90 + 330 * force * Math.random(), 1.4, 1.8 + 2.6 * Math.random())
          if (boat.vy < -FLIPS) boat.spin = (boat.vx >= 0 ? -1 : 1) * 23
        }
        boat.vy += (clamp(deep, -7, 16) * 150 - boat.vy * 7) * h
        // The umbrella catches the wind.
        boat.vx += (slope * -700 + (umbrella.set ? 24 : 7) * Math.sin(this.time * 0.13) - boat.vx * 0.9) * h
        boat.spin += (-48 * Math.sin(boat.angle - clamp(slope * 1.3, -0.6, 0.6)) - 3.2 * boat.spin) * h
      } else {
        boat.vy -= 1100 * h
        boat.spin -= boat.spin * 0.6 * h
      }
      boat.vx = clamp(boat.vx, -900, 900)
      boat.vy = clamp(boat.vy, -1100, 700)
    }
    boat.x += boat.vx * h
    boat.y += boat.vy * h
    boat.angle += boat.spin * h
    boat.angle -= Math.floor((boat.angle + Math.PI) / (2 * Math.PI)) * 2 * Math.PI
    if (boat.y < surface - 24) {
      boat.y = surface - 24
      boat.vy = Math.max(0, boat.vy)
    }
    if (boat.x < 32 || boat.x > this.width - 32) {
      boat.x = clamp(boat.x, 32, Math.max(32, this.width - 32))
      boat.vx *= -0.5
    }
  }

  moveUmbrella(h, hand) {
    const { umbrella, boat } = this
    const isUp = umbrella.set > 0 || (this.holds === 'umbrella' && (this.age > 0.12 || umbrella.open > 0.5))
    if (umbrella.set > 0) {
      // It slips into its place, then goes wherever the boat does.
      umbrella.set = Math.min(1, umbrella.set + 7 * h)
      umbrella.x = mix(umbrella.x, boat.x - 2 * Math.sin(boat.angle), umbrella.set)
      umbrella.y = mix(umbrella.y, boat.y + 2 * Math.cos(boat.angle) + GRIP, umbrella.set)
      umbrella.vx = umbrella.vy = 0
      umbrella.lean = mix(umbrella.lean, boat.angle, umbrella.set)
    } else {
      if (umbrella.open < 0.02) Object.assign(umbrella, { x: hand.x, y: hand.y + GRIP, vx: 0, vy: 0 })
      else {
        umbrella.vx = clamp(umbrella.vx + ((hand.x - umbrella.x) * 260 - umbrella.vx * 26) * h, -2400, 2400)
        umbrella.vy = clamp(umbrella.vy + ((hand.y + GRIP - umbrella.y) * 260 - umbrella.vy * 26) * h, -2400, 2400)
        umbrella.x += umbrella.vx * h
        umbrella.y += umbrella.vy * h
      }
      umbrella.lean = mix(umbrella.lean, clamp(umbrella.vx * -0.0007, -0.45, 0.45), 1 - Math.exp(-10 * h))
    }
    umbrella.open = mix(umbrella.open, isUp ? 1 : 0, 1 - Math.exp((isUp ? -13 : -18) * h))
  }

  wave(h, stir) {
    const { high, speed, boat, width } = this
    const isWet = ease(16, 2, Math.abs(boat.y - this.level))
    for (let turn = 0; turn < 2; turn++) {
      const h0 = Float32Array.from(high)
      const s0 = Float32Array.from(speed)
      for (let c = 0; c < WAVES; c++) {
        const a = Math.max(0, c - 1)
        const b = Math.min(WAVES - 1, c + 1)
        let v = s0[c] + 0.55 * ((h0[a] + h0[b]) / 2 - h0[c]) + 0.12 * ((s0[a] + s0[b]) / 2 - s0[c])
        v = (v - h0[c] * 0.004) * 0.982
        if (turn === 0) {
          const x = ((c + 0.5) / WAVES) * width
          // A dent with the water it pushed out heaped round it.
          for (const [at, deep, far] of this.dents) {
            const d = (x - at) / Math.max(far, (width / WAVES) * 1.5)
            if (Math.abs(d) < 5) v -= deep * Math.exp(-0.5 * d * d) * (1 - d * d)
          }
          const d = (x - boat.x) / 17
          v += isWet * Math.exp(-0.5 * d * d) * ((1 - d * d) * clamp(boat.vy, -500, 500) * 0.0022 + d * clamp(boat.vx, -600, 600) * 0.0016)
          if (stir) {
            const e = (x - stir.at) / 13
            v += Math.exp(-0.5 * e * e) * (e * stir.x * 0.0034 + (1 - e * e) * stir.y * 0.0018)
          }
        }
        v = clamp(v, -8, 8)
        speed[c] = v
        high[c] = clamp(h0[c] + v, -14, 22)
      }
    }
    this.dents = []
  }

  draw(pen, tone) {
    const isDark = tone === 'dark'
    if (this.umbrella.open > 0.03) this.drawUmbrella(pen)
    this.drawBoat(pen, isDark)
    const line = () => {
      pen.beginPath()
      for (let x = 0; x < this.width; x += 3) pen.lineTo(x, this.surface(x))
      pen.lineTo(this.width, this.surface(this.width))
    }
    const deep = pen.createLinearGradient(0, this.level, 0, 0)
    deep.addColorStop(0, isDark ? shade(56, 84, 103, 0.86) : shade(150, 190, 222, 0.8))
    deep.addColorStop(1, isDark ? shade(34, 48, 60, 0.97) : shade(118, 162, 202, 0.95))
    line()
    pen.lineTo(this.width, 0)
    pen.lineTo(0, 0)
    pen.fillStyle = deep
    pen.fill()
    line()
    pen.strokeStyle = isDark ? shade(150, 180, 200, 0.75) : shade(84, 130, 178, 0.8)
    pen.lineWidth = 1.4
    pen.stroke()
    pen.fillStyle = isDark ? shade(178, 209, 230, 0.8) : shade(84, 130, 178, 0.8)
    for (const bit of this.bits) {
      pen.beginPath()
      pen.arc(bit.x, bit.y, bit.size / 2, 0, 7)
      pen.fill()
    }
  }

  drawBoat(pen, isDark) {
    const { boat } = this
    pen.save()
    pen.translate(boat.x, boat.y)
    pen.rotate(boat.angle)
    const paper = (light, ...points) => {
      pen.beginPath()
      points.forEach(([x, y]) => pen.lineTo(x, y))
      pen.closePath()
      pen.fillStyle = shade(light, light, Math.round(light * 0.985))
      pen.fill()
      if (!isDark) {
        pen.strokeStyle = shade(110, 125, 145, 0.6)
        pen.lineWidth = 0.7
        pen.stroke()
      }
    }
    paper(219, [-15, 0], [0, 0], [0, 27])
    paper(189, [0, 0], [15, 0], [0, 27])
    paper(242, [-16, -7], [0, -7], [0, 4.5], [-30, 14])
    paper(226, [0, -7], [16, -7], [30, 14], [0, 4.5])
    pen.strokeStyle = shade(196, 196, 193, 0.7)
    pen.lineWidth = 0.7
    pen.beginPath()
    pen.moveTo(-16, -7)
    pen.lineTo(0, 4.5)
    pen.lineTo(16, -7)
    pen.stroke()
    pen.restore()
  }

  drawUmbrella(pen) {
    const { umbrella } = this
    const wide = WIDE * Math.max(0.12, umbrella.open)
    const tall = TALL * (1.25 - 0.25 * umbrella.open)
    pen.save()
    pen.globalAlpha = ease(0.03, 0.25, umbrella.open)
    pen.translate(umbrella.x, umbrella.y - GRIP)
    pen.rotate(umbrella.lean)
    pen.translate(0, GRIP)
    pen.strokeStyle = shade(153, 140, 125)
    pen.lineCap = 'round'
    pen.lineWidth = 2.4
    pen.beginPath()
    pen.moveTo(0, tall + 5)
    pen.lineTo(0, 2 - GRIP)
    pen.arc(5, 2 - GRIP, 5, Math.PI, 2 * Math.PI)
    pen.stroke()
    // The rim hangs in an arc between the ribs.
    pen.beginPath()
    pen.ellipse(0, 0, wide, tall, 0, 0, Math.PI)
    for (let k = 0; k < 4; k++) pen.quadraticCurveTo(wide * (-0.75 + k * 0.5), 11, wide * (-0.5 + k * 0.5), 0)
    pen.clip()
    const cloth = (color, from, to, rx) => {
      pen.fillStyle = color
      pen.beginPath()
      if (rx) {
        pen.ellipse(0, 0, rx, tall + 0.5, 0, from, to)
        pen.lineTo(0, 0)
      } else pen.rect(from, 0, to, tall + 1)
      pen.fill()
    }
    cloth(shade(222, 125, 92), -wide, wide)
    cloth(shade(222, 213, 199), 0, wide)
    cloth(shade(242, 232, 217), Math.PI / 2, Math.PI, wide / 2)
    cloth(shade(207, 116, 85), 0, Math.PI / 2, wide / 2)
    pen.restore()
  }
}

/** The falling snow or rain. It draws nothing, and runs nothing, unless a kind is set. */
class Sky {
  constructor(strength) {
    this.strength = strength
    this.kind = null
    this.canvas = null
    this.frame = 0
    this.time = 0
    this.isPlayful = false
    this.stage = null
    this.hand = { x: 0, y: 0, isSeen: false }
    this.isHolding = false
    // White can't be seen on a white page, so there it is a soft blue-gray.
    this.stamps = {
      snow: { dark: flake([184, 181, 176]), light: flake([110, 140, 180]) },
      rain: { dark: drop([168, 191, 212]), light: drop([80, 115, 160]) },
    }
    this.resize = this.resize.bind(this)
    this.wake = this.wake.bind(this)
    this.tick = this.tick.bind(this)
    this.point = this.point.bind(this)
    this.press = this.press.bind(this)
    this.lift = this.lift.bind(this)
    this.hush = this.hush.bind(this)
    this.leave = this.leave.bind(this)
  }

  play(isPlayful) {
    this.isPlayful = isPlayful
    if (this.kind) this.setStage()
  }

  show(kind) {
    if (kind === this.kind) return
    this.kind = kind
    this.clearStage()
    if (!kind) return this.remove()
    if (!this.canvas) {
      this.canvas = document.createElement('canvas')
      this.canvas.className = 'snow-rain-sky'
      this.canvas.setAttribute('aria-hidden', 'true')
      document.body.appendChild(this.canvas)
      this.pen = this.canvas.getContext('2d')
      window.addEventListener('resize', this.resize)
      document.addEventListener('visibilitychange', this.wake)
    }
    this.resize()
    this.setStage()
    this.wake()
  }

  /** Puts down the snow or the pool that can be played with, along the bottom of the notes. */
  setStage() {
    this.clearStage()
    if (!this.isPlayful || !this.place()) return
    this.stage = this.kind === 'snow' ? new Drift(this.ground.width) : new Pool(this.ground.width)
    this.landed = null
    this.floor = document.createElement('canvas')
    this.floor.className = 'snow-rain-floor'
    this.floor.setAttribute('aria-hidden', 'true')
    document.body.appendChild(this.floor)
    this.floorPen = this.floor.getContext('2d')
    this.sizeFloor()
    document.body.classList.add('snow-rain-play', `snow-rain-play-${this.kind}`)
    window.addEventListener('pointermove', this.point, true)
    window.addEventListener('pointerdown', this.press, true)
    window.addEventListener('pointerup', this.lift, true)
    window.addEventListener('pointercancel', this.lift, true)
    window.addEventListener('blur', this.lift)
    document.addEventListener('pointerleave', this.leave)
    for (const name of ['mousedown', 'mouseup', 'click']) window.addEventListener(name, this.hush, true)
  }

  clearStage() {
    if (!this.stage) return
    window.removeEventListener('pointermove', this.point, true)
    window.removeEventListener('pointerdown', this.press, true)
    window.removeEventListener('pointerup', this.lift, true)
    window.removeEventListener('pointercancel', this.lift, true)
    window.removeEventListener('blur', this.lift)
    document.removeEventListener('pointerleave', this.leave)
    for (const name of ['mousedown', 'mouseup', 'click']) window.removeEventListener(name, this.hush, true)
    this.floor.remove()
    this.stage = this.floor = null
    this.isHolding = this.isHushed = false
    this.reach(false)
    document.body.classList.remove('snow-rain-play', 'snow-rain-play-snow', 'snow-rain-play-rain')
  }

  /** Finds where the notes are; false when they are nowhere to be seen. */
  place() {
    const notes = document.querySelector('.workspace-split.mod-root')
    const { left, bottom, width } = notes ? notes.getBoundingClientRect() : { width: 0 }
    if (width < 120) return false
    this.ground = { left, bottom, width }
    return true
  }

  sizeFloor() {
    this.floor.width = this.canvas.width
    this.floor.height = this.canvas.height
  }

  point(event) {
    const { left, bottom } = this.ground
    Object.assign(this.hand, { x: event.clientX - left, y: bottom - event.clientY, isSeen: true })
    if (this.isHolding) event.stopImmediatePropagation()
    else this.reach(this.isFor(event))
  }

  /** Whether the pointer is on something to play with, and not on a button or a menu over it. */
  isFor({ target, pointerType }) {
    if (pointerType === 'touch' || !target.closest) return false
    if (!target.closest('.workspace-split.mod-root, .status-bar')) return false
    if (target.closest('button, input, select, textarea, .clickable-icon, .mod-clickable')) return false
    return this.stage.takes(this.hand.x, this.hand.y)
  }

  reach(isOver) {
    document.body.classList.toggle('snow-rain-reach', isOver)
  }

  press(event) {
    this.isHushed = false
    this.point(event)
    if (event.button !== 0 || event.ctrlKey || !this.isFor(event)) return
    this.isHolding = this.isHushed = true
    this.stage.press(this.hand.x, this.hand.y)
    this.floor.setPointerCapture(event.pointerId)
    this.hush(event)
  }

  lift(event) {
    if (!this.isHolding) return
    this.isHolding = false
    this.stage.release()
    if (event.type === 'pointerup') event.stopImmediatePropagation()
  }

  /** Keeps a press on the snow or the water from reaching the note under it. */
  hush(event) {
    if (!this.isHushed) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.type === 'click') this.isHushed = false
  }

  leave() {
    this.hand.isSeen = false
  }

  remove() {
    this.clearStage()
    window.cancelAnimationFrame(this.frame)
    window.removeEventListener('resize', this.resize)
    document.removeEventListener('visibilitychange', this.wake)
    if (this.canvas) this.canvas.remove()
    this.canvas = null
    this.kind = null
  }

  resize() {
    const scale = Math.min(window.devicePixelRatio || 1, 2)
    this.width = window.innerWidth
    this.height = window.innerHeight
    this.canvas.width = Math.round(this.width * scale)
    this.canvas.height = Math.round(this.height * scale)
    if (this.stage) this.sizeFloor()
    this.scale = scale
    this.last = 0
  }

  wake() {
    window.cancelAnimationFrame(this.frame)
    this.last = 0
    if (this.canvas && !document.hidden) this.frame = window.requestAnimationFrame(this.tick)
  }

  tick(now) {
    this.frame = window.requestAnimationFrame(this.tick)
    if (this.last && now - this.last < FRAME - 2) return
    const step = this.last ? Math.min((now - this.last) / 1000, 0.1) : 0
    this.last = now
    this.time += step
    if (this.stage) this.drawStage(Math.min(step, 0.05))
    this.draw(this.time)
  }

  drawStage(step) {
    const { stage, floorPen: pen, scale } = this
    const was = this.ground
    // The panes at the sides open and close, so the notes move.
    if (this.place() && was.width !== this.ground.width) stage.resize(this.ground.width)
    if (step) stage.step(step, this.hand)
    pen.setTransform(1, 0, 0, 1, 0, 0)
    pen.clearRect(0, 0, this.floor.width, this.floor.height)
    pen.setTransform(scale, 0, 0, -scale, this.ground.left * scale, this.ground.bottom * scale)
    pen.save()
    pen.beginPath()
    pen.rect(0, 0, this.ground.width, this.height)
    pen.clip()
    stage.draw(pen, document.body.classList.contains('theme-dark') ? 'dark' : 'light')
    pen.restore()
  }

  /** Tells the pool of the drops that reached it since the last frame. */
  landDrops(speedOf, xOf, time, tall) {
    const { stage, ground, height } = this
    const water = ground.bottom - stage.level
    const landed = Array.from({ length: 50 }, (_, i) => Math.floor((time * speedOf(i)) / tall + hash(i + 50) - (water + 20) / tall))
    if (this.landed) landed.forEach((turn, i) => {
      const x = xOf(i, turn) + (height - water) * SLANT - ground.left
      if (turn > this.landed[i] && x > 0 && x < ground.width) stage.land(x)
    })
    this.landed = landed
  }

  draw(time) {
    const { pen, scale, width, height } = this
    const tone = document.body.classList.contains('theme-dark') ? 'dark' : 'light'
    const image = this.stamps[this.kind][tone]
    const strength = this.strength / 100
    const tall = height + 40
    pen.setTransform(1, 0, 0, 1, 0, 0)
    pen.clearRect(0, 0, this.canvas.width, this.canvas.height)
    const speedOf = (i) => (i < 50 ? 720 + 260 * hash(i + 1) : 430 + 200 * hash(i + 1))
    const xOf = (i, turn) => hash(i * 7.3 + (turn % 997) * 3.7) * (width + 80) - 80
    const isHidden = (x, y) => this.stage && this.stage.covers(x - this.ground.left, this.ground.bottom - y)
    if (this.stage && this.kind === 'rain') this.landDrops(speedOf, xOf, time, tall)
    for (let i = 0; i < COUNT; i++) {
      if (this.kind === 'snow') {
        const near = hash(i + 1)
        const y = ((hash(i + 200) * tall + time * (16 + near * 26)) % tall) - 20
        const sway = Math.sin(time * (0.25 + 0.3 * hash(i + 600)) + i) * (10 + 16 * near)
        const x = hash(i + 400) * (width + 60) - 30 + sway
        if (isHidden(x, y)) continue
        const size = (1.7 + near * 2.2) * scale
        const cs = Math.cos(i) * size
        const sn = Math.sin(i) * size
        pen.globalAlpha = strength * (0.3 + near * 0.5)
        pen.setTransform(cs, sn, -sn, cs, x * scale, y * scale)
        pen.drawImage(image, -0.5, -0.5, 1, 1)
      } else {
        const isNear = i < 50
        const u = (time * speedOf(i)) / tall + hash(i + 50)
        const turn = Math.floor(u)
        const y = (u - turn) * tall - 20
        const x = xOf(i, turn) + (height - y) * SLANT
        if (isHidden(x, y)) continue
        const long = isNear ? 9 + 5 * hash(i + 20) : 7 + 6 * hash(i + 20)
        pen.globalAlpha = strength * (isNear ? 0.3 + 0.1 * hash(i + 70) : 0.16 + 0.14 * hash(i + 70))
        pen.setTransform((isNear ? 1.5 : 1.3) * scale, 0, -SLANT * long * scale, long * scale, x * scale, y * scale)
        pen.drawImage(image, -0.5, -1, 1, 1)
      }
    }
  }
}

module.exports = class SnowRainSky extends Plugin {
  async onload() {
    const kept = (await this.loadData()) || {}
    // 0.1.0 drew bigger flakes and dimmed them to 60; these are dim enough as they are.
    if (!('isBlack' in kept)) delete kept.strength
    this.settings = Object.assign({}, DEFAULTS, kept)
    this.sky = new Sky(this.settings.strength)
    this.sky.play(this.settings.isPlayful && !Platform.isMobile)
    this.asked = 0
    this.addSettingTab(new SkyTab(this.app, this))
    for (const mode of ['snow', 'rain', 'weather']) {
      this.addCommand({ id: mode, name: `${NAMES[mode]} ${say('on/off', '켜기/끄기')}`, callback: () => this.toggle(mode) })
    }
    if (!Platform.isMobile) this.addCommand({ id: 'playful', name: say('Playful mode on/off', '놀기 모드 켜기/끄기'), callback: () => this.togglePlayful() })
    this.registerInterval(window.setInterval(() => this.follow(), CHECK_EVERY))
    this.app.workspace.onLayoutReady(() => this.apply())
  }

  onunload() {
    this.asked++
    this.sky.remove()
    document.body.classList.remove('snow-rain-black')
  }

  async toggle(mode) {
    const isOn = this.settings.mode === mode
    const said = await this.setMode(isOn ? 'off' : mode)
    if (said) new Notice(said)
  }

  async togglePlayful() {
    const isPlayful = !this.settings.isPlayful
    await this.setPlayful(isPlayful)
    if (!isPlayful) new Notice(say('Playful mode is off.', '놀기 모드를 껐어요.'))
    else if (this.sky.kind) new Notice(say('Playful mode is on.', '놀기 모드를 켰어요.'))
    else new Notice(say('Playful mode is on. It shows with snow or rain.', '놀기 모드를 켰어요. 눈이나 비가 내릴 때 나와요.'))
  }

  async setPlayful(isPlayful) {
    this.settings.isPlayful = isPlayful
    this.sky.play(isPlayful)
    await this.saveData(this.settings)
  }

  async setMode(mode) {
    this.settings.mode = mode
    await this.saveData(this.settings)
    return this.apply()
  }

  /** Shows what is chosen, and says so. */
  async apply() {
    const { mode, isBlack } = this.settings
    document.body.classList.toggle('snow-rain-black', isBlack && mode !== 'off')
    if (mode === 'weather') return this.follow()
    this.asked++
    this.sky.show(mode === 'off' ? null : mode)
    return mode === 'off' ? say('Backdrop off.', '배경을 껐어요.') : say(`${NAMES[mode]} is on.`, `${NAMES[mode]} 배경을 켰어요.`)
  }

  async follow() {
    if (this.settings.mode !== 'weather') return ''
    const { name, lat, lon } = this.settings.place
    const turn = ++this.asked
    try {
      const { current } = await getJson(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=weather_code`
      )
      // Another choice was made, or the plugin turned off, while this was on its way.
      if (turn !== this.asked) return ''
      const kind = falling(current.weather_code)
      this.sky.show(kind)
      if (kind === 'snow') return `${name}: ${say('snowing now.', '지금 눈이 와요.')}`
      if (kind === 'rain') return `${name}: ${say('raining now.', '지금 비가 와요.')}`
      return `${name}: ${say('no snow or rain now, so nothing falls.', '지금은 눈도 비도 안 와서 배경이 비어 있어요.')}`
    } catch (error) {
      console.warn('snow-rain-sky', error)
      return turn === this.asked ? say("Couldn't get the weather. Trying again in 10 minutes.", '날씨를 가져오지 못했어요. 10분 뒤에 다시 확인할게요.') : ''
    }
  }
}

class SkyTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin)
    this.plugin = plugin
  }

  display() {
    const { containerEl, plugin } = this
    containerEl.empty()
    new Setting(containerEl)
      .setName(say('Backdrop', '배경'))
      .setDesc(say('Weather shows only when it really snows or rains.', '날씨는 실제로 눈이나 비가 올 때만 보여요.'))
      .addDropdown((menu) => menu
        .addOptions({ weather: say('Follow the weather', '날씨 따라가기'), snow: NAMES.snow, rain: NAMES.rain, off: say('Off', '끄기') })
        .setValue(plugin.settings.mode)
        .onChange(async (mode) => {
          const said = await plugin.setMode(mode)
          if (said) new Notice(said)
        }))
    new Setting(containerEl)
      .setName(say('Strength', '진하기'))
      .setDesc(say('Lower it if it gets in the way of reading.', '글 읽기에 거슬리면 낮추세요.'))
      .addSlider((slider) => slider
        .setLimits(10, 100, 5)
        .setValue(plugin.settings.strength)
        .setDynamicTooltip()
        .onChange(async (strength) => {
          plugin.settings.strength = strength
          plugin.sky.strength = strength
          await plugin.saveData(plugin.settings)
        }))
    new Setting(containerEl)
      .setName(say('Black background', '검은 배경'))
      .setDesc(say('Turns Obsidian near-black while the backdrop is on. Dark mode only.', '배경을 켜 둔 동안 옵시디언도 검정으로 바꿔요. 어두운 모드에서만 바뀌어요.'))
      .addToggle((toggle) => toggle
        .setValue(plugin.settings.isBlack)
        .onChange(async (isBlack) => {
          plugin.settings.isBlack = isBlack
          await plugin.setMode(plugin.settings.mode)
        }))
    if (!Platform.isMobile) new Setting(containerEl)
      .setName(say('Playful mode', '놀기 모드'))
      .setDesc(say(
        'Snow piles up along the bottom: roll it into a snowman. Rain fills a pool with a paper boat: hold the water to open an umbrella.',
        '눈이 바닥에 쌓여서 눈사람을 만들 수 있어요. 비가 오면 물이 고이고 종이배가 떠요. 물을 꾹 누르면 우산이 펴져요.'
      ))
      .addToggle((toggle) => toggle.setValue(plugin.settings.isPlayful).onChange((isPlayful) => plugin.setPlayful(isPlayful)))
    let typed = ''
    new Setting(containerEl)
      .setName(say('City', '지역'))
      .setDesc(say(
        `Now: ${plugin.settings.place.name}. The weather comes from Open-Meteo every 10 minutes; only the city's rough position is sent.`,
        `지금: ${plugin.settings.place.name}. 날씨는 Open-Meteo에서 10분마다 가져와요. 지역의 대략적인 위치만 보내요.`
      ))
      .addText((text) => text.setPlaceholder(say('Busan', '부산')).onChange((value) => { typed = value.trim() }))
      .addButton((button) => button.setButtonText(say('Change', '바꾸기')).onClick(async () => {
        if (!typed) return
        try {
          const place = await findPlace(typed)
          if (!place) return void new Notice(say(`Couldn't find "${typed}".`, `"${typed}"을(를) 찾지 못했어요.`))
          plugin.settings.place = place
          await plugin.saveData(plugin.settings)
          this.display()
          new Notice((await plugin.follow()) || say(`City set to ${place.name}.`, `지역을 ${place.name}(으)로 바꿨어요.`))
        } catch {
          new Notice(say("Couldn't look the city up. Check your connection.", '지역을 찾지 못했어요. 인터넷 연결을 확인해 주세요.'))
        }
      }))
  }
}
