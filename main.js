'use strict'
const { Plugin, PluginSettingTab, Setting, Notice, requestUrl } = require('obsidian')

const CHECK_EVERY = 10 * 60 * 1000
const FRAME = 1000 / 30
// Obsidian keeps its own language here; English is the one it doesn't write down.
const isKorean = window.localStorage.getItem('language') === 'ko'
const say = (english, korean) => (isKorean ? korean : english)
const NAMES = { snow: say('Snow', '눈'), rain: say('Rain', '비'), weather: say('Weather', '날씨') }
const DEFAULTS = { mode: 'weather', strength: 100, isBlack: true, place: { name: say('Seoul', '서울'), lat: 37.57, lon: 126.98 } }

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

/** The falling snow or rain. It draws nothing, and runs nothing, unless a kind is set. */
class Sky {
  constructor(strength) {
    this.strength = strength
    this.kind = null
    this.canvas = null
    this.frame = 0
    this.time = 0
    // White can't be seen on a white page, so there it is a soft blue-gray.
    this.stamps = {
      snow: { dark: flake([184, 181, 176]), light: flake([110, 140, 180]) },
      rain: { dark: drop([168, 191, 212]), light: drop([80, 115, 160]) },
    }
    this.resize = this.resize.bind(this)
    this.wake = this.wake.bind(this)
    this.tick = this.tick.bind(this)
  }

  show(kind) {
    if (kind === this.kind) return
    this.kind = kind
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
    this.wake()
  }

  remove() {
    cancelAnimationFrame(this.frame)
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
    this.scale = scale
    this.last = 0
  }

  wake() {
    cancelAnimationFrame(this.frame)
    this.last = 0
    if (this.canvas && !document.hidden) this.frame = requestAnimationFrame(this.tick)
  }

  tick(now) {
    this.frame = requestAnimationFrame(this.tick)
    if (this.last && now - this.last < FRAME - 2) return
    const step = this.last ? Math.min((now - this.last) / 1000, 0.1) : 0
    this.last = now
    this.time += step
    this.draw(this.time)
  }

  draw(time) {
    const { pen, scale, width, height } = this
    const tone = document.body.classList.contains('theme-dark') ? 'dark' : 'light'
    const image = this.stamps[this.kind][tone]
    const strength = this.strength / 100
    const tall = height + 40
    pen.setTransform(1, 0, 0, 1, 0, 0)
    pen.clearRect(0, 0, this.canvas.width, this.canvas.height)
    for (let i = 0; i < COUNT; i++) {
      if (this.kind === 'snow') {
        const near = hash(i + 1)
        const y = ((hash(i + 200) * tall + time * (16 + near * 26)) % tall) - 20
        const sway = Math.sin(time * (0.25 + 0.3 * hash(i + 600)) + i) * (10 + 16 * near)
        const x = hash(i + 400) * (width + 60) - 30 + sway
        const size = (1.7 + near * 2.2) * scale
        const cs = Math.cos(i) * size
        const sn = Math.sin(i) * size
        pen.globalAlpha = strength * (0.3 + near * 0.5)
        pen.setTransform(cs, sn, -sn, cs, x * scale, y * scale)
        pen.drawImage(image, -0.5, -0.5, 1, 1)
      } else {
        const isNear = i < 50
        const u = (time * (isNear ? 720 + 260 * hash(i + 1) : 430 + 200 * hash(i + 1))) / tall + hash(i + 50)
        const turn = Math.floor(u)
        const y = (u - turn) * tall - 20
        const x = hash(i * 7.3 + (turn % 997) * 3.7) * (width + 80) - 80 + (height - y) * 0.06
        const long = isNear ? 9 + 5 * hash(i + 20) : 7 + 6 * hash(i + 20)
        pen.globalAlpha = strength * (isNear ? 0.3 + 0.1 * hash(i + 70) : 0.16 + 0.14 * hash(i + 70))
        pen.setTransform((isNear ? 1.5 : 1.3) * scale, 0, -0.06 * long * scale, long * scale, x * scale, y * scale)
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
    this.asked = 0
    this.addSettingTab(new SkyTab(this.app, this))
    for (const mode of ['snow', 'rain', 'weather']) {
      this.addCommand({ id: mode, name: `${NAMES[mode]} ${say('on/off', '켜기/끄기')}`, callback: () => this.toggle(mode) })
    }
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
        } catch (error) {
          new Notice(say("Couldn't look the city up. Check your connection.", '지역을 찾지 못했어요. 인터넷 연결을 확인해 주세요.'))
        }
      }))
  }
}
