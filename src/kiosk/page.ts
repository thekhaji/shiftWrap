// The branch tablet page: one self-contained HTML document (no build step, no outside files).
// Steps: type the 4-digit code -> the person's name with Check in / Check out / Cancel -> front camera -> photo -> done.

export interface KioskPageConfig {
    branch: string;
    base: string;                                   // "/k/<token>": where the page sends its requests
    texts: Record<string, Record<string, string>>;  // lang -> kiosk.* key -> text
    langs: { code: string; name: string }[];
}

export function kioskPage(config: KioskPageConfig): string {
    // JSON inside <script>: "<" escaped so nothing in a branch name can close the tag
    const json = JSON.stringify(config).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="uz">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<meta name="robots" content="noindex">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#0f2a3a">
<title>ShiftWrap</title>
<style>
  :root { --ink:#0f2a3a; --muted:#5b7080; --bg:#eef4f7; --card:#fff; --in:#12a150; --out:#e0602b; --err:#c62828; --line:#d6e1e8; }
  * { box-sizing:border-box; -webkit-tap-highlight-color:transparent; }
  html, body { margin:0; height:100%; background:var(--bg); color:var(--ink);
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans KR", sans-serif; user-select:none; -webkit-user-select:none; }
  body { display:flex; flex-direction:column; overflow:hidden; }
  header { display:flex; align-items:center; justify-content:space-between; padding:14px 22px; background:var(--ink); color:#fff; }
  header .branch { font-size:20px; font-weight:600; }
  header .clock { font-size:28px; font-variant-numeric:tabular-nums; font-weight:600; }
  main { flex:1; display:flex; align-items:center; justify-content:center; padding:20px; }
  .screen { display:none; width:100%; max-width:560px; text-align:center; }
  .screen.on { display:block; }
  h1 { font-size:30px; margin:0 0 8px; }
  .sub { color:var(--muted); font-size:19px; margin:0 0 22px; min-height:24px; }
  .dots { display:flex; justify-content:center; gap:18px; margin:4px 0 14px; }
  .dot { width:22px; height:22px; border-radius:50%; border:3px solid var(--ink); }
  .dot.full { background:var(--ink); }
  .msg { min-height:26px; font-size:18px; color:var(--err); margin-bottom:10px; }
  .pad { display:grid; grid-template-columns:repeat(3, 1fr); gap:14px; max-width:420px; margin:0 auto; }
  .pad button { height:84px; font-size:34px; font-weight:600; border:1px solid var(--line); border-radius:18px; background:var(--card); color:var(--ink); }
  .pad button:active { background:#dbe7ee; }
  .pad .small { font-size:18px; font-weight:500; color:var(--muted); }
  .actions { display:flex; flex-direction:column; gap:14px; max-width:440px; margin:0 auto; }
  .btn { height:84px; border:0; border-radius:18px; font-size:28px; font-weight:700; color:#fff; }
  .btn.in { background:var(--in); } .btn.out { background:var(--out); }
  .btn:disabled { background:#c9d4db; color:#f4f7f9; }
  .btn.ghost { background:transparent; color:var(--muted); border:2px solid var(--line); font-size:22px; height:64px; font-weight:600; }
  .cam { position:relative; width:100%; max-width:520px; aspect-ratio:4/3; margin:0 auto 16px; border-radius:22px; overflow:hidden; background:#000; }
  .cam video, .cam img { width:100%; height:100%; object-fit:cover; transform:scaleX(-1); display:block; }
  .shutter { width:96px; height:96px; border-radius:50%; border:6px solid #fff; box-shadow:0 0 0 4px var(--ink); background:var(--ink); color:#fff; font-size:15px; font-weight:700; }
  .row { display:flex; align-items:center; justify-content:center; gap:22px; }
  .done-icon { font-size:84px; line-height:1; margin-bottom:14px; }
  .langs { display:flex; justify-content:center; gap:10px; margin-top:24px; flex-wrap:wrap; }
  .langs button { border:1px solid var(--line); background:var(--card); border-radius:999px; padding:9px 16px; font-size:16px; color:var(--ink); }
  .langs button.on { background:var(--ink); color:#fff; border-color:var(--ink); }
  .shake { animation:shake .35s; }
  @keyframes shake { 0%,100%{transform:translateX(0)} 25%{transform:translateX(-10px)} 75%{transform:translateX(10px)} }
</style>
</head>
<body>
<header><span class="branch" id="branch"></span><span class="clock" id="clock"></span></header>
<main>
  <section class="screen on" id="s-pad">
    <h1 data-t="enterCode"></h1>
    <div class="dots" id="dots"></div>
    <div class="msg" id="pad-msg"></div>
    <div class="pad" id="pad"></div>
    <div class="langs" id="langs"></div>
  </section>

  <section class="screen" id="s-who">
    <h1 id="who-name"></h1>
    <p class="sub" id="who-state"></p>
    <div class="actions" id="who-actions"></div>
  </section>

  <section class="screen" id="s-cam">
    <p class="sub" data-t="lookHere"></p>
    <div class="cam"><video id="video" autoplay playsinline muted></video><img id="still" alt="" hidden></div>
    <div class="msg" id="cam-msg"></div>
    <div class="row">
      <button class="btn ghost" id="cam-cancel" style="width:180px" data-t="cancel"></button>
      <button class="shutter" id="shutter" data-t="takePhoto"></button>
    </div>
  </section>

  <section class="screen" id="s-done">
    <div class="done-icon" id="done-icon">✅</div>
    <h1 id="done-text"></h1>
  </section>
</main>
<script>
(function () {
  var C = ${json};
  var TABLET_LANG_KEY = 'shiftwrap.kiosk.lang';
  var IDLE_MS = 30000, DONE_MS = 5000;

  var tabletLang = localStorage.getItem(TABLET_LANG_KEY) || 'uz';
  if (!C.texts[tabletLang]) tabletLang = 'uz';
  var lang = tabletLang;                  // the person's language while they use it
  var code = '', person = null, stream = null, idleTimer = null, busy = false;

  var $ = function (id) { return document.getElementById(id); };
  function t(key, params) {
    var s = (C.texts[lang] || C.texts.uz)['kiosk.' + key] || key;
    return s.replace(/\\{(\\w+)\\}/g, function (_, k) { return params && params[k] != null ? params[k] : ''; });
  }
  function applyTexts() {
    document.documentElement.lang = lang;
    var nodes = document.querySelectorAll('[data-t]');
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute('data-t'));
  }
  function show(id) {
    var screens = document.querySelectorAll('.screen');
    for (var i = 0; i < screens.length; i++) screens[i].classList.toggle('on', screens[i].id === id);
  }
  function idle(ms) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(reset, ms || IDLE_MS);
  }

  // ---- step 1: the code ----
  function renderDots() {
    var html = '';
    for (var i = 0; i < 4; i++) html += '<span class="dot' + (i < code.length ? ' full' : '') + '"></span>';
    $('dots').innerHTML = html;
  }
  function buildPad() {
    var keys = ['1','2','3','4','5','6','7','8','9','clear','0','back'];
    $('pad').innerHTML = '';
    keys.forEach(function (k) {
      var b = document.createElement('button');
      if (k === 'clear') { b.className = 'small'; b.setAttribute('data-t', 'clear'); }
      else if (k === 'back') { b.textContent = '⌫'; }
      else b.textContent = k;
      b.addEventListener('click', function () { press(k); });
      $('pad').appendChild(b);
    });
  }
  function buildLangs() {
    $('langs').innerHTML = '';
    C.langs.forEach(function (l) {
      var b = document.createElement('button');
      b.textContent = l.name;
      if (l.code === tabletLang) b.className = 'on';
      b.addEventListener('click', function () {
        tabletLang = lang = l.code;
        localStorage.setItem(TABLET_LANG_KEY, l.code);
        buildLangs(); applyTexts();
      });
      $('langs').appendChild(b);
    });
  }
  function press(k) {
    if (busy) return;
    $('pad-msg').textContent = '';
    if (k === 'clear') code = '';
    else if (k === 'back') code = code.slice(0, -1);
    else if (code.length < 4) code += k;
    renderDots();
    if (code.length === 4) lookUp();
  }
  function padError(text) {
    $('pad-msg').textContent = text;
    var dots = $('dots');
    dots.classList.remove('shake'); void dots.offsetWidth; dots.classList.add('shake');
    code = ''; renderDots();
  }

  function api(path, body) {
    return fetch(C.base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store',
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) { data.status = res.status; return data; });
    });
  }
  function failure(data) {
    if (data.message) return data.message;
    return t(data.error === 'tooMany' ? 'tooMany' : data.error === 'notFound' ? 'notFound' : data.error === 'changed' ? 'changed' : data.error === 'wrongCode' ? 'wrongCode' : 'error');
  }

  function lookUp() {
    busy = true;
    api('/who', { code: code }).then(function (data) {
      busy = false;
      if (data.status !== 200) { padError(failure(data)); return; }
      person = data;
      lang = C.texts[data.lang] ? data.lang : tabletLang;
      applyTexts();
      showWho();
    }).catch(function () { busy = false; padError(t('offline')); });
  }

  // ---- step 2: the name, and the action that fits ----
  function showWho() {
    $('who-name').textContent = t('hello', { name: person.name });
    $('who-state').textContent = person.open ? t('isIn', { time: person.since }) : t('isOut');
    var box = $('who-actions');
    box.innerHTML = '';
    var first = person.open ? 'out' : 'in';
    [first, first === 'in' ? 'out' : 'in'].forEach(function (action) {
      var b = document.createElement('button');
      b.className = 'btn ' + action;
      b.textContent = t(action === 'in' ? 'checkIn' : 'checkOut');
      b.disabled = action !== first;   // the other one is shown, but only the one that fits can be pressed
      b.addEventListener('click', function () { openCamera(action); });
      box.appendChild(b);
    });
    var cancel = document.createElement('button');
    cancel.className = 'btn ghost';
    cancel.textContent = t('cancel');
    cancel.addEventListener('click', reset);
    box.appendChild(cancel);
    show('s-who');
    idle();
  }

  // ---- step 3: the photo ----
  var chosen = null;
  function openCamera(action) {
    chosen = action;
    $('cam-msg').textContent = '';
    $('still').hidden = true; $('video').hidden = false;
    $('shutter').disabled = false;
    show('s-cam');
    idle();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $('cam-msg').textContent = t('noCamera'); return; }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 720 } }, audio: false })
      .then(function (s) { stream = s; $('video').srcObject = s; })
      .catch(function () { $('cam-msg').textContent = t('noCamera'); });
  }
  function stopCamera() {
    if (stream) stream.getTracks().forEach(function (tr) { tr.stop(); });
    stream = null; $('video').srcObject = null;
  }
  function capture() {
    var video = $('video');
    if (!stream || !video.videoWidth || busy) return;
    var w = 640, h = Math.round(640 * video.videoHeight / video.videoWidth);
    var canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(video, 0, 0, w, h);
    var dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    $('still').src = dataUrl; $('still').hidden = false; video.hidden = true;
    stopCamera();
    busy = true;
    $('shutter').disabled = true;
    $('cam-msg').style.color = 'var(--muted)';
    $('cam-msg').textContent = t('saving');
    api('/punch', { code: code, action: chosen, photo: dataUrl.split(',')[1] }).then(function (data) {
      busy = false;
      $('cam-msg').style.color = '';
      if (data.status !== 200) {
        if (data.error === 'changed' || data.error === 'wrongCode' || data.error === 'notFound' || data.error === 'tooMany') { reset(); padError(failure(data)); return; }
        $('cam-msg').textContent = failure(data);
        $('shutter').disabled = false;
        openCamera(chosen);
        $('cam-msg').textContent = failure(data);
        return;
      }
      $('done-icon').textContent = data.action === 'in' ? '✅' : '👋';
      $('done-text').textContent = t(data.action === 'in' ? 'doneIn' : 'doneOut', { name: data.name, time: data.time });
      show('s-done');
      idle(DONE_MS);
    }).catch(function () {
      busy = false;
      $('cam-msg').style.color = '';
      $('shutter').disabled = false;
      openCamera(chosen);
      $('cam-msg').textContent = t('offline');
    });
  }

  function reset() {
    clearTimeout(idleTimer);
    stopCamera();
    busy = false; code = ''; person = null; chosen = null;
    lang = tabletLang;
    applyTexts(); renderDots();
    $('pad-msg').textContent = '';
    show('s-pad');
  }

  // keep the screen on while the page is open
  var lock = null;
  function keepAwake() {
    if (!('wakeLock' in navigator) || lock) return;
    navigator.wakeLock.request('screen').then(function (l) { lock = l; l.addEventListener('release', function () { lock = null; }); }).catch(function () {});
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') keepAwake(); else reset(); });
  document.addEventListener('click', keepAwake);

  function tick() {
    var d = new Date();
    $('clock').textContent = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }
  setInterval(tick, 10000); tick();

  $('branch').textContent = C.branch;
  $('shutter').addEventListener('click', capture);
  $('cam-cancel').addEventListener('click', reset);
  buildPad(); buildLangs(); applyTexts(); renderDots();
})();
</script>
</body>
</html>`;
}

// shown for a link that no longer works
export function kioskGonePage(text: string): string {
    const safe = text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>ShiftWrap</title></head>
<body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#eef4f7;color:#0f2a3a;text-align:center;padding:24px">
<p style="font-size:22px;max-width:520px">${safe}</p></body></html>`;
}
