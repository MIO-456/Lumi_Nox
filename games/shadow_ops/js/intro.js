/* ============================================================
   开局仪式：三个档案袋飞入 → 抽一份 → 任务卡 → MISSION START
   纯视觉层，不参与任何判定；URL 加 ?nointro 可跳过
   ============================================================ */
(function () {
  'use strict';

  var busy = false;         // 动画进行中：true
  var fast = false;         // 用户点了跳过：还没播完的阶段一律加速
  var root = null, decksWrap = null, decks = [], tipEl = null, cardEl = null;
  var px = null, rafId = 0, autoTimer = 0, picker = null;

  var CSS = [
    '#mi-root{position:fixed;inset:0;z-index:200;overflow:hidden;opacity:1;transition:opacity .5s ease;',
    '  background:radial-gradient(circle at 50% 44%,rgba(24,44,64,.95) 0%,rgba(6,9,14,.985) 64%);',
    '  font-family:"Consolas","Courier New",monospace;color:#cfe0ee}',
    '#mi-root.mi-out{opacity:0}',
    '#mi-px{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}',
    '#mi-decks{position:absolute;left:50%;top:50%;width:0;height:0}',
    '.mi-doss{position:absolute;left:-84px;top:-60px;width:168px;height:120px;border-radius:4px;cursor:pointer;',
    '  background:linear-gradient(158deg,#cdba90 0%,#b09e78 55%,#8e8060 100%);border:2px solid #6a5e44;',
    '  box-shadow:0 20px 42px rgba(0,0,0,.62),inset 0 1px 0 rgba(255,255,255,.28),inset 0 -8px 18px rgba(0,0,0,.2);',
    '  will-change:transform,opacity;animation:mi-bob 3.2s ease-in-out infinite}',
    '.mi-doss:after{content:"";position:absolute;inset:0;border-radius:2px;pointer-events:none;',
    '  background:repeating-linear-gradient(135deg,rgba(0,0,0,.055) 0 6px,rgba(255,255,255,.05) 6px 12px)}',
    '.mi-doss .flap{position:absolute;left:-2px;right:-2px;top:-2px;height:54px;z-index:2;',
    '  background:linear-gradient(160deg,#e6d6ab,#b8a67e);transform-origin:top center;',
    '  clip-path:polygon(0 0,100% 0,100% 26%,50% 100%,0 26%);box-shadow:0 3px 7px rgba(0,0,0,.28)}',
    '.mi-doss .seal{position:absolute;left:50%;top:40px;width:24px;height:24px;margin-left:-12px;border-radius:50%;z-index:3;',
    '  background:radial-gradient(circle at 35% 30%,#d9524a,#8e2a20);box-shadow:0 0 0 2px rgba(0,0,0,.18),0 3px 6px rgba(0,0,0,.3)}',
    '.mi-doss .lbl{position:absolute;left:9px;bottom:30px;font-size:8px;letter-spacing:2px;color:#5d4d2f;opacity:.75}',
    '.mi-doss .no{position:absolute;right:9px;bottom:8px;font-size:11px;letter-spacing:1px;color:#4a3d24;font-weight:bold}',
    '.mi-doss .mi-pick{position:absolute;left:0;right:0;bottom:-26px;text-align:center;font-size:10px;',
    '  letter-spacing:2px;color:#9fe4ff;opacity:0;transition:opacity .25s}',
    '.mi-doss:hover .mi-pick{opacity:1}',
    '@keyframes mi-bob{0%,100%{top:-60px}50%{top:-66px}}',
    '#mi-tip{position:absolute;left:50%;bottom:15%;transform:translateX(-50%);font-size:13px;letter-spacing:3px;',
    '  color:#7ba3c0;opacity:0;transition:opacity .5s;text-align:center;white-space:nowrap}',
    '#mi-tip.on{opacity:1;animation:mi-tipP 1.9s ease-in-out infinite}',
    '@keyframes mi-tipP{0%,100%{opacity:.5}50%{opacity:1}}',
    '#mi-card{position:absolute;left:50%;top:50%;transform:translate(-50%,-41%) scale(.93);width:min(430px,86vw);',
    '  padding:22px 24px 18px;text-align:center;opacity:0;pointer-events:none;transition:opacity .4s ease,transform .5s ease;',
    '  background:linear-gradient(165deg,rgba(13,24,34,.975),rgba(8,13,19,.985));border:2px solid #2d6b9d;',
    '  box-shadow:0 0 0 1px rgba(78,168,255,.18),0 24px 70px rgba(0,0,0,.72),inset 0 0 40px rgba(78,168,255,.14)}',
    '#mi-card.on{opacity:1;transform:translate(-50%,-50%) scale(1)}',
    '#mi-card .tag{font-size:10px;letter-spacing:3px;color:#4ea8ff;opacity:.9}',
    '#mi-card h2{margin:10px 0 8px;font-size:21px;letter-spacing:3px;font-weight:normal;color:#9fe4ff;',
    '  text-shadow:0 0 18px rgba(78,168,255,.55)}',
    '#mi-card p{margin:0;font-size:13px;line-height:1.8;color:#8fa6bb}',
    '#mi-card .meta{margin-top:14px;padding-top:10px;border-top:1px solid #1d3345;font-size:11px;',
    '  letter-spacing:1px;color:#5b7085;display:flex;justify-content:space-between}'
  ].join('\n');

  function injectCSS() {
    if (document.getElementById('mi-style')) return;
    var st = document.createElement('style');
    st.id = 'mi-style';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function wait(ms) {
    return new Promise(function (r) {
      setTimeout(r, fast ? Math.min(110, Math.max(40, ms * 0.18)) : ms);
    });
  }
  function anim(el, frames, dur, easing) {
    return new Promise(function (r) {
      try {
        var a = el.animate(frames, { duration: dur, easing: easing || 'ease', fill: 'both' });
        a.onfinish = function () { r(); };
      } catch (e) { /* 老浏览器没有 WAAPI 就直接跳过 */ }
      setTimeout(r, dur + 220);
    });
  }

  /* ---------------- 任务卡内容 ---------------- */
  function cardHtml(mi) {
    var title = (mi && mi.title) ? mi.title : '撤离';
    var brief = (mi && mi.brief) ? mi.brief : '情报不足，直接找到撤离点撤出去';
    var n = (mi && mi.tasks) ? mi.tasks.length : 0;
    var code = 'NO. ' + (Math.floor(Math.random() * 90) + 10) + '-' + (Math.floor(Math.random() * 900) + 100);
    return '<div class="tag">TASK FILE · 已解密</div>' +
           '<h2>' + esc(title) + '</h2>' +
           '<p>' + esc(brief) + '</p>' +
           '<div class="meta"><span>目标 ' + n + ' 项</span><span>' + code + '</span></div>';
  }

  /* ---------------- MISSION START 粒子 ---------------- */
  function particleTitle() {
    return new Promise(function (done) {
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      var w = Math.max(320, window.innerWidth | 0);
      var h = Math.max(240, window.innerHeight | 0);
      px.width = Math.floor(w * dpr);
      px.height = Math.floor(h * dpr);
      var ctx = px.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      var txt = 'MISSION START';
      var oc = document.createElement('canvas');
      var octx = oc.getContext('2d');
      function font(s) { return 'bold ' + s + 'px "Consolas","Courier New",monospace'; }
      var fs = Math.min(112, Math.max(30, Math.floor(w / 9)));
      octx.font = font(fs);
      while (fs > 20 && octx.measureText(txt).width > w * 0.82) {
        fs -= 3;
        octx.font = font(fs);
      }
      var tw = Math.ceil(octx.measureText(txt).width) + 8;
      var th = Math.ceil(fs * 1.5);
      oc.width = tw; oc.height = th;
      octx.font = font(fs);
      octx.fillStyle = '#fff';
      octx.textBaseline = 'middle';
      octx.fillText(txt, 4, th / 2);

      var img = octx.getImageData(0, 0, tw, th).data;
      var step = tw > 780 ? 4 : 3;
      var xs = [], ys = [];
      for (var yy = 0; yy < th; yy += step) {
        for (var xx = 0; xx < tw; xx += step) {
          if (img[(yy * tw + xx) * 4 + 3] > 130) { xs.push(xx); ys.push(yy); }
        }
      }
      var ox = (w - tw) / 2, oy = (h - th) / 2;
      var n = xs.length;
      var stride = Math.max(1, Math.ceil(n / 1500));
      var P = [];
      for (var i = 0; i < n; i += stride) {
        var ang = rnd(0, Math.PI * 2), rad = rnd(150, 640);
        P.push({
          x: w / 2 + Math.cos(ang) * rad * 1.3,
          y: h / 2 + Math.sin(ang) * rad * 0.8,
          tx: ox + xs[i], ty: oy + ys[i],
          d: rnd(0, 320),
          sz: rnd(1.1, 2.5),
          ph: rnd(0, 6.28),
          cy: Math.random() < 0.34
        });
      }

      var TOTAL = 2600;
      var t0 = performance.now();
      function draw(now) {
        var t = now - t0;
        ctx.clearRect(0, 0, w, h);
        ctx.globalCompositeOperation = 'lighter';

        var pulse = 0.5 + 0.5 * Math.sin(t * 0.005);
        var g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.46);
        g.addColorStop(0, 'rgba(60,150,255,' + (0.1 + 0.07 * pulse).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        for (var k2 = 0; k2 < P.length; k2++) {
          var p = P[k2];
          var k = (t - p.d - 200) / 620;
          if (k < 0) k = 0; else if (k > 1) k = 1;
          var e = 1 - Math.pow(1 - k, 3);
          var jx = 0, jy = 0;
          if (k >= 1) { jx = Math.sin(t * 0.006 + p.ph) * 1.1; jy = Math.cos(t * 0.0075 + p.ph) * 1.1; }
          var fade = t < 1950 ? 1 : Math.max(0, 1 - (t - 1950) / 600);
          var rise = t < 1950 ? 0 : (t - 1950) * 0.055;
          var qx = p.x + (p.tx - p.x) * e + jx;
          var qy = p.y + (p.ty - p.y) * e + jy - rise;
          var a = (0.22 + 0.78 * k) * fade * (0.72 + 0.28 * Math.sin(t * 0.012 + p.ph));
          var col = p.cy ? '120,240,255' : '78,170,255';
          ctx.fillStyle = 'rgba(' + col + ',' + (a * 0.3).toFixed(3) + ')';
          ctx.fillRect(qx - p.sz, qy - p.sz, p.sz * 3, p.sz * 3);
          ctx.fillStyle = 'rgba(' + col + ',' + a.toFixed(3) + ')';
          ctx.fillRect(qx, qy, p.sz, p.sz);
        }
        ctx.globalCompositeOperation = 'source-over';

        if (t > TOTAL || (fast && t > 420)) {
          ctx.clearRect(0, 0, w, h);
          done();
          return;
        }
        rafId = requestAnimationFrame(draw);
      }
      rafId = requestAnimationFrame(draw);
    });
  }

  /* ---------------- 等待玩家抽一份 ---------------- */
  function pickDeck() {
    return new Promise(function (resolve) {
      var settled = false;
      function fire(i) {
        if (settled) return;
        settled = true;
        picker = null;
        clearTimeout(autoTimer);
        tipEl.textContent = '档案解密中…';
        setTimeout(function () { tipEl.classList.remove('on'); }, 260);
        resolve(i);
      }
      picker = fire;
      for (var i = 0; i < decks.length; i++) {
        (function (i) {
          decks[i].addEventListener('click', function (ev) {
            ev.stopPropagation();
            fire(i);
          });
        })(i);
      }
      root.addEventListener('click', function (ev) {
        if (ev.target === root || ev.target === px) fire(Math.floor(Math.random() * 3));
      });
      autoTimer = setTimeout(function () { fire(Math.floor(Math.random() * 3)); }, 8000);
    });
  }

  /* ---------------- 主流程 ---------------- */
  async function play(mission) {
    if (busy || !document.body) return;
    busy = true;
    fast = false;
    injectCSS();

    root = document.createElement('div');
    root.id = 'mi-root';
    px = document.createElement('canvas');
    px.id = 'mi-px';
    decksWrap = document.createElement('div');
    decksWrap.id = 'mi-decks';
    tipEl = document.createElement('div');
    tipEl.id = 'mi-tip';
    tipEl.textContent = '点击任意档案袋 · 抽取本次任务';
    cardEl = document.createElement('div');
    cardEl.id = 'mi-card';
    cardEl.innerHTML = cardHtml(mission);

    root.appendChild(px);
    root.appendChild(decksWrap);
    root.appendChild(tipEl);
    root.appendChild(cardEl);
    document.body.appendChild(root);
    root.style.opacity = '0';
    requestAnimationFrame(function () { root.style.opacity = '1'; });

    /* 抽取之后的点击 = 加速 */
    root.addEventListener('click', function () { if (!picker) fast = true; });

    decks = [];
    for (var i = 0; i < 3; i++) {
      var d = document.createElement('div');
      d.className = 'mi-doss';
      d.innerHTML = '<div class="flap"></div><div class="seal"></div>' +
        '<div class="lbl">TOP SECRET</div>' +
        '<div class="no">NO. ' + (100 + Math.floor(Math.random() * 899)) + '</div>' +
        '<div class="mi-pick">抽这份</div>';
      decksWrap.appendChild(d);
      decks.push(d);
    }

    /* 窄屏按比例缩小，免得三份档案飞出屏幕 */
    var K = Math.min(1, Math.max(0.5, (window.innerWidth - 36) / 620));
    var DW = 168 * K, DH = 120 * K;
    var src = [
      { x: -1.95, y: 0.62, r: -22, d: 0 },
      { x: 0.00, y: -1.85, r: 9, d: 110 },
      { x: 1.95, y: 0.62, r: 18, d: 220 }
    ];
    var rest = [
      { x: -1.26, y: 0.02, r: -6 },
      { x: 0.00, y: -0.03, r: 0 },
      { x: 1.26, y: 0.02, r: 6 }
    ];
    for (var j = 0; j < 3; j++) {
      (function (j) {
        var s = src[j];
        decks[j].animate([
          { transform: 'translate(' + (s.x * DW) + 'px,' + (s.y * DH) + 'px) rotate(' + s.r + 'deg) scale(' + (0.86 * K).toFixed(3) + ')', opacity: 0 },
          { transform: 'translate(' + (s.x * DW * 0.28) + 'px,' + (s.y * DH * 0.2) + 'px) rotate(' + (s.r * 0.35) + 'deg) scale(' + (1.05 * K).toFixed(3) + ')', opacity: 1, offset: 0.66 },
          { transform: 'translate(' + (rest[j].x * DW) + 'px,' + (rest[j].y * DH) + 'px) rotate(' + rest[j].r + 'deg) scale(' + K.toFixed(3) + ')', opacity: 1 }
        ], { duration: 840, delay: s.d, easing: 'cubic-bezier(.16,.86,.24,1)', fill: 'both' });
      })(j);
    }

    await wait(980);
    tipEl.classList.add('on');

    var picked = await pickDeck();

    /* 没被抽到的两份直接飞走 */
    for (var m = 0; m < 3; m++) {
      if (m === picked) continue;
      decks[m].style.pointerEvents = 'none';
      decks[m].animate([
        { transform: 'translate(' + (rest[m].x * DW) + 'px,' + (rest[m].y * DH) + 'px) rotate(' + rest[m].r + 'deg) scale(' + K.toFixed(3) + ')' },
        { transform: 'translate(' + (rest[m].x * DW * 2.6) + 'px,' + (rest[m].y * DH * 2.6 + 300 * K) + 'px) rotate(' + (rest[m].r * 4) + 'deg) scale(' + (K * 0.9).toFixed(3) + ')', opacity: 0 }
      ], { duration: 480, easing: 'cubic-bezier(.4,0,.7,1)', fill: 'both' });
    }

    var sel = decks[picked];
    sel.style.pointerEvents = 'none';
    await anim(sel, [
      { transform: 'translate(' + (rest[picked].x * DW) + 'px,' + (rest[picked].y * DH) + 'px) rotate(' + rest[picked].r + 'deg) scale(' + K.toFixed(3) + ')' },
      { transform: 'translate(0,0) rotate(0) scale(' + (1.72 * K).toFixed(3) + ')' }
    ], 380, 'cubic-bezier(.3,.9,.3,1)');

    /* 拆封 + 任务卡升起 */
    var flap = sel.querySelector('.flap');
    if (flap) {
      flap.animate([
        { transform: 'perspective(700px) rotateX(0deg)', opacity: 1 },
        { transform: 'perspective(700px) rotateX(-92deg)', opacity: 1, offset: 0.55 },
        { transform: 'perspective(700px) rotateX(-168deg) translateY(-16px)', opacity: 0 }
      ], { duration: 520, easing: 'cubic-bezier(.32,0,.4,1)', fill: 'both' });
    }
    await wait(260);
    cardEl.classList.add('on');
    sel.animate([
      { opacity: 1, transform: 'translate(0,0) rotate(0) scale(' + (1.72 * K).toFixed(3) + ')' },
      { opacity: 0, transform: 'translate(0,54px) rotate(0) scale(' + (1.3 * K).toFixed(3) + ')' }
    ], { duration: 820, delay: 420, easing: 'ease-in', fill: 'both' });

    await wait(2200);            // 读文案的时间（点一下能跳）

    /* 档案退场 */
    cardEl.classList.remove('on');
    cardEl.style.transform = 'translate(-50%,-58%) scale(.97)';
    await wait(420);
    if (decksWrap) decksWrap.style.display = 'none';

    await particleTitle();

    root.classList.add('mi-out');
    await wait(520);
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = null;
    decks = [];
    busy = false;
  }

  window.MissionIntro = {
    play: function (mission) {
      play(mission).catch(function (e) {
        console.error('[intro]', e);
        busy = false;
        if (root && root.parentNode) root.parentNode.removeChild(root);
        root = null;
      });
    },
    blocking: function () { return busy; }
  };
})();
