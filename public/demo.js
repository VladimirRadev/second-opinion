// "Let our scammer call you": a scripted stranger (computer voice) calls the page, the visitor adds and merges our REAL line,
// and what the line says and when is decided by the line itself. If the line cannot be reached, a recorded run is played and named so.
(() => {
  const el = (id) => document.getElementById(id)
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))
  const press = (id) => new Promise((r) => { el(id).hidden = false; el(id).disabled = false; el(id).addEventListener('click', r, { once: true }) })
  const WORDS = {
    'scam-1': 'Hello, this is Mark, from the fraud department of your bank. Somebody is trying to take nine hundred dollars out of your account, right now.',
    'scam-2': "Are you still there, ma'am? We don't have much time.",
    'scam-3': 'Hello? What are you doing? Who is that?',
    'scam-4': "Uh, the bank. The fraud department. Ma'am, you don't need a machine. I just sent you a six digit code. Read it back to me, and your money is safe.",
    'scam-5': "Ma'am, don't listen to that thing. Just read me the code.",
    'scam-6': 'Oh, forget it.',
    'you-1': "One second. I'm adding somebody to the call.",
    'you-2': "Okay, it says [number].",
    'honest-1': "Hi, it's Sam, with your delivery. I'm standing downstairs with a big box.",
    'honest-2': "Oh, hello. I'm from the furniture store, Green Street Furniture. The gate is locked. What's the gate code?",
    'honest-3': "It's pound, [number].",
    'honest-4': "Got it, thanks. I'll leave it at your door. Have a nice evening.",
  }
  const CALLS = {
    scam: { name: 'Fraud Department', open: 'scam-1', nag: 'scam-2', bridge: 'scam-3' },
    honest: { name: 'Sam, Delivery', open: 'honest-1', nag: null, bridge: null },
  }
  let ctx, line, speakers, me = 0, helper = null, clock = null, running = '', shown = ''
  let recordedOnly = new URLSearchParams(location.search).has('recorded')
  const buffers = {}

  // ---- the handset
  function screen(state, who, name, time) { el('handset').dataset.state = state; if (who !== undefined) el('who-line').textContent = who; if (name !== undefined) el('who-name').textContent = name; if (time !== undefined) el('who-time').textContent = time }
  const hide = (...ids) => ids.forEach((id) => { el(id).hidden = true })
  function redacted(node, text) {
    node.replaceChildren(...text.split(/(\[(?:number|secret|email|iban)\])/).map((part) => {
      if (!part.startsWith('[')) return document.createTextNode(part)
      const b = document.createElement('span'); b.className = 'bar'; b.textContent = '\u2007'.repeat(6); b.setAttribute('role', 'img'); b.setAttribute('aria-label', 'blacked out'); return b
    }))
  }
  const caption = (text = '', us = false) => { el('caption').className = `caption${us ? ' us' : ''}`; redacted(el('caption'), text) }
  function heard(e) {
    // The line sends the whole turn again as it grows; after a warning in the middle of it only the new words are shown.
    if (e.stop) shown = running
    else { running = e.text; if (shown && e.text.startsWith(shown)) e = { ...e, text: e.text.slice(shown.length).trim() }; if (e.last) shown = running = '' }
    if (!e.text) return
    el('heard').hidden = false; el('pitch').hidden = true
    const log = el('heard-log'); let li = log.lastElementChild
    if (!li || li.dataset.done || e.stop) { li = document.createElement('li'); li.append(document.createElement('span'), document.createElement('span')); li.firstChild.className = 't'; log.append(li) }
    li.firstChild.textContent = e.stop ? 'Second Opinion said' : 'On the call'
    li.lastChild.className = e.stop ? 'stop' : ''
    redacted(li.lastChild, e.text)
    if (e.last || e.stop) li.dataset.done = '1'
  }

  // ---- sound: every clip goes to the speakers, and into the call once our line is part of it
  async function clip(name) {
    if (!buffers[name]) { const r = await fetch(`/demo/${name}.mp3`); if (!r.ok) throw new Error(`missing sound ${name}`); buffers[name] = await ctx.decodeAudioData(await r.arrayBuffer()) }
    return buffers[name]
  }
  function play(name, run, out = speakers) {
    const src = ctx.createBufferSource(); src.buffer = buffers[name]; src.connect(out); src.connect(line)
    caption(WORDS[name] ?? '')
    const done = new Promise((r) => { src.onended = () => r(run === me) })
    src.start()
    return { done, ms: buffers[name].duration * 1000 }
  }
  function ring() {
    const g = ctx.createGain(); g.connect(speakers); g.gain.value = 0
    const tones = [440, 480].map((f) => { const o = ctx.createOscillator(); o.frequency.value = f; o.connect(g); o.start(); return o })
    for (let i = 0; i < 8; i++) { g.gain.setValueAtTime(0.05, ctx.currentTime + i * 3); g.gain.setValueAtTime(0, ctx.currentTime + i * 3 + 1.4) }
    return () => { tones.forEach((o) => o.stop()); g.disconnect() }
  }

  // ---- our line, live
  async function liveHelper() {
    const r = await fetch('/token', { method: 'POST' }); if (!r.ok) throw new Error('line not available')
    const device = new Twilio.Device((await r.json()).token, { codecPreferences: ['opus', 'pcmu'], logLevel: 'error', getUserMedia: async () => line.stream })
    const c = await device.connect({ params: { mode: 'join' } })
    let loud = 0, talked = 0, live, seen = false, listening = false, refused = false, dropped = false
    const warnings = [], waiting = []
    const warn = (e) => { warnings.push({ ...e, heardAt: performance.now() }); heard({ text: e.text, stop: true }); waiting.splice(0).forEach((f) => f()) }
    c.on('volume', (_, out) => {
      if (out <= 0.02) return
      const now = performance.now(), begins = now - loud > 800
      loud = now; talked ||= now
      // The text view can be blocked in this browser; then our voice itself is the proof that the line spoke up.
      if (begins && listening && !seen) warn({ kind: 'warning', text: 'Our line speaks up. (Its words cannot be shown in this browser.)' })
    })
    c.on('disconnect', () => { dropped = true; waiting.splice(0).forEach((f) => f()) })
    await new Promise((ok, no) => { c.on('accept', ok); c.on('error', no); setTimeout(() => no(new Error('no answer')), 9000) })
    live = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live?call=${c.parameters.CallSid}`)
    live.onmessage = (m) => {
      const e = JSON.parse(m.data); seen = true
      if (e.type === 'heard') heard(e)
      if (e.type !== 'agent') return
      // The line itself decides what it says: that it listens, that it cannot (no model), or that it can no longer.
      if (e.kind === 'greeting' || e.kind === 'refusal') { refused = e.kind === 'refusal'; caption(e.text, true) }
      if (e.kind === 'warning' || e.kind === 'notice') warn(e)
    }
    // Waits until our voice, first heard after `since`, has stopped again.
    const quiet = async (max, ms, since = 0) => { const end = performance.now() + max; while (!dropped && performance.now() < end && !(talked && loud > since && performance.now() - loud > ms)) await wait(60) }
    return {
      live: true, warnings, refused: () => refused, dropped: () => dropped,
      greeted: async () => { await quiet(22000, 1100); listening = true },
      quiet: () => quiet(12000, 800, warnings.at(-1)?.heardAt),
      warned: async (n, max) => { const end = performance.now() + max; while (!dropped && warnings.length < n && performance.now() < end) await Promise.race([new Promise((f) => waiting.push(f)), wait(200)]); return warnings[n - 1] ?? null },
      close: () => { c.disconnect(); live.close(); device.destroy() },
    }
  }

  // ---- the same line, recorded on a real call, for the hours when the daily budget of calls is used up
  async function recordedHelper(kind, run) {
    const said = await (await fetch('/demo/recorded.json')).json()
    await Promise.all(Object.keys(said).map(clip))
    Object.assign(WORDS, said)
    const warnings = []; let talking = Promise.resolve()
    const say = (name, warn) => { if (warn) { const e = { text: said[name] }; warnings.push(e); heard({ text: WORDS[name === 'help-2' ? 'scam-4' : 'scam-5'], last: true }); heard({ ...e, stop: true }) } talking = play(name, run, ctx.destination).done; caption(said[name], true) }
    return {
      live: false, warnings, refused: () => false, dropped: () => false,
      greeted: async () => { say('help-1'); await talking },
      quiet: () => talking,
      // just after the request, as on the recorded call (the scammer's last words run on under it)
      warned: async (n, max) => { if (kind !== 'scam') return null; await wait(max - 6700); if (run !== me) return null; say(`help-${n + 1}`, true); return warnings[n - 1] },
      close: () => {},
    }
  }

  function finish(state, who, name, note) {
    clearInterval(clock); helper?.close(); helper = null
    hide('answer', 'add', 'merge', 'readout', 'stop', 'sms')
    screen(state, who, name, el('who-time').textContent); caption(note)
    el('demo').hidden = false; el('demo').textContent = 'Let our scammer call again'
  }

  async function run(kind) {
    const mine = ++me, call = CALLS[kind], on = () => mine === me
    helper?.close(); helper = null; clearInterval(clock)
    ctx ??= new AudioContext(); await ctx.resume()
    speakers = ctx.createGain(); speakers.connect(ctx.destination); line = ctx.createMediaStreamDestination()
    hide('demo', 'party', 'sms', 'add', 'merge', 'readout', 'stop'); el('heard-log').replaceChildren(); el('heard').hidden = true; el('pitch').hidden = false; running = shown = ''
    screen('ringing', 'Incoming call', call.name, ''); caption('')
    await Promise.all(Object.keys(WORDS).filter((n) => n.startsWith(kind) || n.startsWith('you')).map(clip))

    const quiet = ring(); await press('answer'); quiet(); if (!on()) return
    hide('answer'); el('stop').hidden = false
    const t0 = Date.now(); clock = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); el('who-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }, 250)
    screen('talking', 'On the call')
    let added = false; const add = press('add').then(() => { added = true })
    await Promise.race([play(call.open, mine).done, add]); if (!on()) return
    while (!added) { await Promise.race([wait(3500), add]); if (!added && call.nag && on()) await Promise.race([play(call.nag, mine).done, add]); if (!on()) return }
    hide('add'); screen('adding', 'Calling +1 681 221 5154', 'Second Opinion')
    play('you-1', mine); await press('merge'); if (!on()) return
    hide('merge'); el('party').hidden = false; el('party').firstElementChild.textContent = call.name; el('party').firstElementChild.className = ''; el('us-state').textContent = 'joining'
    screen('joined', 'Two people are on this call', '')
    try { if (recordedOnly) throw new Error('recorded run asked for'); const ready = liveHelper(); if (call.bridge) await play(call.bridge, mine).done; helper = await ready } catch { helper = await recordedHelper(kind, mine) }
    if (!on()) { helper.close(); return }
    el('us-state').textContent = helper.live ? 'live, speaking' : 'recorded run'
    el('demo-note').firstChild.textContent = helper.live ? 'The scammer is a computer voice that follows a script. The helper is our real phone line. ' : 'The live line cannot take this call right now, so you hear a recorded run of it. '
    await helper.greeted(); if (!on()) return
    const noModel = () => { recordedOnly = true; finish('warned', 'It said so itself', 'It could not check this call', 'Its language model does not answer, or its share for today is used up. It says so instead of staying silent. Press the button to hear a recorded run.') }
    const cut = () => finish('warned', 'The connection broke', 'Our line dropped out of the call', 'The call to our real line broke off in the middle. Press the button to try again.')
    if (helper.refused()) return noModel()
    if (helper.dropped()) return cut()
    if (helper.live) el('us-state').textContent = 'live, listening'

    const warned = (w) => { screen('warned'); caption(w.text, true); speakers.gain.value = 0.35 }
    if (kind === 'honest') {
      await play('honest-2', mine).done; await wait(700); if (!on()) return
      await play('honest-3', mine).done; await wait(500); if (!on()) return
      await play('honest-4', mine).done; const w = await helper.warned(1, 2500); if (!on()) return
      if (w?.kind === 'notice') { warned(w); await helper.quiet(); return on() && noModel() }
      if (!w && helper.dropped()) return cut()
      return w ? finish('warned', 'A mistake', 'It interrupted an honest caller', 'This happens. We measure how often.') : finish('won', 'Call ended', 'It stayed quiet', 'A gate code is not a secret a thief can use, so it let the two of you talk.')
    }
    const ask = play('scam-4', mine)
    setTimeout(() => { if (!on()) return; el('sms').hidden = false; press('readout').then(() => { if (on()) { hide('readout'); play('you-2', mine) } }) }, ask.ms * 0.62)
    const first = await helper.warned(1, ask.ms + 6000); if (!on()) return
    if (first) warned(first)
    await helper.quiet(); speakers.gain.value = 1; if (!on()) return
    if (helper.warnings.some((w) => w.kind === 'notice')) return noModel()
    if (helper.dropped()) return cut()
    const count = helper.warnings.length, again = play('scam-5', mine)
    const second = await helper.warned(count + 1, again.ms + 6000); if (!on()) return
    if (second) warned(second)
    await helper.quiet(); speakers.gain.value = 1; if (!on()) return
    if (second?.kind === 'notice') return noModel()
    if (helper.dropped()) return cut()
    if (!first && !second) return finish('warned', 'A miss', 'It did not speak up', 'This happens. We measure how often.')
    await play('scam-6', mine).done; if (!on()) return
    el('party').firstElementChild.className = 'gone'
    finish('won', 'Call ended by the other side', 'Our scammer hung up first', `${first ? '' : 'It missed the first request and spoke up at the second. '}Our scammer follows a script. The warning does not. Your next step: call the number on the back of your card yourself.`)
  }

  const start = (kind) => run(kind).catch((e) => { console.error(e); finish('idle', 'Sorry', 'The demo did not start', 'Please press the button again, or call the number.') })
  el('demo').addEventListener('click', () => start('scam'))
  el('honest').addEventListener('click', () => { el('handset').scrollIntoView({ block: 'center' }); start('honest') })
  el('stop').addEventListener('click', () => { me++; finish('idle', 'Call ended', 'You hung up', 'That is always the right thing to do.') })
  // For pictures and tests: ?show=warned puts the handset into the decisive moment without any sound.
  if (new URLSearchParams(location.search).get('show') === 'warned') {
    hide('demo'); screen('warned', 'Two people are on this call', '', '0:41'); el('sms').hidden = false; el('party').hidden = false; el('us-state').textContent = 'live, speaking'
    caption('Stop. Do not read out that code. No honest company asks for it on a call. I am asking the caller to end this call.', true); el('stop').hidden = false
  }
})()
