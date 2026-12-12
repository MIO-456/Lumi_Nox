/* ============================================================
   联机端主逻辑 v0.5
   房主持有权威状态 → 客户端只发意图 → 房主校验后广播
   渲染：墙 / 门 / 家具 / 视野遮挡 / 记忆迷雾
   v0.5：警戒值分四档（常态/戒备/增援/猎杀）；敌人扑空后原地搜索；增援系统
   ============================================================ */
(function () {
  'use strict';

  var el = function (id) { return document.getElementById(id); };

  var AP_MAX = 3;
  var DOOR_AP = 0;        // 开关门是一次独立动作，但不花 AP（AP 只有 3 点，留给后面的任务）
  var DOOR_AP_TXT = DOOR_AP > 0 ? '（-' + DOOR_AP + ' AP）' : '';   // 日志用：0 的时候干脆不出现 AP 字样
  var DOOR_AP_BTN = DOOR_AP > 0 ? '（' + DOOR_AP + ' AP）' : '';    // 按钮/提示用
  var VIEW = 7;          // 视线收紧后给的补偿：特工的情报优势
  var ALERT_MAX = 10;
  var CALM_TURNS = 2;    // 连着这么多回合没人惊动，警戒才往下退一格

  /* 任务动作：搜索 / 破译都是独立动作，跟开门一样一回合只管一次 */
  var SEARCH_AP = 1;     // 搜一次（翻一层抽屉）花 1 AP
  var HACK_AP = 1;       // 接入终端一次花 1 AP
  var HACK_NEED = 3;     // 终端要破译 3 段
  var PLANT_AP = 1;      // 安一次炸药 1 AP
  var DOC_NEED = { desk: 1, table: 1, cabinet: 2 };   // 值 = 要搜几次才翻到底
  var HACK_TYPES = { rack: 1, server: 1 };             // 机柜 / 服务器能当终端
  var N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  var LOOT_AP = 1;       // 翻一件家具 1 AP（跟搜抽屉一个规矩：一回合只翻一下）
  /* 木箱/抽屉里摸出来的子弹口径：常见口径给得多，狙击弹是稀罕物 */
  var LOOT_AMMO_POOL = [
    { cal: '9mm', w: 26 }, { cal: '45', w: 22 }, { cal: '556', w: 18 },
    { cal: '762', w: 12 }, { cal: '12g', w: 8 }, { cal: '357', w: 8 }, { cal: '338', w: 6 }
  ];
  /* 警戒分档：数字往上爬的时候，敌人也得跟着变脸 */
  var ALERT_TIERS = [
    { at: 0, name: '常态', color: '#5b7085', view: 0, desc: '没人注意到你' },
    { at: 3, name: '戒备', color: '#ffb347', view: 1, desc: '敌人视野 +1，会扑向你消失的位置' },
    { at: 5, name: '增援', color: '#ff8a4b', view: 1, desc: '每两回合有人从地图另一头摸进来' },
    { at: 8, name: '猎杀', color: '#ff5d5d', view: 2, desc: '视野 +2，全场围剿（不会直接判负）' }
  ];
  var REINFORCE_CAP = 12;   // 增援上限，别把地图塞爆
  var T = SOP.T;

  var me = { name: '', cls: null };
  var roomCode = null;
  var isHost = false;
  var mapObj = null;
  var mapSeed = -1;
  var state = null;
  var helloTimer = null;
  var previewPath = null;
  var toastTimer = null;
  var lastEventSeq = 0;
  var uiTier = -1;          // 上一次画出来的警戒档位，涨档时给个提示
  var remember = {};        // 客户端本地记忆：走过的/看过的格子
  var hover = { x: -1, y: -1 };
  var frame = 0;

  /* 开火表现：弹道 / 枪口火光 / 命中火花 / 屏幕轻震。
     纯视觉，不参与任何判定；状态里只留一份 fxLog 给客端回放。 */
  var FX_FLY_MS = 210;      // 子弹从枪口飞到目标要多久（太短就只剩一闪）
  var FX_KEEP_MS = 140;     // 到点之后那截余线再拖多久
  var FX_HIT_MS = 300;      // 命中火花活多久
  var FX_LOG_MAX = 24;      // 一回合最多记几发进状态（再多也播不完）
  var fxShots = [];         // 正在飞的
  var fxHits = [];          // 刚砸出来的火花
  var fxBursts = [];        // 手雷/闪光炸开的那一圈
  var FX_BURST_MS = 620;
  var fxSeq = 0;
  var fxSeen = 0;           // 客端：已经播到哪一发
  var shake = { t0: -1e9, mag: 0, dur: 240 };
  var fxLastNow = 0;
  var fxLastShk = { x: 0, y: 0 };

  var canvas = el('board');
  var ctx = canvas.getContext('2d');

  /* 视口：地图比屏幕大，镜头跟着特工走 */
  var VW = 640, VH = 560;   // 16 x 14 格，正好是视野大小，黑边最少
  canvas.width = VW;
  canvas.height = VH;

  var cam = { x: 0, y: 0, ready: false };
  var disp = {};            // 每个单位的"显示位置"，用来做连续移动动画

  /* 让整张棋盘直接躺进视口：按"舞台剩下的高度"定尺寸，宽度按 640:560 跟着走
     —— 高度不够时缩的是棋盘本身，不是让页面长出滚动条 */
  var BOARD_ASPECT = VW / VH;
  var BORDER = 4;           // #boardwrap 两边各 2px 边框

  function fitBoard() {
    var room = el('room');
    if (!room || room.style.display !== 'flex') return;
    var stage = el('stage'), wrap = el('boardwrap'), side = el('side');
    if (!stage || !wrap || !side) return;

    // 窄屏交给 CSS 竖排，这里只把内联尺寸清掉
    if (window.innerWidth <= 760) {
      wrap.style.width = ''; wrap.style.height = '';
      wrap.removeAttribute('data-fit');
      return;
    }

    var availH = stage.clientHeight, availW = stage.clientWidth;
    if (availH < 80 || availW < 120) return;

    var maxW = Math.max(160, availW - side.offsetWidth - 10 - BORDER);
    var h = availH - BORDER, w = h * BOARD_ASPECT;
    if (w > maxW) { w = maxW; h = w / BOARD_ASPECT; }

    w = Math.floor(w) + BORDER;
    h = Math.floor(h) + BORDER;
    if (wrap.getAttribute('data-fit') === w + 'x' + h) return;
    wrap.setAttribute('data-fit', w + 'x' + h);
    wrap.style.width = w + 'px';
    wrap.style.height = h + 'px';
  }

  var fitTimer = null;
  function scheduleFit() {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(fitBoard, 60);
  }
  window.addEventListener('resize', scheduleFit);
  window.addEventListener('orientationchange', scheduleFit);
  window.addEventListener('load', scheduleFit);

  /* ---------------- 小工具 ---------------- */
  function coord(p) {
    var n = p.x, s2 = '';
    do {
      s2 = String.fromCharCode(65 + (n % 26)) + s2;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return s2 + (p.y + 1);
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function randomCode() {
    var pool = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var s = '';
    for (var i = 0; i < 4; i++) s += pool.charAt(Math.floor(Math.random() * pool.length));
    return s;
  }
  function showErr(msg) { el('err').textContent = msg || ''; }
  function toast(text) {
    var t = el('toast');
    t.textContent = text;
    t.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.style.display = 'none'; }, 1400);
  }
  function myAgent() {
    if (!state) return null;
    for (var i = 0; i < state.agents.length; i++) {
      if (state.agents[i].id === me.name) return state.agents[i];
    }
    return null;
  }
  function allReady() {
    if (!state) return false;
    var alive = state.agents.filter(function (x) { return x.alive; });
    if (!alive.length) return true;
    for (var i = 0; i < alive.length; i++) {
      if (!alive[i].ready) return false;
    }
    return true;
  }

  /* ============================================================
     任务目标（房主侧生成，随 state 一起同步）
       机密文件：藏在办公桌 / 会议桌 / 文件柜里，站旁边按 F 搜
       终端    ：机柜 / 服务器，站旁边按 F 接入破译
     目标必须"挨得着、走得到"，封死房间里的家具一律不算。
     ============================================================ */
  function propCells(pr) {
    var out = [];
    for (var ay = pr.y; ay < pr.y + pr.h; ay++) {
      for (var ax = pr.x; ax < pr.x + pr.w; ax++) out.push([ax, ay]);
    }
    return out;
  }

  /* 从出生点出发的距离图：只认墙和家具，关着的门当"推得开"，封死区自然进不来 */
  function reachMap(sx, sy) {
    var n = SOP.W * SOP.H;
    var dist = new Array(n), q = [], head = 0, i;
    for (i = 0; i < n; i++) dist[i] = -1;
    if (!SOP.inb(sx, sy)) return dist;
    dist[SOP.idx(sx, sy)] = 0;
    q.push(SOP.idx(sx, sy));

    function passable(x, y) {
      if (!SOP.inb(x, y)) return false;
      var ii = SOP.idx(x, y);
      if (mapObj.map[ii] === T.WALL) return false;
      if (mapObj.block[ii]) return false;
      if (mapObj.cost && mapObj.cost[ii] !== 1) return false;
      return true;
    }

    while (head < q.length) {
      var cur = q[head++];
      var cx = cur % SOP.W, cy = (cur - cx) / SOP.W;
      for (var d = 0; d < 4; d++) {
        var nx = cx + N4[d][0], ny = cy + N4[d][1];
        if (!passable(nx, ny)) continue;
        var ni = SOP.idx(nx, ny);
        if (dist[ni] !== -1) continue;
        dist[ni] = dist[cur] + 1;
        q.push(ni);
      }
    }
    return dist;
  }

  /* 任务池：开局随机抽一个。抽到啥看这张图有什么
       files   回收机密文件 —— 站到桌边按 F 搜办公桌/会议桌/文件柜（柜子要搜两次）
       hack    破译内网终端 —— 接进机柜/服务器，破 3 段
       sabotage 破坏关键设备 —— 在机柜/服务器上安炸药
       eliminate 清除关键目标 —— 干掉被点名的那个人
     目标必须"挨得着、走得到"，封死房间里的家具一律不算候选。 */
  var MISSION_POOL = ['files', 'hack', 'sabotage', 'eliminate'];
  var MISSION_BRIEF = {
    files:  { title: '回收机密文件', brief: '档案在办公室和会议室里，走到桌边按 F 翻抽屉' },
    hack:   { title: '破译内网终端', brief: '接进机房终端，把内网名单拉出来' },
    sabotage:{ title: '破坏关键设备', brief: '在服务器/机柜上贴炸药，撤了再引爆' },
    eliminate:{ title: '清除关键目标', brief: '对方有个带头的，干掉他' }
  };

  function buildMission(st) {
    var spawn = mapObj.spawns[0];
    var mi = { kind: 'files', title: '', brief: '', tasks: [] };
    if (!mapObj || !mapObj.props || !spawn) return mi;

    var dist = reachMap(spawn[0], spawn[1]);
    var props = mapObj.props;

    function standBy(pr) {
      var cells = propCells(pr), best = null, bd = 1e9;
      for (var c = 0; c < cells.length; c++) {
        for (var d = 0; d < 4; d++) {
          var sx = cells[c][0] + N4[d][0], sy = cells[c][1] + N4[d][1];
          if (!SOP.inb(sx, sy)) continue;
          var si = SOP.idx(sx, sy);
          if (dist[si] < 0) continue;
          if (mapObj.cost[si] !== 1) continue;
          if (mapObj.propOf && mapObj.propOf[si] >= 0) continue;
          if (dist[si] < bd) { bd = dist[si]; best = { x: sx, y: sy }; }
        }
      }
      if (!best) return null;
      best.d = bd;
      return best;
    }

    var docCands = [], hackCands = [];
    for (var p = 0; p < props.length; p++) {
      var pr = props[p];
      var isDoc = !!DOC_NEED[pr.type];
      var isHack = !!HACK_TYPES[pr.type];
      if (!isDoc && !isHack) continue;
      var from = standBy(pr);
      if (!from) continue;                           // 挨不着 / 走不到 → 当不了候选
      var room = mapObj.roomOf ? mapObj.roomOf[SOP.idx(pr.x, pr.y)] : -1;
      var item = {
        kind: isDoc ? 'doc' : 'hack',
        prop: p, type: pr.type, room: room,
        cells: propCells(pr), from: { x: from.x, y: from.y }, dist: from.d,
        need: isDoc ? DOC_NEED[pr.type] : HACK_NEED,
        prog: 0, done: false
      };
      if (isDoc) docCands.push(item); else hackCands.push(item);
    }

    // 这局能抽哪些任务：没有可搜的家具就抽不到"文件"，没机柜就抽不到"终端"
    var pool = [];
    if (docCands.length >= 2) pool.push('files');
    if (hackCands.length >= 1) pool.push('hack', 'sabotage');
    if (st && st.enemies && st.enemies.length >= 2) pool.push('eliminate');
    if (!pool.length) pool.push('files');            // 兜底：极端地图也得有个目标
    var kind = pool[Math.floor(Math.random() * pool.length)];
    mi.kind = kind;
    mi.title = MISSION_BRIEF[kind].title;
    mi.brief = MISSION_BRIEF[kind].brief;

    var i2;
    if (kind === 'files') {
      // 远的先挑，尽量一个房间一份（都堆在出生点旁边就没意思了）
      docCands.sort(function (a, b) { return b.dist - a.dist; });
      var wantDocs = 2 + (mapObj.rooms.length >= 6 ? 1 : 0);
      var usedRoom = {};
      for (i2 = 0; i2 < docCands.length && mi.tasks.length < wantDocs; i2++) {
        if (usedRoom[docCands[i2].room]) continue;
        usedRoom[docCands[i2].room] = 1;
        mi.tasks.push(docCands[i2]);
      }
      for (i2 = 0; i2 < docCands.length && mi.tasks.length < wantDocs; i2++) {
        if (mi.tasks.indexOf(docCands[i2]) >= 0) continue;
        mi.tasks.push(docCands[i2]);
      }
      for (i2 = 0; i2 < mi.tasks.length; i2++) mi.tasks[i2].id = 'T' + (i2 + 1);
      if (!mi.tasks.length) {                        // 实在没搜的，退成终端任务
        mi.kind = 'hack'; mi.title = MISSION_BRIEF.hack.title; mi.brief = MISSION_BRIEF.hack.brief;
        kind = 'hack';
      }
    }

    if (mi.kind === 'hack' || mi.kind === 'sabotage') {
      // 终端：优先机房，其次最远的机柜
      var pick = null;
      for (i2 = 0; i2 < hackCands.length; i2++) {
        var hc = hackCands[i2];
        var rm = mapObj.rooms[hc.room];
        var mach = !!(rm && rm.kind === 'machine');
        if (!pick) { pick = { t: hc, mach: mach }; continue; }
        if (mach && !pick.mach) { pick = { t: hc, mach: mach }; continue; }
        if (mach === pick.mach && hc.dist > pick.t.dist) pick = { t: hc, mach: mach };
      }
      if (pick) {
        pick.t.id = 'T1';
        pick.t.kind = mi.kind === 'sabotage' ? 'sabotage' : 'hack';
        pick.t.need = mi.kind === 'sabotage' ? 1 : HACK_NEED;
        mi.tasks.push(pick.t);
      } else {
        mi.kind = 'files'; mi.title = MISSION_BRIEF.files.title; mi.brief = MISSION_BRIEF.files.brief;
        for (i2 = 0; i2 < Math.min(2, docCands.length); i2++) {
          docCands[i2].id = 'T' + (i2 + 1);
          mi.tasks.push(docCands[i2]);
        }
      }
    }

    if (mi.kind === 'eliminate') {
      // 点名一个血厚的、最好离得远的：太近的开局就能打到，没意思
      var bestE = null, bestScore = -1;
      for (i2 = 0; i2 < st.enemies.length; i2++) {
        var ee = st.enemies[i2];
        var ed = Math.abs(ee.x - spawn[0]) + Math.abs(ee.y - spawn[1]);
        var score = ed + ee.maxHp * 2;
        if (score > bestScore) { bestScore = score; bestE = ee; }
      }
      if (bestE) {
        mi.tasks.push({
          kind: 'kill', id: 'T1', enemy: bestE.id, name: bestE.name,
          type: bestE.type, x: -1, y: -1, cells: [], from: null,
          need: 1, prog: 0, done: false
        });
      }
    }

    if (!mi.tasks.length) { mi.kind = 'files'; mi.title = '撤离'; mi.brief = '情报已确认，直接撤'; }
    return mi;
  }
  function missionTargets() {
    var mi = state && state.mission;
    return (mi && mi.tasks) ? mi.tasks : [];
  }

  /* 能手动动手的目标（文件 / 终端 / 炸药），清除目标那种没有格子 */
  function missionObjects() {
    var all = missionTargets(), out = [];
    for (var i = 0; i < all.length; i++) {
      if (all[i].cells && all[i].cells.length) out.push(all[i]);
    }
    return out;
  }

  function findTargetById(id) {
    var all = missionTargets();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }

  function targetAt(x, y) {
    var all = missionObjects();
    for (var i = 0; i < all.length; i++) {
      var t = all[i];
      for (var c = 0; c < t.cells.length; c++) {
        if (t.cells[c][0] === x && t.cells[c][1] === y) return t;
      }
    }
    return null;
  }

  function touchesTarget(a, t) {
    if (!a || !t || !t.cells) return false;
    for (var c = 0; c < t.cells.length; c++) {
      if (Math.abs(a.x - t.cells[c][0]) + Math.abs(a.y - t.cells[c][1]) === 1) return true;
    }
    return false;
  }

  /* 现在脚边能动手的那个目标（优先还没做完的、离得近的） */
  function touchTarget(a) {
    var all = missionObjects(), best = null;
    for (var i = 0; i < all.length; i++) {
      if (all[i].done) continue;
      if (!touchesTarget(a, all[i])) continue;
      if (!best || all[i].dist < best.dist) best = all[i];
    }
    return best;
  }

  /* 关键目标被打倒的那一刻就要记账：打死的人会被立刻从 enemies 里移走，
     事后再去列表里找"hp<=0 的那个"是找不着的（之前就是栽在这，杀了也撤不了） */
  function markKilled(eid) {
    if (!state || !eid) return;
    if (!state.killed) state.killed = {};
    state.killed[eid] = 1;
    var all = missionTargets();
    for (var i = 0; i < all.length; i++) {
      var t = all[i];
      if (t.kind === 'kill' && !t.done && t.enemy === eid) finishKillTask(t);
    }
  }

  function finishKillTask(t) {
    t.done = true;
    t.prog = 1;
    pushNote('☠ 关键目标 ' + t.name + ' 已清除 · 全员撤离');
    setEvent('关键目标已清除');
    toast('关键目标已清除 —— 剩下的人去撤离点');
  }

  /* 兜底同步：老存档 / 客端重放 / 增援时都可能走到这儿 */
  function syncKillTasks() {
    if (!state) return;
    var all = missionTargets();
    for (var i = 0; i < all.length; i++) {
      var t = all[i];
      if (t.kind !== 'kill' || t.done) continue;
      var dead = !!(t.enemy && state.killed && state.killed[t.enemy]);
      for (var j = 0; !dead && j < state.enemies.length; j++) {
        if (state.enemies[j].id === t.enemy && state.enemies[j].hp <= 0) dead = true;
      }
      if (dead) finishKillTask(t);
    }
  }

  function missionLeft() {
    var all = missionTargets(), left = { list: [], count: 0, total: all.length };
    for (var i = 0; i < all.length; i++) {
      if (!all[i].done) { left.count++; left.list.push(all[i]); }
    }
    return left;
  }

  function missionDone() { return missionLeft().count === 0; }

  /* 还差什么，用一句话说（日志和侧栏共用） */
  function missionNeedTxt(left) {
    var cnt = { doc: 0, hack: 0, sabotage: 0, kill: 0 }, txt = [];
    for (var i = 0; i < left.list.length; i++) cnt[left.list[i].kind] = (cnt[left.list[i].kind] || 0) + 1;
    if (cnt.doc) txt.push('文件 ' + cnt.doc + ' 份');
    if (cnt.hack) txt.push('终端 ' + cnt.hack + ' 台');
    if (cnt.sabotage) txt.push('设备 ' + cnt.sabotage + ' 台');
    if (cnt.kill) txt.push('关键目标 ' + cnt.kill + ' 人');
    return txt.join(' · ');
  }

  /* ============================================================
     世界构建（房主）
     ============================================================ */
  /* 敌人编制：地图大了，人得跟上；每个房间至少一个，远的房间蹲重装 */
  function enemyPlan(rooms) {
    var plan = [];
    var n = Math.min(9, Math.max(6, rooms.length + 2));
    var pool = ['grunt', 'grunt', 'rifle', 'rifle', 'grunt', 'sniper', 'heavy', 'rifle'];
    for (var i = 0; i < n; i++) plan.push(pool[i % pool.length]);
    plan[0] = 'grunt';
    plan[plan.length - 1] = 'heavy';
    return plan;
  }

  function buildWorld(seed) {
    mapObj = SOP.createMap(seed);
    mapSeed = seed;
    remember = {};
    disp = {};
    cam.ready = false;

    var st = {
      seed: seed,
      turn: 1,
      alert: 0,
      agents: [],
      enemies: [],
      objective: { x: mapObj.objective.x, y: mapObj.objective.y },
      mission: null,                 // 建完敌人再抽任务（"清除关键目标"得先有人）
      objHintTurn: 0,
      doors: mapObj.doors || {},     // 门的开关状态（格下标 -> 1 = 关着）
      smokes: [],                    // 烟墙：{x,y,r,untilTurn}，双向挡视线但不挡人和子弹
      doorOp: {},                    // 这扇门最近一次被开关的回合，一回合只管一次
      objOp: {},                     // 任务物件最近一次被动过的回合，一回合只管一次
      notes: [],
      seq: 0,
      killed: {},                    // 已经确认打倒的敌人 id —— 记在这儿，尸体不在数组里也能算账
      gunAlertTurn: -1,              // 这回合的枪声记账到哪一回合了（一回合只涨一次警戒）
      snapAlertTurn: -1,             // 探身开火同理
      calm: 0,                       // 连着几回合没人惊动你 —— 攒够两回合，警戒自己往回退
      loadoutLocked: false,          // 战前准备的装备，开局后一动就锁
      loot: [],                      // 可搜刮的家具：{i, type, cells, bag:[...]}，内容建局时就定死
      lootOp: {},                    // 这件家具最近被翻的回合（一回合只翻一下）
    abandoned: [],                 // 房主确认永久离席的席位（重开时释放，不再带进新局）
      drops: [],                     // 地上的缴获品：{x, y, ammo:{口径:发数}, gun}
      event: null,
      over: null
    };

    var plan = enemyPlan(mapObj.rooms);
    var spawnPt = mapObj.spawns[0];

    function freeInRoom(rmIdx) {
      // 封死区域：连都连不上，别往里塞人（塞了就是个打不着的红点）
      if (mapObj.sealedRooms && mapObj.sealedRooms.indexOf(rmIdx) >= 0) return null;
      var rm = mapObj.rooms[rmIdx];
      for (var t = 0; t < 60; t++) {
        var x = rm.x + Math.floor(Math.random() * rm.w);
        var y = rm.y + Math.floor(Math.random() * rm.h);
        if (!SOP.walkable(mapObj, x, y)) continue;
        if (Math.abs(x - spawnPt[0]) + Math.abs(y - spawnPt[1]) < 8) continue;
        var taken = false;
        for (var j = 0; j < st.enemies.length; j++) {
          if (st.enemies[j].x === x && st.enemies[j].y === y) taken = true;
        }
        if (taken) continue;
        return { x: x, y: y };
      }
      return null;
    }

    for (var i = 0; i < plan.length; i++) {
      var t2 = plan[i];
      var def = SOP.ENEMIES[t2];
      // 轮流分房，保证每个房间都有人守着
      var rmIdx = i % mapObj.rooms.length;
      var spot = freeInRoom(rmIdx);
      var guard = 0;
      while (!spot && guard++ < mapObj.rooms.length * 2) {
        rmIdx = (rmIdx + 1) % mapObj.rooms.length;
        spot = freeInRoom(rmIdx);
      }
      if (!spot) {
        for (var t3 = 0; t3 < 300; t3++) {
          var rx = 2 + Math.floor(Math.random() * (SOP.W - 4));
          var ry = 2 + Math.floor(Math.random() * (SOP.H - 5));
          if (SOP.walkable(mapObj, rx, ry)) { spot = { x: rx, y: ry }; break; }
        }
      }
      if (!spot) continue;

      st.enemies.push({
        id: 'E' + i,
        type: t2,
        name: def.name,
        x: spot.x, y: spot.y,
        room: rmIdx,
        hp: def.hp, maxHp: def.hp,
        view: def.view, range: def.range, dmg: def.dmg,
        armor: def.armor, armorLeft: def.armor,
        state: 'patrol',
        dir: ['n', 'e', 's', 'w'][Math.floor(Math.random() * 4)],
        wx: spot.x, wy: spot.y,
        lastSeen: null
      });
    }

    st.loot = buildLoot(mapObj);       // 家具里的东西建局时就塞好，翻之前谁也看不见
    st.mission = buildMission(st);

    return st;
  }

  /* ============================================================
     搜刮：比任务物件低一级的"顺手捞一把"
     木箱 / 办公桌 / 会议桌 / 文件柜里都能翻出东西来。
     建局时就把每件家具里塞了啥定死（藏在 state.loot 里，翻之前谁也看不见），
     翻一次 1 AP，一件家具只能翻 rolls 次，翻完就空。
     ============================================================ */

  function pickWeighted(pool) {
    var sum = 0, i;
    for (i = 0; i < pool.length; i++) sum += pool[i].w;
    var r = Math.random() * sum, acc = 0;
    for (i = 0; i < pool.length; i++) {
      acc += pool[i].w;
      if (r < acc) return pool[i];
    }
    return pool[pool.length - 1];
  }

  /* 一件家具里塞几份、每份是什么 */
  function rollLootBag(type) {
    var def = SOP.LOOT_PROPS[type];
    var bag = [];
    if (!def) return bag;
    for (var i = 0; i < def.rolls; i++) {
      var pick = pickWeighted(def.pool);
      if (pick.k === 'ammo') {
        var cal = pickWeighted(LOOT_AMMO_POOL).cal;
        bag.push({ k: 'ammo', cal: cal, n: 4 + Math.floor(Math.random() * 9) });
      } else if (pick.k === 'item') {
        var keys = SOP.ITEM_ORDER;
        bag.push({ k: 'item', key: keys[Math.floor(Math.random() * keys.length)], n: 1 });
      } else if (pick.k === 'keycard') {
        bag.push({ k: 'item', key: 'keycard', n: 1 });
      } else {
        bag.push({ k: 'nothing' });
      }
    }
    return bag;
  }

  function touchesCells(a, cells) {
    if (!a || !cells) return false;
    for (var c = 0; c < cells.length; c++) {
      if (Math.abs(a.x - cells[c][0]) + Math.abs(a.y - cells[c][1]) === 1) return true;
    }
    return false;
  }

  /* 建图时把可搜的家具登记一遍：站不到旁边的不算（免得看得见摸不着） */
  function buildLoot(m) {
    var out = [];
    if (!m || !m.props) return out;
    for (var p = 0; p < m.props.length; p++) {
      var pr = m.props[p];
      if (!SOP.LOOT_PROPS[pr.type]) continue;
      var cells = propCells(pr), stand = false;
      for (var c = 0; c < cells.length && !stand; c++) {
        for (var d = 0; d < 4; d++) {
          var sx = cells[c][0] + N4[d][0], sy = cells[c][1] + N4[d][1];
          if (!SOP.inb(sx, sy)) continue;
          if (m.cost[SOP.idx(sx, sy)] !== 1) continue;
          stand = true;
          break;
        }
      }
      if (!stand) continue;
      out.push({ i: p, type: pr.type, cells: cells, bag: rollLootBag(pr.type) });
    }
    return out;
  }

  function findLootByProp(pi) {
    var all = (state && state.loot) || [];
    for (var i = 0; i < all.length; i++) if (all[i].i === pi) return all[i];
    return null;
  }

  /* 脚边还有东西没翻的家具（没翻空的优先） */
  function lootNear(a) {
    var all = (state && state.loot) || [], best = null;
    for (var i = 0; i < all.length; i++) {
      var L = all[i];
      if (!L.bag.length) continue;
      if (!touchesCells(a, L.cells)) continue;
      if (!best) best = L;
    }
    return best;
  }

  /* 子弹进枪：先补同口径的枪的备弹，满了剩下的记进弹袋 */
  function grantAmmo(a, cal, n) {
    if (!cal || n <= 0) return 0;
    if (!a.spare) a.spare = {};
    var left = n, slots = ['primary', 'secondary', 'loot'];
    for (var i = 0; i < slots.length && left > 0; i++) {
      var s = a[slots[i]];
      if (!s || !SOP.WEAPONS[s.key]) continue;
      var w = SOP.WEAPONS[s.key];
      if (w.ammo !== cal) continue;
      var room = Math.max(0, w.reserve - s.reserve);
      var give = Math.min(room, left);
      s.reserve += give;
      left -= give;
    }
    if (left > 0) a.spare[cal] = (a.spare[cal] || 0) + left;
    return n;
  }

  /* 道具进包：同种能叠就叠，不能叠就找空槽（或已经用空的槽） */
  function grantItem(a, key, n) {
    if (!SOP.ITEMS[key]) return false;
    var carry = SOP.ITEMS[key].carry || 1;
    a.items = a.items || [];
    var i;
    for (i = 0; i < a.items.length; i++) {
      if (a.items[i] && a.items[i].key === key && a.items[i].left < carry) {
        a.items[i].left = Math.min(carry, a.items[i].left + n);
        return true;
      }
    }
    for (i = 0; i < SOP.ITEM_SLOTS; i++) {
      if (!a.items[i] || !a.items[i].left) {
        a.items[i] = { key: key, left: Math.min(carry, n) };
        return true;
      }
    }
    return false;
  }

  /* 缴获枪：弹匣满、备弹 0，换上不花行动点 */
  function takeGun(a, key) {
    var w = SOP.WEAPONS[key];
    if (!w) return null;
    var oldName = (a.loot && SOP.WEAPONS[a.loot.key]) ? SOP.WEAPONS[a.loot.key].name : null;
    a.loot = { key: key, mag: w.mag, reserve: 0 };
    a.wslot = 'loot';
    a.ready = false;
    return { name: w.name, old: oldName };
  }

  /* 敌人倒下：身上留一包东西，走过去自动摸（同一格并成一摞） */
  function spawnDrop(e) {
    if (!state || !e) return;
    var d = SOP.ENEMY_DROPS[e.type] || { ammoMin: 3, ammoMax: 5, gun: 0 };
    var cal = (SOP.ENEMIES[e.type] && SOP.ENEMIES[e.type].cal) || '9mm';
    var n = d.ammoMin + Math.floor(Math.random() * (d.ammoMax - d.ammoMin + 1));
    var gun = null;
    if (d.gun && Math.random() < d.gun) {
      gun = SOP.LOOT_GUNS[Math.floor(Math.random() * SOP.LOOT_GUNS.length)];
    }
    state.drops = state.drops || [];
    var at = null;
    for (var i = 0; i < state.drops.length; i++) {
      if (state.drops[i].x === e.x && state.drops[i].y === e.y) at = state.drops[i];
    }
    if (!at) {
      at = { x: e.x, y: e.y, ammo: {}, gun: null };
      state.drops.push(at);
    }
    at.ammo[cal] = (at.ammo[cal] || 0) + n;
    if (gun && !at.gun) at.gun = gun;
  }

  /* 走到格子上顺手把东西摸了：不另花 AP，但得走过去 */
  function pickupAt(a) {
    if (!state || !state.drops || !a) return;
    var cn = SOP.CLASSES[a.cls].name;
    for (var i = state.drops.length - 1; i >= 0; i--) {
      var d = state.drops[i];
      if (d.x !== a.x || d.y !== a.y) continue;
      var got = [], cal;
      /* 先换枪、再分弹药。缴获枪会整槽顶掉原来的 loot 槽，
         要是先 grantAmmo，同口径的子弹会被记到那把马上要丢掉、连同一起消失的枪上，
         日志写着「捡到 6 发」，实际哪儿都找不着。 */
      if (d.gun) {
        var r = takeGun(a, d.gun);
        if (r) {
          got.push('缴获 ' + r.name + '（弹匣满 · 备弹 0 · G 切枪 0 AP）' +
                   (r.old ? '，原来的 ' + r.old + ' 丢下了' : ''));
        }
      }
      for (cal in d.ammo) {
        if (!d.ammo.hasOwnProperty(cal) || d.ammo[cal] <= 0) continue;
        grantAmmo(a, cal, d.ammo[cal]);
        got.push((SOP.AMMO[cal] ? SOP.AMMO[cal].name : cal) + ' ×' + d.ammo[cal]);
      }
      state.drops.splice(i, 1);
      if (got.length) {
        pushNote('🎒 ' + cn + ' 搜尸：' + got.join(' · '));
        setEvent('缴获补给');
        toast('捡到：' + got.join('、'));
      }
    }
  }

  /* 从玩家这头发起翻家具（F 键兜底 / 直接点家具都走这儿） */
  function doLootProp(pi) {
    if (!state || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;
    var L = findLootByProp(pi);
    if (!L) return;
    var nm = (SOP.PROPS[L.type] && SOP.PROPS[L.type].name) || '柜子';
    if (!L.bag.length) { toast(nm + '里已经翻空了'); return; }
    if (!touchesCells(mine, L.cells)) { toast('站到' + nm + '旁边再动手'); return; }
    if (state.lootOp && state.lootOp[L.i] === state.turn) { toast('这件' + nm + '这回合翻过了'); return; }
    if (mine.ap < LOOT_AP) { toast('AP 不足（翻一次要 ' + LOOT_AP + '）'); return; }
    if (isHost) hostLoot(mine, { i: L.i });
    else Net.send({ t: 'action', act: 'loot', by: me.name, i: L.i });
  }

  /* 房主侧：翻一次家具 */
  function hostLoot(a, m) {
    var L = findLootByProp(m.i);
    if (!L || !L.bag.length) { reject(a); return; }
    if (!touchesCells(a, L.cells)) { reject(a); return; }
    if (a.ap < LOOT_AP) { reject(a); return; }
    state.lootOp = state.lootOp || {};
    if (state.lootOp[L.i] === state.turn) { reject(a); return; }

    var item = L.bag[0];
    var nm = (SOP.PROPS[L.type] && SOP.PROPS[L.type].name) || '柜子';
    var cn = SOP.CLASSES[a.cls].name;

    // 背包满了两样道具的时候，别把东西白吞了：原地留着，让人先清一格
    if (item.k === 'item') {
      var test = grantItem(a, item.key, item.n);
      if (!test) {
        toast('两个道具槽都满了 · 先按 B 清一格再来翻');
        reject(a);
        return;
      }
    }

    state.lootOp[L.i] = state.turn;
    a.ap -= LOOT_AP;
    a.ready = false;
    L.bag.shift();

    var txt;
    if (item.k === 'ammo') {
      grantAmmo(a, item.cal, item.n);
      txt = (SOP.AMMO[item.cal] ? SOP.AMMO[item.cal].name : item.cal) + ' ×' + item.n;
    } else if (item.k === 'item') {
      txt = SOP.ITEMS[item.key].name + ' ×' + item.n;
    } else {
      txt = null;
    }

    if (txt) {
      pushNote('📦 ' + cn + ' ' + (SOP.LOOT_PROPS[L.type] ? SOP.LOOT_PROPS[L.type].label : '翻找') +
               ' · ' + nm + '：' + txt);
      setEvent('搜到 ' + txt);
      toast('搜到 ' + txt);
    } else {
      pushNote('📦 ' + cn + ' 翻了' + nm + '一圈，空的');
      setEvent('翻了半天 · 什么都没有');
      toast('翻了半天，什么都没有');
    }
    afterChange();
  }

  function addAgent(st, name, forceCls) {
    if (st.agents.length >= 3) return null;
    /* 重开时优先沿用原来的职业：中途释放了一个席位，剩下的人不该连枪和职业一起被换掉 */
    var order = SOP.CLASS_ORDER.slice();
    if (forceCls && SOP.CLASSES[forceCls]) {
      var oi = order.indexOf(forceCls);
      if (oi > 0) { order.splice(oi, 1); order.unshift(forceCls); }
    }
    for (var i = 0; i < order.length; i++) {
      var cls = order[i];
      var used = false;
      for (var j = 0; j < st.agents.length; j++) {
        if (st.agents[j].cls === cls) used = true;
      }
      if (used) continue;
      var sp = mapObj.spawns[st.agents.length] || mapObj.spawns[0];
      var lo = SOP.makeLoadout(cls);
      st.agents.push({
        id: name, cls: cls,
        x: sp[0], y: sp[1],
        ap: AP_MAX, hp: SOP.CLASSES[cls].hp, maxHp: SOP.CLASSES[cls].hp,
        alive: true, ready: false, absent: false, forced: 0,
        wslot: lo.wslot,
        primary: lo.primary,
        secondary: lo.secondary,
        items: lo.items,
        adrenDrain: 0
      });
      return st.agents[st.agents.length - 1];
    }
    return null;
  }

  function pushNote(text) {
    if (!state) return;
    state.notes.unshift(text);
    if (state.notes.length > 4) state.notes.pop();
  }

  function setEvent(text) {
    if (!state) return;
    state.seq = (state.seq || 0) + 1;
    state.event = { seq: state.seq, text: text };
    if (isHost) toast(text);
  }

  /* ============================================================
     建局 / 加入
     ============================================================ */
  function hostCreate() {
    var name = el('inName').value.trim();
    if (!name) { showErr('先起个特工代号吧'); return; }
    me.name = name;
    roomCode = randomCode();
    isHost = true;

    Net.join(roomCode, onMsg).then(function () {
      var seed = Math.floor(Math.random() * 1000000000);
      state = buildWorld(seed);
      addAgent(state, me.name);
      pushNote('行动开始 · 房间 ' + roomCode);
      enterRoom();
      render();
      updateUI();
    }).catch(function (e) { showErr(e.message || String(e)); });
  }

  function clientJoin() {
    var name = el('inName').value.trim();
    var code = el('inCode').value.trim().toUpperCase();
    if (!name) { showErr('先起个特工代号吧'); return; }
    if (code.length !== 4) { showErr('房间码是 4 位'); return; }
    me.name = name;
    roomCode = code;
    isHost = false;

    Net.join(roomCode, onMsg).then(function () {
      var tries = 0;
      function ping() {
        Net.send({ t: 'hello', name: me.name });
        tries++;
        if (tries > 10 && !state) {
          clearInterval(helloTimer);
          showErr('没找到房间 ' + roomCode + '。确认房主开了房间、房间码没打错。');
        }
      }
      ping();
      helloTimer = setInterval(ping, 700);
      /* 关页面 / 刷新 / 切走的时候告诉房主一声，好把席位标成空出来。
         BroadcastChannel 和 Supabase 都是即发即走，这里不需要等回调。 */
      if (!window.__soByeHook) {
        window.__soByeHook = true;
        var sayBye = function () {
          if (isHost || !state || !me.name) return;
          Net.send({ t: 'bye', name: me.name });
        };
        window.addEventListener('beforeunload', sayBye);
        window.addEventListener('pagehide', sayBye);
        /* 心跳：进程被直接杀掉时 beforeunload 不会触发，只能靠这个让房主知道人没了 */
        setInterval(function () {
          if (!isHost && state && me.name) Net.send({ t: 'pong', name: me.name });
        }, 3000);
      }
    }).catch(function (e) { showErr(e.message || String(e)); });
  }

  function enterRoom() {
    el('lobby').style.display = 'none';
    el('room').style.display = 'flex';
    el('roomCode').textContent = roomCode;
    el('modeTag').textContent = Net.modeName();
    el('roleTag').textContent = isHost ? '房主' : '特工';
    el('hostBox').style.display = isHost ? 'block' : 'none';
    el('clientBox').style.display = isHost ? 'none' : 'block';
    fitBoard();
    setTimeout(fitBoard, 80);
  }

  /* 看门狗：超过 12 秒没有心跳的客端按掉线处理，别让房主等一个已经没了的人 */
  setInterval(function () {
    if (!isHost || !state || state.over) return;
    var now = Date.now(), dead = [];
    for (var wi = 0; wi < state.agents.length; wi++) {
      var wa = state.agents[wi];
      if (!wa.alive || wa.absent) continue;
      var seen = lastSeen[wa.id];
      if (seen && now - seen > 12000) {
        wa.absent = true;
        wa.ready = false;
        dead.push(wa.id);
      }
    }
    if (dead.length) {
      pushNote('📴 ' + dead.join('、') + ' 没了动静 · 席位按空出处理');
      afterChange();
    }
  }, 5000);

  /* ============================================================
     消息处理
     ============================================================ */
  function onMsg(m) {
    if (!m || !m.t) return;

    if (m.t === 'hello' && isHost) {
      if (!state) return;
      var exist = null;
      for (var i = 0; i < state.agents.length; i++) {
        if (state.agents[i].id === m.name) exist = state.agents[i];
      }
      if (!exist) exist = addAgent(state, m.name);
      if (!exist) { Net.send({ t: 'full', to: m.name }); return; }
      lastSeen[m.name] = Date.now();
      if (exist.absent) {
        exist.absent = false;               // 用原代号回来了：席位交还给本人
        if (state.abandoned) {              // 又被房主确认过离席的，人回来了就别在重开时释放
          var gi = state.abandoned.indexOf(m.name);
          if (gi >= 0) state.abandoned.splice(gi, 1);
        }
        pushNote('🔌 ' + m.name + ' 重新接入了');
      }
      Net.send({ t: 'welcome', to: m.name, state: state });
      pushNote(m.name + ' 接入频道');
      broadcast();
      render();
      updateUI();
      return;
    }

    if (m.t === 'welcome') {
      if (m.to !== me.name) return;
      clearInterval(helloTimer);
      applyState(m.state);
      if (el('room').style.display !== 'flex') enterRoom();
      toast('已接入 · 共 ' + m.state.agents.length + ' 名特工');
      return;
    }

    if (m.t === 'pong') {
      if (isHost) lastSeen[m.name] = Date.now();
      return;
    }

    if (m.t === 'bye' && isHost) {
      if (!state) return;
      for (var bi = 0; bi < state.agents.length; bi++) {
        var bag = state.agents[bi];
        if (bag.id !== m.name) continue;
        bag.absent = true;
        bag.ready = false;
        bag.peek = null;
        pushNote('🚪 ' + m.name + ' 离开了 · 席位空出（结算时自动托管）');
        break;
      }
      afterChange();
      return;
    }

    if (m.t === 'reset') {
      if (isHost) return;
      introArmedGuest = true;        // 房主在原房间重开了：做客端的也看一遍抽任务
      fxShots.length = 0;
      fxHits.length = 0;
      fxBursts.length = 0;
      uiTier = -1;
      return;
    }

    if (m.t === 'state') {
      if (isHost) return;
      applyState(m.state);
      return;
    }

    if (m.t === 'full' && m.to === me.name) {
      clearInterval(helloTimer);
      showErr('房间满了 —— 三个特工位坐满了');
      return;
    }

    if (m.t === 'action' && isHost) {
      applyAction(m);
      return;
    }
  }

  function applyState(st) {
    if (!st) return;
    if (st.seed !== mapSeed) {
      mapSeed = st.seed;
      mapObj = SOP.createMap(st.seed);
      remember = {};
      disp = {};
      cam.ready = false;
      fxShots.length = 0;
      fxHits.length = 0;
      fxBursts.length = 0;
      shake.mag = 0;
      fxSeen = 0;
    }
    state = st;
    // 房主把每发枪都记进 fxLog，客端在这里补播没看过的
    if (st.fxLog && st.fxLog.length) {
      for (var fq = 0; fq < st.fxLog.length; fq++) {
        var fshot = st.fxLog[fq];
        if (fshot && fshot.id > fxSeen) {
          if (fshot.burst) spawnBurst(fshot);
          else spawnShot(fshot);
        }
      }
    }
    if (st.turn <= 1) uiTier = -1;     // 新局，别拿上一局的档位比
    if (isHost && el('btnForce')) el('btnForce').style.display = 'none';
    if (!st.doors) st.doors = {};
    if (!st.doorOp) st.doorOp = {};
    if (!st.smokes) st.smokes = [];     // 老存档 / 客机首次同步
    SOP.syncDoors(mapObj, st.doors);   // 客端重建地图后，把门的状态接回来
    var mine = myAgent();
    me.cls = mine ? mine.cls : null;

    if (st.event && st.event.seq !== lastEventSeq) {
      lastEventSeq = st.event.seq;
      toast(st.event.text);
    }

    render();
    updateUI();
  }

  function broadcast() {
    if (!isHost) return;
    Net.send({ t: 'state', state: state });
  }

  /* ============================================================
     行动校验（房主侧）
     ============================================================ */
  function applyAction(m) {
    if (!isHost || !state || state.over) return;
    var a = null;
    for (var i = 0; i < state.agents.length; i++) {
      if (state.agents[i].id === m.by) a = state.agents[i];
    }
    if (!a || !a.alive) return;

    if (m.act === 'ready') {
      a.ready = !!m.value;
      afterChange();
      return;
    }

    a.ready = false;

    if (m.act === 'move') return hostMove(a, m);
    if (m.act === 'attack') return hostAttack(a, m);
    if (m.act === 'swap') return hostSwap(a, m);
    if (m.act === 'peek') return hostPeek(a);
    if (m.act === 'unpeek') return hostUnpeek(a);
    if (m.act === 'reload') return hostReload(a);
    if (m.act === 'door') return hostToggleDoor(a, m);
    if (m.act === 'search') return hostSearch(a, m);
    if (m.act === 'hack') return hostHack(a, m);
    if (m.act === 'plant') return hostPlant(a, m);
    if (m.act === 'loot') return hostLoot(a, m);
    if (m.act === 'equip') return hostEquip(a, m);
    if (m.act === 'item')  return hostItem(a, m);
  }

  function reject(a) {
    Net.send({ t: 'state', to: a.id, state: state });
  }

  function crossedProps(res) {
    var names = [];
    for (var i = 0; i < res.path.length; i++) {
      var cell = res.path[i];
      var pi = mapObj.propOf ? mapObj.propOf[SOP.idx(cell[0], cell[1])] : -1;
      if (pi >= 0) {
        var pr = mapObj.props[pi];
        var nm = (SOP.PROPS[pr.type] && SOP.PROPS[pr.type].name) || pr.type;
        if (names.indexOf(nm) < 0) names.push(nm);
      }
    }
    return names;
  }

  function hostMove(a, m) {
    if (!SOP.walkable(mapObj, m.x, m.y)) { reject(a); return; }
    var res = SOP.findPath(mapObj, a.x, a.y, m.x, m.y);
    if (!res || res.cost > a.ap) { reject(a); return; }
    a.x = m.x; a.y = m.y; a.ap -= res.cost;
    a.peek = null;
    a.ready = false;                       // 一动就缩回来了
    var cls = SOP.CLASSES[a.cls].name;
    pickupAt(a);                       // 踩到尸体上的补给，顺手摸了
    var over = crossedProps(res);
    if (over.length) {
      pushNote(cls + ' 翻越' + over.join('、') + ' → ' + coord(a) + '（-' + res.cost + ' AP）');
      setEvent('翻越' + over.join('、') + '！');
    } else {
      pushNote(cls + ' 移动 → ' + coord(a));
    }
    /* 走进撤离点这一步本身就要结算：否则要等下一次动作才判胜，
       玩家会以为"站上去了却没反应"。 */
    checkEnd();
    afterChange();
  }

  function hostSwap(a, m) {
    var to = m.slot;
    if (['primary', 'secondary', 'knife', 'loot'].indexOf(to) < 0) { reject(a); return; }
    if (to === a.wslot) { reject(a); return; }
    if (to === 'loot' && !a.loot) { reject(a); return; }
    var cost = (a.wslot === 'primary' && to === 'secondary') ? 0 : 1;
    // 缴获的枪是"临时家伙"：切进切出都不吃行动点，代价是备弹只能靠自己捡
    if (a.wslot === 'loot' || to === 'loot') cost = 0;
    if (cost > a.ap) { reject(a); return; }
    a.wslot = to;
    a.ap -= cost;
    a.ready = false;
    pushNote(SOP.CLASSES[a.cls].name + ' 换上 ' + SOP.WEAPONS[SOP.currentWeapon(a)].name);
    afterChange();
  }

  /* ---------------- 探头 ---------------- */
  function peekRange(wk) {
    return Math.max(1, Math.floor(SOP.WEAPONS[wk].range / 2));
  }

  function peekOptions(a) {
    if (!a || !a.alive || !mapObj) return [];
    var out = SOP.peekSpots(mapObj, a.x, a.y).concat(SOP.peekDoorSpots(mapObj, a.x, a.y, 2));
    var seen = {}, uniq = [];
    for (var i = 0; i < out.length; i++) {
      var key = out[i].x + ',' + out[i].y;
      if (seen[key]) continue;
      seen[key] = true;
      uniq.push(out[i]);
    }
    return uniq;
  }

  function hostPeek(a) {
    if (a.ap > 0) { reject(a); return; }          // 只有行动点花光了，才轮到"顺手探一下"
    if (a.peek) { reject(a); return; }
    if (a.peekUsed) { reject(a); return; }        // 一回合只给你一次探身开火
    var opts = peekOptions(a);
    if (!opts.length) { reject(a); return; }

    var base = SOP.visionSet(mapObj, a.x, a.y, VIEW);
    var best = null, bestGain = -1;
    for (var i = 0; i < opts.length; i++) {
      var v = SOP.visionSet(mapObj, opts[i].x, opts[i].y, VIEW - 1);
      var gain = 0;
      for (var k in v) { if (v.hasOwnProperty(k) && !base[k]) gain++; }
      if (gain > bestGain) { bestGain = gain; best = opts[i]; }
    }
    a.peek = { x: best.x, y: best.y, dir: best.dir, kind: best.kind };
    a.ready = false;
    pushNote(SOP.CLASSES[a.cls].name + ' 探头（' + (best.kind === 'door' ? '门框' : '墙角') +
      '）· 多看到 ' + bestGain + ' 格 · 开火即暴露');
    setEvent('探头观察…');
    afterChange();
  }

  function hostUnpeek(a) {
    if (!a.peek) { reject(a); return; }
    a.peek = null;
    pushNote(SOP.CLASSES[a.cls].name + ' 缩回掩护后');
    afterChange();
  }

  function hostReload(a) {
    if (a.wslot === 'knife') { reject(a); return; }
    var slot = a[a.wslot];
    if (!slot) { reject(a); return; }
    var w = SOP.WEAPONS[slot.key];
    if (!w || w.mag === 0) { reject(a); return; }
    if (slot.mag >= w.mag) { reject(a); return; }
    /* 先把 AP 查完再动库存：动作被拒的时候，弹匣 / 备弹 / 弹袋一个数都不能变 */
    if (a.ap < w.reload) { reject(a); return; }
    // 备弹打空了，就从弹袋里同口径的那点存货顶上
    if (slot.reserve <= 0 && a.spare && a.spare[w.ammo] > 0) {
      var give = Math.min(w.reserve, a.spare[w.ammo]);
      slot.reserve += give;
      a.spare[w.ammo] -= give;
      if (a.spare[w.ammo] <= 0) delete a.spare[w.ammo];
    }
    if (slot.reserve <= 0) { reject(a); return; }

    var need = w.mag - slot.mag;
    var take = Math.min(need, slot.reserve);
    slot.mag += take;
    slot.reserve -= take;
    a.ap -= w.reload;
    a.ready = false;
    pushNote(SOP.CLASSES[a.cls].name + ' 换弹（' + w.name + '）');
    afterChange();
  }

  /* ---------------- 战前准备 ----------------
     开局第一回合还没动过手时，谁都能改自己的主副武器和两个随身道具。
     一旦开枪/推进回合就锁死——免得打到一半临时换把狙击。
     ---------------------------------------- */
  function hostEquip(a, m) {
    if (state.loadoutLocked || state.turn !== 1) {
      reject(a);
      setEvent('装备已经定死了（开过枪或过了第一回合）');
      return;
    }
    var lo = SOP.makeLoadout(a.cls, { primary: m.primary, secondary: m.secondary, items: m.items });
    a.wslot = 'primary';
    a.primary = lo.primary;
    a.secondary = lo.secondary;
    a.items = lo.items;
    a.ready = false;
    var bag = [];
    for (var i = 0; i < lo.items.length; i++) bag.push(SOP.ITEMS[lo.items[i].key].name);
    pushNote('🎒 ' + SOP.CLASSES[a.cls].name + ' 换装：' + SOP.WEAPONS[lo.primary.key].name + ' / ' +
             SOP.WEAPONS[lo.secondary.key].name + ' · 随身 ' + (bag.join('、') || '空手'));
    afterChange();
  }

  /* 磁卡直接吃下一个任务物件（文件柜搜索 / 终端破译） */
  function forceObj(t, a) {
    var nm = (SOP.PROPS[t.type] && SOP.PROPS[t.type].name) || '柜子';
    t.prog = t.need;
    t.done = true;
    if (t.kind === 'hack') {
      for (var i = 0; i < state.enemies.length; i++) {
        if (state.enemies[i].hp > 0) state.enemies[i].revealUntil = state.turn + 3;
      }
      pushNote('🔑 ' + SOP.CLASSES[a.cls].name + ' 刷卡直连终端 · 内网名单到手（敌人标记 3 回合）');
    } else {
      pushNote('🔑 ' + SOP.CLASSES[a.cls].name + ' 刷卡开锁 · ' + nm + ' 里的东西直接到手');
    }
    var left = missionLeft();
    setEvent(left.count ? '还差 ' + left.count + ' 份' : '情报齐了！');
  }

  /* ---------------- 战术道具 ----------------
     投掷类要选落点（3 格内、得看得见、得落在能站的格子上）；
     自用类当场生效。用掉一件就从背包里消失。
     ---------------------------------------- */
  function hostItem(a, m) {
    var idx = m.idx | 0;
    var it = (a.items || [])[idx];
    if (!it || it.left <= 0) { reject(a); return; }
    var def = SOP.ITEMS[it.key];
    if (!def) { reject(a); return; }
    if (a.ap < def.ap) { reject(a); return; }

    var cname = SOP.CLASSES[a.cls].name;

    if (def.kind === 'throw') {
      var tx = m.x | 0, ty = m.y | 0;
      if (!SOP.inb(tx, ty)) { reject(a); return; }
      if (SOP.dist(a, { x: tx, y: ty }) > def.range) { reject(a); return; }
      if (!SOP.walkable(mapObj, tx, ty)) { reject(a); return; }
      if (!SOP.hasLOS(mapObj, a.x, a.y, tx, ty)) { reject(a); return; }

      it.left--;
      a.ap -= def.ap;
      a.ready = false;
      state.loadoutLocked = true;
      emitBurst({ x: tx, y: ty, r: def.r, kind: it.key });

      // 烟雾：不打人、不涨警戒，只在地图上留一团挡视线的烟，两回合后自己散
      if (it.key === 'smoke') {
        state.smokes = state.smokes || [];
        state.smokes.push({ x: tx, y: ty, r: def.r, untilTurn: state.turn + 1 });
        pushNote('💨 ' + cname + ' 投出烟雾弹 → ' + coord({ x: tx, y: ty }) +
                 ' · 半径 ' + def.r + ' 格，挡视线两回合（自己也看不清）');
        setEvent('烟雾弹 · 视线被切断');
        afterChange();
        return;
      }

      var hitNames = [];
      for (var i = 0; i < state.enemies.length; i++) {
        var e = state.enemies[i];
        if (e.hp <= 0) continue;
        if (SOP.dist(e, { x: tx, y: ty }) > def.r) continue;
        hitNames.push(e.name);
        e.state = 'alert';
        if (it.key === 'flash') {
          e.blindLeft = 2;                       // 两回合睁不开眼，也开不了枪
          e.lastSeen = { x: a.x, y: a.y };        // 懵着也知道个大概方向
          e.searchLeft = 1;
          var N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
          for (var n0 = N4.length - 1; n0 > 0; n0--) {
            var r0 = Math.floor(Math.random() * (n0 + 1));
            var tmp = N4[n0]; N4[n0] = N4[r0]; N4[r0] = tmp;
          }
          for (var d2 = 0; d2 < N4.length; d2++) {
            var nx = e.x + N4[d2][0], ny = e.y + N4[d2][1];
            if (!SOP.walkable(mapObj, nx, ny)) continue;
            if (SOP.dist({ x: nx, y: ny }, a) <= 1) continue;   // 别自己撞到特工脸上
            e.x = nx; e.y = ny; break;
          }
        } else {
          e.stunLeft = 1;
          var vx = e.x - tx, vy = e.y - ty;
          vx = vx ? (vx > 0 ? 1 : -1) : 0;
          vy = vy ? (vy > 0 ? 1 : -1) : 0;
          var kx = e.x + vx, ky = e.y + vy;
          if ((vx || vy) && SOP.walkable(mapObj, kx, ky)) { e.x = kx; e.y = ky; }
          e.lastSeen = { x: tx, y: ty };
        }
      }

      if (hitNames.length) {
        pushNote('💥 ' + cname + ' 投出' + def.name + ' → ' + coord({ x: tx, y: ty }) + ' · 波及 ' + hitNames.join('、'));
        setEvent(def.name + ' · 命中 ' + hitNames.length + ' 人');
      } else {
        pushNote('💥 ' + cname + ' 投出' + def.name + ' → ' + coord({ x: tx, y: ty }) + ' · 空爆');
        setEvent(def.name + ' 没炸到人');
      }
      if (it.key === 'stun') {
        state.alert = Math.min(ALERT_MAX, state.alert + 2);
        pushNote('📣 震爆的响动传出去很远 · 警戒 +2（' + state.alert + '/' + ALERT_MAX + '）');
      }
      checkEnd();
      afterChange();
      return;
    }

    if (it.key === 'adren') {
      it.left--;
      a.ap += 2;
      a.adrenDrain = (a.adrenDrain || 0) + 1;
      a.ready = false;
      state.loadoutLocked = true;
      pushNote('💉 ' + cname + ' 打了肾上腺素 · AP +2（回合末结算 -1 HP）');
      setEvent('肾上腺素 · AP +2');
    } else if (it.key === 'medkit') {
      it.left--;
      a.ap = 0;
      var heal = Math.min(3, a.maxHp - a.hp);
      a.hp += heal;
      a.ready = false;
      state.loadoutLocked = true;
      pushNote('🩹 ' + cname + ' 包扎伤口 · 回 ' + heal + ' HP（这回合动不了了）');
      setEvent('急救包 · HP +' + heal);
    } else if (it.key === 'keycard') {
      var t2 = touchTarget(a);
      var used = false;
      if (t2 && !t2.done && (t2.kind === 'doc' || t2.kind === 'hack')) {
        it.left--;
        a.ap -= def.ap;
        a.ready = false;
        state.loadoutLocked = true;
        forceObj(t2, a);
        used = true;
      } else {
        var dc = adjDoor(a);
        if (dc && SOP.doorClosed(mapObj, dc.x, dc.y)) {
          it.left--;
          a.ap -= def.ap;
          a.ready = false;
          state.loadoutLocked = true;
          var gg = doorGroup(dc.x, dc.y);
          for (var g2 = 0; g2 < gg.length; g2++) {
            SOP.setDoor(mapObj, gg[g2].x, gg[g2].y, 0);
            state.doorOp[gg[g2]] = state.turn;
          }
          pushNote('🔑 ' + cname + ' 刷卡顶开 ' + coord(dc) + ' 的门');
          setEvent('磁卡开门');
          used = true;
        }
      }
      if (!used) {
        setEvent('磁卡用不上：脚边没有锁着的东西');
        reject(a);
        return;
      }
    }
    checkEnd();
    afterChange();
  }

  /* ---------------- 任务动作 ----------------
     搜索 = 站到桌子/文件柜旁边翻抽屉，一次 1 AP，一回合只翻一下。
     破译 = 站到机柜/服务器旁边接入终端，一次 1 AP，破一段警戒 +1（联网留痕）。
     进度记在物件身上，离开不丢；全队共用一份进度。
     ---------------------------------------- */
  function hostSearch(a, m) {
    var t = findTargetById(m.id);
    if (!t || t.kind !== 'doc' || t.done) { reject(a); return; }
    if (!touchesTarget(a, t)) { reject(a); return; }
    if (a.ap < SEARCH_AP) { reject(a); return; }
    state.objOp = state.objOp || {};
    if (state.objOp[t.id] === state.turn) { reject(a); return; }

    state.objOp[t.id] = state.turn;
    a.ap -= SEARCH_AP;
    a.ready = false;
    t.prog++;

    var nm = (SOP.PROPS[t.type] && SOP.PROPS[t.type].name) || '柜子';
    if (t.prog >= t.need) {
      t.done = true;
      var left = missionLeft();
      pushNote('📄 ' + nm + '翻到底 · 文件到手（' + coord(t.from) + '）' +
               (left.count ? ' · 还差 ' + missionNeedTxt(left) : ' · 情报齐了'));
      setEvent(left.count ? '文件还差 ' + left.count + ' 份' : '情报齐了！');
    } else {
      pushNote(nm + ' 搜到一半（' + t.prog + '/' + t.need + '）· 下回合接着翻');
    }
    checkEnd();
    afterChange();
  }

  function hostHack(a, m) {
    var t = findTargetById(m.id);
    if (!t || t.kind !== 'hack' || t.done) { reject(a); return; }
    if (!touchesTarget(a, t)) { reject(a); return; }
    if (a.ap < HACK_AP) { reject(a); return; }
    state.objOp = state.objOp || {};
    if (state.objOp[t.id] === state.turn) { reject(a); return; }

    state.objOp[t.id] = state.turn;
    a.ap -= HACK_AP;
    a.ready = false;
    t.prog++;
    state.alert = Math.min(ALERT_MAX, state.alert + 1);   // 连上内网就留痕

    if (t.prog >= t.need) {
      t.done = true;
      // 内网名单到手：活着的敌人全部亮 3 回合
      for (var i = 0; i < state.enemies.length; i++) {
        if (state.enemies[i].hp > 0) state.enemies[i].revealUntil = state.turn + 3;
      }
      var left2 = missionLeft();
      pushNote('💻 终端破译完成 · 内网名单到手：所有敌人位置标记 3 回合' +
               (left2.count ? ' · 还差 ' + missionNeedTxt(left2) : ' · 情报齐了'));
      setEvent(left2.count ? '终端已破译' : '情报齐了！');
    } else {
      pushNote('💻 终端破译 ' + t.prog + '/' + t.need + ' · 破译痕迹让警戒 +1（' +
        state.alert + '/' + ALERT_MAX + '）');
      setEvent('破译 ' + t.prog + '/' + t.need);
    }
    checkEnd();
    afterChange();
  }

  /* 安炸药：跟破译一样是站旁边的一次动作，但动静大——警戒直接 +2 */
  function hostPlant(a, m) {
    var t = findTargetById(m.id);
    if (!t || t.kind !== 'sabotage' || t.done) { reject(a); return; }
    if (!touchesTarget(a, t)) { reject(a); return; }
    if (a.ap < PLANT_AP) { reject(a); return; }
    state.objOp = state.objOp || {};
    if (state.objOp[t.id] === state.turn) { reject(a); return; }

    state.objOp[t.id] = state.turn;
    a.ap -= PLANT_AP;
    a.ready = false;
    t.prog = t.need;
    t.done = true;
    state.alert = Math.min(ALERT_MAX, state.alert + 2);   // 拆机柜贴炸药，响动大

    var left = missionLeft();
    pushNote('💥 炸药已贴在设备上（' + coord(t.from) + '）· 撤离时起爆 · 警戒 +2（' +
             state.alert + '/' + ALERT_MAX + '）' +
             (left.count ? ' · 还差 ' + missionNeedTxt(left) : ' · 情报齐了'));
    setEvent(left.count ? '炸药已布置' : '准备撤离！');
    checkEnd();
    afterChange();
  }

  /* ---------------- 门 ----------------
     开关门是一次独立动作：按 E（或点门）单独发起，不花 AP，
     不走位、不开火都不会顺手带门。同一扇门一回合只能开合一次，
     所以别想着开关开关把敌人的视线骗来骗去。
     2 格宽的竖井口算一扇双开门，两格一起动。
     ---------------------------------------- */
  function doorGroup(x, y) {
    var out = [];
    if (!mapObj || !SOP.inb(x, y)) return out;
    var i = SOP.idx(x, y);
    if (mapObj.map[i] !== T.DOOR) return out;
    if (mapObj.block[i]) return out;         // 钉死的门框：永久封着，不给推
    out.push(i);
    var N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (var q = 0; q < 4; q++) {
      var qx = x + N4[q][0], qy = y + N4[q][1];
      if (!SOP.inb(qx, qy)) continue;
      var qi = SOP.idx(qx, qy);
      if (mapObj.map[qi] !== T.DOOR) continue;
      if (mapObj.block[qi]) continue;
      if (out.indexOf(qi) < 0) out.push(qi);
    }
    return out;
  }

  function hostToggleDoor(a, m) {
    if (!state || !mapObj) return;
    var g = doorGroup(m.x, m.y);
    if (!g.length) { reject(a); return; }
    // 得站在门边上：自己这一格和八邻域
    if (Math.max(Math.abs(a.x - m.x), Math.abs(a.y - m.y)) > 1) { reject(a); return; }
    if (a.x === m.x && a.y === m.y) { reject(a); return; }   // 门关着的时候人也站不上去，保险
    if (a.ap < DOOR_AP) { reject(a); return; }               // 开关门是独立动作，AP 不够就干不了（现在是 0，一般不拦）

    var anyOpened = false, locked = false;
    for (var i = 0; i < g.length; i++) {
      if (state.doorOp[g[i]] === state.turn) { locked = true; break; }
      if (!state.doors[g[i]]) anyOpened = true;
    }
    if (locked) { reject(a); return; }

    var closed = anyOpened;                  // 有开着的一格，这一次就是把门带上
    var dx = m.x, dy = m.y;
    for (var j = 0; j < g.length; j++) {
      var cj = g[j];
      if (closed) state.doors[cj] = 1;
      else delete state.doors[cj];
      state.doorOp[cj] = state.turn;
    }
    SOP.syncDoors(mapObj, state.doors);

    a.peek = null;
    a.ready = false;
    pushNote(SOP.CLASSES[a.cls].name + (closed ? ' 带上门 · ' : ' 推开门 · ') + coord({ x: dx, y: dy }) + DOOR_AP_TXT);
    afterChange();
  }

  function doToggleDoor(x, y) {
    if (!state || !mapObj || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;
    var g = doorGroup(x, y);
    if (!g.length) { toast('这扇门推不动'); return; }
    if (Math.max(Math.abs(mine.x - x), Math.abs(mine.y - y)) > 1 || (mine.x === x && mine.y === y)) {
      toast('得走到门边上才能开关');
      return;
    }
    for (var i = 0; i < g.length; i++) {
      if (state.doorOp[g[i]] === state.turn) { toast('这扇门这回合已经开合过一次了'); return; }
    }
    if (mine.ap < DOOR_AP) { toast('AP 不足（开关门要 ' + DOOR_AP + ' 点，剩 ' + mine.ap + '）'); return; }
    var closedNow = false;
    for (var j = 0; j < g.length; j++) if (!state.doors[g[j]]) closedNow = true;
    toast(closedNow ? '带上门…' + DOOR_AP_TXT : '推开门…' + DOOR_AP_TXT);
    if (isHost) hostToggleDoor(mine, { x: x, y: y });
    else Net.send({ t: 'action', act: 'door', by: me.name, x: x, y: y });
  }

  /* E 键：对身边那扇门做一次独立的开关动作
     优先自己正对的那格，其次四邻，最后斜角。独立动作，但不花 AP。 */
  function adjDoor(a) {
    if (!a || !mapObj) return null;
    var order = [];
    var DIRS2 = { n: [0, -1], s: [0, 1], w: [-1, 0], e: [1, 0] };
    if (DIRS2[a.dir]) order.push(DIRS2[a.dir]);          // 先看自己正对的那格
    order.push([0, -1], [0, 1], [-1, 0], [1, 0]);
    order.push([-1, -1], [1, -1], [-1, 1], [1, 1]);
    for (var i = 0; i < order.length; i++) {
      var nx = a.x + order[i][0], ny = a.y + order[i][1];
      if (!SOP.inb(nx, ny)) continue;
      if (mapObj.map[SOP.idx(nx, ny)] !== T.DOOR) continue;
      if (!doorGroup(nx, ny).length) continue;
      return { x: nx, y: ny };
    }
    return null;
  }

  function doDoorAction() {
    if (!state || !mapObj || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;
    var d = adjDoor(mine);
    if (!d) { toast('身边没有能推的门'); return; }
    doToggleDoor(d.x, d.y);
  }

  function findEnemyAt(x, y) {
    for (var i = 0; i < state.enemies.length; i++) {
      var e = state.enemies[i];
      if (e.x === x && e.y === y && e.hp > 0) return e;
    }
    return null;
  }

  /* F 键：对脚边的任务物件下手（搜索文件 / 接入终端） */
  function doUse(wantId) {
    if (!state || !mapObj || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;

    var t = wantId ? findTargetById(wantId) : touchTarget(mine);
    if (!t) {
      // 脚边没有任务物件，就看看能不能顺手翻翻桌子木箱
      var L = lootNear(mine);
      if (!L) { toast('身边没有能搜的东西 · 走到桌子 / 木箱 / 文件柜旁边'); return; }
      doLootProp(L.i);
      return;
    }
    var nm = (SOP.PROPS[t.type] && SOP.PROPS[t.type].name) || '柜子';
    if (t.done) {
      // 文件搜完了抽屉还能翻：别把会搜刮的桌子浪费掉
      var Ld = lootNear(mine);
      if (Ld) { doLootProp(Ld.i); return; }
      toast('这里已经搜干净了');
      return;
    }
    if (!touchesTarget(mine, t)) { toast('站到' + nm + '旁边再动手'); return; }

    var used = state.objOp && state.objOp[t.id] === state.turn;
    if (used) { toast('这个东西这回合动过了，等下回合'); return; }

    var cost = t.kind === 'doc' ? SEARCH_AP : (t.kind === 'sabotage' ? PLANT_AP : HACK_AP);
    if (mine.ap < cost) { toast('AP 不足（要 ' + cost + '，剩 ' + mine.ap + '）'); return; }

    var act = t.kind === 'doc' ? 'search' : (t.kind === 'sabotage' ? 'plant' : 'hack');
    if (isHost) {
      if (act === 'search') hostSearch(mine, { id: t.id });
      else if (act === 'plant') hostPlant(mine, { id: t.id });
      else hostHack(mine, { id: t.id });
    } else {
      Net.send({ t: 'action', act: act, by: me.name, id: t.id });
    }
  }

  function hostAttack(a, m) {
    var target = findEnemyAt(m.tx, m.ty);
    if (!target) { reject(a); return; }

    var wk = SOP.currentWeapon(a);
    var w = SOP.WEAPONS[wk];
    var snap = !!a.peek;                  // 探身开火：从探出去的那一格打
    var from = snap ? a.peek : a;
    var d = SOP.dist(from, target);

    var apCost = snap ? 0 : (SOP.shotApCost ? SOP.shotApCost(wk) : 1);
    if (!snap && a.ap < apCost) { reject(a); return; }
    if (snap && d > peekRange(wk)) { reject(a); return; }
    if (SOP.hitChance(wk, d) <= 0) { reject(a); return; }
    if (!SOP.hasLOS(mapObj, from.x, from.y, target.x, target.y)) { reject(a); return; }
    if (w.slot === 'gun') {
      var slot0 = a[a.wslot];
      if (!slot0 || slot0.mag <= 0) { reject(a); return; }
    }

    a.ready = false;
    state.loadoutLocked = true;           // 枪一响，装备就定死了
    if (snap) { a.peek = null; a.peekUsed = true; }
    else a.ap -= apCost;

    /* 连射：MP5 扣一发行动点，有概率多吐两发（拉不出栓的那点时间全靠射速找回来） */
    var shots = 1;
    if (w.burst && w.burst.length) {
      var roll = Math.random() * 100, acc = 0;
      for (var bi = 0; bi < w.burst.length; bi++) {
        acc += (w.burstOdds && w.burstOdds[bi]) || (100 / w.burst.length);
        if (roll < acc) { shots = w.burst[bi]; break; }
      }
      if (w.slot === 'gun') shots = Math.min(shots, a[a.wslot].mag);
      shots = Math.max(1, shots);
    }

    var cover = SOP.coverBetween(mapObj, from.x, from.y, target.x, target.y);
    var chance = SOP.hitChance(wk, d, cover);
    var clsName = SOP.CLASSES[a.cls].name;

    var fired = 0, nHit = 0, dmgSum = 0;
    for (var si = 0; si < shots; si++) {
      fired++;
      if (w.slot === 'gun') a[a.wslot].mag -= 1;
      var hit = Math.random() * 100 < chance;
      var shotX = target.x, shotY = target.y;
      if (!hit) {
        // 射失就让它偏出去一点，看得出来是擦着人过去的
        var vx = target.x - from.x, vy = target.y - from.y;
        var vlen = Math.sqrt(vx * vx + vy * vy) || 1;
        var side = Math.random() < 0.5 ? -1 : 1;
        var miss = 0.30 + si * 0.05;
        shotX += (-vy / vlen) * miss * side;
        shotY += (vx / vlen) * miss * side;
      } else if (si > 0) {
        // 连射命中也不会颗颗打在同一点上，稍微散开才像扫射
        shotX += (Math.random() - 0.5) * 0.26;
        shotY += (Math.random() - 0.5) * 0.26;
      }
      emitShot({
        x0: from.x, y0: from.y, x1: shotX, y1: shotY,
        hit: hit, gun: w.slot === 'gun', by: a.id, t: target.id,
        delay: si * 85
      });
      if (hit) {
        nHit++;
        dmgSum += SOP.applyDamage(target, w.dmg, w.pierce);
      }
      if (target.hp <= 0) break;
    }

    if (nHit > 0) {
      pushNote(fired > 1
        ? clsName + ' 连射 ' + fired + ' 发 · 命中 ' + nHit + ' 发（-' + dmgSum + ' HP）'
        : clsName + ' 命中 ' + target.name + '（-' + dmgSum + ' HP）');
      setEvent(nHit > 1 ? '连中 ' + nHit + ' 发！' : '命中！' + target.name + ' -' + dmgSum + ' HP');
      if (target.hp <= 0) {
        pushNote(target.name + ' 被击倒');
        setEvent('击倒 ' + target.name + '！');
        markKilled(target.id);          // 先记账：任务目标得知道自己死了
        spawnDrop(target);              // 人倒下的地方留一包弹药，强敌还可能带枪
        state.enemies = state.enemies.filter(function (e) { return e.id !== target.id; });
      }
    } else {
      pushNote(clsName + ' 射失（' + target.name + '，命中 ' + chance + '%' +
        (cover ? ' · 掩体 -' + Math.min(2, cover) * 15 : '') + '）');
      setEvent('射失…');
    }

    if (snap) {
      // 探身开火 = 主动把身形露出去，不管消不消音，附近都会察觉。
      // 但一回合就"露"这一回——打完一枪再补一枪，别人已经知道你在那儿了，警戒不再重复涨
      var snapNew = state.snapAlertTurn !== state.turn;
      state.snapAlertTurn = state.turn;
      if (snapNew) {
        state.alert = Math.min(ALERT_MAX, state.alert + 1);
        pushNote('探身开火：身形暴露（警戒 +1）');
      } else {
        pushNote('探身开火：人都已经露过了，警戒不再涨');
      }
      setEvent('探身开火！');
      for (var q = 0; q < state.enemies.length; q++) {
        var qe = state.enemies[q];
        if (qe.hp <= 0) continue;
        if (SOP.dist(qe, a) > 8) continue;
        qe.state = 'hunt';
        qe.lastSeen = { x: a.x, y: a.y };
        faceToward(qe, a.x, a.y);
      }
    }

    if (!w.silent && !snap) {
      for (var i = 0; i < state.enemies.length; i++) {
        var e = state.enemies[i];
        if (e.hp <= 0) continue;
        if (SOP.dist(e, target) <= 6 || SOP.dist(e, a) <= 6) {
          if (e.state === 'patrol') {
            e.state = 'alert';
            e.lastSeen = { x: a.x, y: a.y };
            faceToward(e, a.x, a.y);
          }
        }
      }
      // 枪声按回合记账：这一回合已经响过了，多打几枪也只是同一阵响动
      if (state.gunAlertTurn !== state.turn) {
        state.gunAlertTurn = state.turn;
        state.alert = Math.min(ALERT_MAX, state.alert + 1);
        pushNote('🔫 枪声惊动附近（警戒 +1，本回合已记账）');
      }
    }

    checkEnd();
    afterChange();
  }

  function afterChange() {
    if (!isHost) return;
    broadcast();
    render();
    updateUI();
  }

  /* 房主：原房间重开一局 —— 换新地图 / 新任务，名单沿用，开场动画照放 */
  function restartRound() {
    if (!isHost || !state) return;
    if (!state.over) { toast('这一局还没结束'); return; }

    /* 「结束本局」里被房主确认回不来的席位，重开时不再带进名单——
       否则新局第 1 回合他又挂在名单上、房主还得等他，等于白中止一次 */
    var seats = [], dropped = [];
    var gone = state.abandoned || [];
    for (var i = 0; i < state.agents.length; i++) {
      var old = state.agents[i];
      if (gone.indexOf(old.id) >= 0) dropped.push(old.id);
      else seats.push({ id: old.id, cls: old.cls });
    }

    state = buildWorld(Math.floor(Math.random() * 1000000000));
    for (var j = 0; j < seats.length; j++) addAgent(state, seats[j].id, seats[j].cls);

    uiTier = -1;
    shake.mag = 0;
    fxShots.length = 0;
    fxHits.length = 0;
    /* 日志只留一条：notes 上限 4 条，重开时刷两条容易把上一局的战况顶掉 */
    if (dropped.length) pushNote('新一局 · 已释放 ' + dropped.join('、') + ' 的席位，重新抽取任务');
    else pushNote('新一局 · 重新抽取任务');
    Net.send({ t: 'reset' });        // 先告诉客端"要重开了"，随后 broadcast 把新局推过去
    afterChange();
  }

  function checkEnd() {
    if (!state || state.over) return;
    syncKillTasks();                       // 关键目标死了先记账

    var alive = state.agents.filter(function (x) { return x.alive; });
    if (alive.length === 0) {
      state.over = 'lose';
      pushNote('✖ 全员阵亡 · 行动失败');
      setEvent('行动失败');
      return;
    }
    /* 警报拉满不再直接判负：枪战一热就强制结束太劝退。
       满格只是把全场钉在"猎杀"档（视野 +2、会主动围过来），
       走不走得掉交给玩家自己判断。 */
    /* 撤离规则：幸存者撤离 —— 活着的人全都在撤离点上就算撤出来了，
       阵亡的人不再参与判定（否则倒下一个就永远赢不了，只剩全灭判负）。
       死者的任务如果还没做完，同步算作由幸存者接手：见 missionLeft 的口径。 */
    var onObj = alive.length > 0;
    for (var i = 0; i < alive.length; i++) {
      if (alive[i].x !== state.objective.x || alive[i].y !== state.objective.y) { onObj = false; break; }
    }
    var lostCount = state.agents.length - alive.length;
    if (onObj) {
      // 撤离点不再是"站上去就赢"：任务没完，直升机不落地
      var lack = missionLeft();
      if (lack.count > 0) {
        if (state.objHintTurn !== state.turn) {
          state.objHintTurn = state.turn;
          pushNote('🚁 到撤离点了，但任务没完：还差 ' + missionNeedTxt(lack));
          setEvent('任务未完成，还不能撤');
        }
        return;
      }
      state.over = 'win';
      pushNote('✔ ' + (state.mission && state.mission.title ? state.mission.title + ' · ' : '') +
               (lostCount ? '幸存者撤离（阵亡 ' + lostCount + ' 人）· 任务完成' : '全员撤离 · 任务完成'));
      setEvent('任务完成！');
    }
  }

  /* ============================================================
     警戒分档 + 敌人搜索 / 增援
     ============================================================ */
  function alertTier() {
    var t = 0;
    if (!state) return 0;
    for (var i = 0; i < ALERT_TIERS.length; i++) {
      if (state.alert >= ALERT_TIERS[i].at) t = i;
    }
    return t;
  }

  /* 追到最后目击点却扑空了：别傻站着，原地翻一圈 */
  function startSearch(e) {
    e.state = 'search';
    e.searchLeft = 2 + Math.floor(Math.random() * 2);   // 2~3 回合
    e.lastSeen = null;
    pushNote('👁 ' + e.name + ' 在原地搜索（' + e.searchLeft + ' 回合）');
  }

  /* ---------------- 堵门 ----------------
     门一关上，追你的那位就进不来了。它不会傻站着撞门，
     而是退到门外侧站定、面朝门，等你推门露头的那一刻。
     ---------------------------------------- */
  function nearestClosedDoor(e, maxD, near) {
    if (!mapObj || !mapObj.doorCells) return null;
    var base = near || e;
    var best = null, bd = maxD + 1;
    for (var i = 0; i < mapObj.doorCells.length; i++) {
      var ci = mapObj.doorCells[i];
      var dx = ci % SOP.W, dy = (ci - dx) / SOP.W;
      if (!SOP.doorClosed(mapObj, dx, dy)) continue;
      var d = Math.max(Math.abs(dx - base.x), Math.abs(dy - base.y));
      if (d >= bd) continue;
      if (!doorSideFor(e, { x: dx, y: dy })) continue;   // 走不到门边就别选它
      bd = d; best = { x: dx, y: dy };
    }
    return best;
  }

  /* 门两侧里，离这个守卫近、又能站得住的那一格 */
  function doorSideFor(e, dc) {
    var N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    var best = null, bd = 999;
    for (var i = 0; i < 4; i++) {
      var nx = dc.x + N4[i][0], ny = dc.y + N4[i][1];
      if (!SOP.walkable(mapObj, nx, ny)) continue;
      var d = Math.max(Math.abs(nx - e.x), Math.abs(ny - e.y));
      if (d < bd) { bd = d; best = { x: nx, y: ny }; }
    }
    if (!best) return null;
    if (!SOP.findPath(mapObj, e.x, e.y, best.x, best.y)) return null;
    return best;
  }

  /* 门的另一侧（进屋那一格），用来看"门被推开就往里摸" */
  function doorInnerCell(dc, from) {
    var N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    var best = null, bd = -1;
    for (var i = 0; i < 4; i++) {
      var nx = dc.x + N4[i][0], ny = dc.y + N4[i][1];
      if (!SOP.walkable(mapObj, nx, ny)) continue;
      var d = Math.max(Math.abs(nx - from.x), Math.abs(ny - from.y));
      if (d > bd) { bd = d; best = { x: nx, y: ny }; }
    }
    return best;
  }

  function doorGuardedBy(dc) {
    for (var i = 0; i < state.enemies.length; i++) {
      var o = state.enemies[i];
      if (o.hp <= 0) continue;
      if (o.state !== 'block' || !o.blockDoor) continue;
      if (o.blockDoor.x === dc.x && o.blockDoor.y === dc.y) return true;
    }
    return false;
  }

  function startBlockDoor(e, dc) {
    if (!dc) return false;
    if (doorGuardedBy(dc)) return false;            // 一扇门一个人守着就够
    var side = doorSideFor(e, dc);
    if (!side) return false;
    e.state = 'block';
    e.blockDoor = { x: dc.x, y: dc.y };
    e.blockAt = { x: side.x, y: side.y };
    e.blockLeft = 3 + Math.floor(Math.random() * 3);   // 守 3~5 回合
    e.lastSeen = null;
    pushNote('🚪 ' + e.name + ' 堵到门口守着（' + e.blockLeft + ' 回合）');
    return true;
  }

  function doBlockDoor(e) {
    var dc = e.blockDoor;
    if (!dc || !SOP.inb(dc.x, dc.y) || mapObj.map[SOP.idx(dc.x, dc.y)] !== T.DOOR) {
      e.state = 'patrol'; e.wx = e.x; e.wy = e.y;
      return;
    }
    if (!SOP.doorClosed(mapObj, dc.x, dc.y)) {
      // 门被推开了：门口没人，进去看看
      var inner = doorInnerCell(dc, e);
      e.state = 'alert';
      e.lastSeen = inner || { x: dc.x, y: dc.y };
      pushNote('🚪 ' + e.name + ' 推门进了屋');
      return;
    }
    if (e.x === e.blockAt.x && e.y === e.blockAt.y) {
      faceToward(e, dc.x, dc.y);
      if (e.blockLeft-- <= 0) {
        e.state = 'patrol'; e.wx = e.x; e.wy = e.y;
        e.blockDoor = null; e.blockAt = null;
      }
      return;
    }
    if (!stepToward(e, e.blockAt.x, e.blockAt.y)) {
      e.state = 'patrol'; e.wx = e.x; e.wy = e.y;
      e.blockDoor = null; e.blockAt = null;
    }
  }

  function doSearch(e) {
    if (e.searchLeft-- <= 0) {
      // 翻完这一圈顺手把附近的门堵上 —— 这正是"守门口等你露头"的时机
      var dc = nearestClosedDoor(e, alertTier() >= 1 ? 8 : 6);
      var p = alertTier() >= 1 ? 0.85 : 0.35;
      if (dc && Math.random() < p && startBlockDoor(e, dc)) return;
      e.state = 'patrol';
      e.wx = e.x; e.wy = e.y;
      return;
    }
    // 一半原地转身，一半朝附近能走的格挪一步——挪不远，但足够把转角翻出来
    if (Math.random() < 0.45) {
      e.dir = ['n', 'e', 's', 'w'][Math.floor(Math.random() * 4)];
      return;
    }
    for (var t = 0; t < 14; t++) {
      var nx = e.x + Math.floor(Math.random() * 5) - 2;
      var ny = e.y + Math.floor(Math.random() * 5) - 2;
      if (!SOP.inb(nx, ny)) continue;
      if (Math.abs(nx - e.x) + Math.abs(ny - e.y) > 3) continue;
      if (!SOP.walkable(mapObj, nx, ny)) continue;
      stepToward(e, nx, ny);
      return;
    }
    e.dir = ['n', 'e', 's', 'w'][Math.floor(Math.random() * 4)];
  }

  /* 警戒到"增援"档：隔回合从离你最近的那头派一组人过来 */
  function tryReinforce() {
    if (!state || state.over) return;
    if (alertTier() < 2) return;                   // 警戒没到"增援"档就别派人
    if (state.enemies.length >= REINFORCE_CAP) return;
    if (state.turn - (state.lastReinforce || 0) < 2) return;   // 两回合最多来一波

    var best = null, bestD = -1;
    for (var t = 0; t < 240; t++) {
      var x = 2 + Math.floor(Math.random() * (SOP.W - 4));
      var y = 2 + Math.floor(Math.random() * (SOP.H - 4));
      if (!SOP.walkable(mapObj, x, y)) continue;
      var md = 99;
      for (var i = 0; i < state.agents.length; i++) {
        var a = state.agents[i];
        if (!a.alive) continue;
        md = Math.min(md, Math.abs(a.x - x) + Math.abs(a.y - y));
      }
      if (md > bestD) { bestD = md; best = { x: x, y: y }; }
    }
    if (!best || bestD < 9) return;                // 离得太近就这波不来了
    state.lastReinforce = state.turn;

    var roll = Math.random();
    var type = roll < 0.3 ? 'heavy' : (roll < 0.65 ? 'rifle' : 'grunt');
    var def = SOP.ENEMIES[type];
    var near = null;
    for (var j = 0; j < state.agents.length; j++) {
      var ag = state.agents[j];
      if (!ag.alive) continue;
      if (!near || SOP.dist(ag, best) < SOP.dist(near, best)) near = ag;
    }
    state.enemies.push({
      id: 'R' + (state.seq++),
      type: type, name: def.name,
      x: best.x, y: best.y,
      room: -1,
      hp: def.hp, maxHp: def.hp,
      view: def.view, range: def.range, dmg: def.dmg,
      armor: def.armor, armorLeft: def.armor,
      state: 'alert',
      dir: 'n',
      wx: best.x, wy: best.y,
      lastSeen: near ? { x: near.x, y: near.y } : null,
      reinf: true
    });
    pushNote('⚠ 增援抵达：' + def.name + ' 从地图另一头进来了');
    setEvent('增援来了！');
  }

  /* ============================================================
     回合结算（房主）
     ============================================================ */
  function endTurn() {
    if (!isHost || !state || state.over) return;

    /* 房主点「结算」本身就等于自己行动完毕：单人房不用先点一遍「行动完毕」 */
    for (var s1 = 0; s1 < state.agents.length; s1++) {
      if (state.agents[s1].alive && state.agents[s1].id === me.name) state.agents[s1].ready = true;
    }

    /* 席位空着（客端关掉页面 / 断线）时不能把房主卡死：
       结算前把这些席位托管掉，按「行动完毕」算，日志里写清楚谁被托管了。 */
    var absent = [];
    for (var ai = 0; ai < state.agents.length; ai++) {
      var bag2 = state.agents[ai];
      if (bag2.alive && bag2.absent && !bag2.ready) { bag2.ready = true; absent.push(bag2.id); }
    }
    if (absent.length) pushNote('🛠 已托管空席：' + absent.join('、') + '（按行动完毕结算）');

    if (!allReady()) {
      var waiting = state.agents.filter(function (x) { return x.alive && !x.ready; })
        .map(function (x) { return SOP.CLASSES[x.cls].name; });
      toast('还没结束行动：' + waiting.join('、'));
      /* 掉线消息不一定送得到（比如进程被直接杀掉），所以留个手动出口：
         房主可以把卡住的席位托管掉直接结算，不至于全场等人。 */
      el('btnForce').style.display = 'block';
      return;
    }
    el('btnForce').style.display = 'none';

    for (var i = 0; i < state.enemies.length; i++) {
      var e = state.enemies[i];
      if (e.hp <= 0) continue;

      // 被震爆手雷掀翻的：整个回合跳过
      if (e.stunLeft > 0) {
        e.stunLeft--;
        pushNote('💫 ' + e.name + ' 被震得站不起来 · 跳过这回合');
        continue;
      }

      // 闪光弹的余韵：视野归零，也开不了枪
      var blind = (e.blindLeft > 0);
      if (blind) {
        e.blindLeft--;
        pushNote('✨ ' + e.name + ' 还在捂着眼睛（视野归零，开不了枪）');
      }

      var eview = blind ? 0 : (e.view + ALERT_TIERS[alertTier()].view);
      var vis = SOP.visionCone(mapObj, e.x, e.y, e.dir, eview);
      filterSmoke(vis, e.x, e.y);          // 烟墙对敌人一样生效
      var spotted = null;
      for (var j = 0; j < state.agents.length; j++) {
        var ag = state.agents[j];
        if (ag.alive && vis[SOP.idx(ag.x, ag.y)]) { spotted = ag; break; }
      }
      if (spotted) {
        e.state = 'hunt';
        e.lastSeen = { x: spotted.x, y: spotted.y };
      }

      if (e.state === 'hunt' && spotted) {
        if (e.type === 'sniper') { doSniperTurn(e, spotted, blind); continue; }
        faceToward(e, spotted.x, spotted.y);
        var d = SOP.dist(e, spotted);
        if (!blind && d <= e.range && SOP.hasLOS(mapObj, e.x, e.y, spotted.x, spotted.y)) {
          // 打黑枪：被打的人当时看不见这个枪口，就把位置亮出来（两回合）
          var sv = SOP.visionSet(mapObj, spotted.x, spotted.y, VIEW);
          if (!sv[SOP.idx(e.x, e.y)]) {
            e.revealUntil = state.turn + 2;
            pushNote('⚠ ' + e.name + ' 从视野外开枪 · 位置标记 2 回合');
          }

          var eCover = SOP.coverBetween(mapObj, e.x, e.y, spotted.x, spotted.y);
          var hit = Math.random() * 100 < SOP.enemyHitChance(e, d, eCover);

          // 敌人的枪口也要看得见：几发之间错开 90ms，不然像激光齐射
          var esx = spotted.x, esy = spotted.y;
          if (!hit) {
            var evx = spotted.x - e.x, evy = spotted.y - e.y;
            var evlen = Math.sqrt(evx * evx + evy * evy) || 1;
            var eside = Math.random() < 0.5 ? -1 : 1;
            esx += (-evy / evlen) * 0.32 * eside;
            esy += (evx / evlen) * 0.32 * eside;
          }
          emitShot({
            x0: e.x, y0: e.y, x1: esx, y1: esy,
            hit: hit, gun: true, by: e.id, t: spotted.id,
            delay: (i % 6) * 90
          });

          if (hit) {
            spotted.hp -= e.dmg;
            pushNote(e.name + ' 击中 ' + SOP.CLASSES[spotted.cls].name + '（-' + e.dmg + ' HP）');
            setEvent('你被' + e.name + '命中 -' + e.dmg + ' HP');
            if (spotted.hp <= 0) {
              spotted.alive = false;
              spotted.hp = 0;
              pushNote(SOP.CLASSES[spotted.cls].name + ' 倒下');
              setEvent(SOP.CLASSES[spotted.cls].name + ' 倒下了');
            }
          } else {
            pushNote(e.name + ' 射失（目标 ' + SOP.CLASSES[spotted.cls].name + '）');
          }
        } else if (e.lastSeen) {
          // 追到最后目击点，人没了 —— 站住变搜索，别在原地当雕像
          if (e.x === e.lastSeen.x && e.y === e.lastSeen.y) startSearch(e);
          else if (!stepToward(e, e.lastSeen.x, e.lastSeen.y)) {
            // 追不过去：多半是刚被带上的门。那就退到门外侧守着他
            var cdc = nearestClosedDoor(e, 12, e.lastSeen);
            if (!cdc || !startBlockDoor(e, cdc)) startSearch(e);
          }
        } else {
          startSearch(e);
        }
      } else if (e.state === 'hunt') {
        // 狙击手不追人：人跑了就原地架着等下一个露头的
        if (e.type === 'sniper') { startSearch(e); continue; }
        // 目标从视野里溜了：接着摸向最后的目击点；摸不进去就守门外
        if (!e.lastSeen || (e.x === e.lastSeen.x && e.y === e.lastSeen.y)) startSearch(e);
        else if (!stepToward(e, e.lastSeen.x, e.lastSeen.y)) {
          var cdc0 = nearestClosedDoor(e, 12, e.lastSeen);
          if (!cdc0 || !startBlockDoor(e, cdc0)) startSearch(e);
        }
      } else if (e.state === 'alert') {
        if (!e.lastSeen) { e.state = 'patrol'; e.wx = e.x; e.wy = e.y; }
        else if (e.x === e.lastSeen.x && e.y === e.lastSeen.y) startSearch(e);
        else if (!stepToward(e, e.lastSeen.x, e.lastSeen.y)) {
          var cdc2 = nearestClosedDoor(e, 12, e.lastSeen);
          if (!cdc2 || !startBlockDoor(e, cdc2)) startSearch(e);
        }
      } else if (e.state === 'search') {
        doSearch(e);
      } else if (e.state === 'block') {
        doBlockDoor(e);
      } else {
        if (e.x === e.wx && e.y === e.wy) {
          // 警戒起来了：巡逻到点上先看看附近有没有能堵的门
          if (alertTier() >= 1 && Math.random() < 0.4 &&
              startBlockDoor(e, nearestClosedDoor(e, 6))) continue;
          var rmP = (e.room >= 0 && mapObj.rooms[e.room]) ? mapObj.rooms[e.room] : null;
          for (var g = 0; g < 80; g++) {
            var nx, ny;
            if (rmP) {
              nx = rmP.x + Math.floor(Math.random() * rmP.w);
              ny = rmP.y + Math.floor(Math.random() * rmP.h);
            } else {
              nx = 2 + Math.floor(Math.random() * (SOP.W - 4));
              ny = 2 + Math.floor(Math.random() * (SOP.H - 4));
            }
            if (SOP.walkable(mapObj, nx, ny)) { e.wx = nx; e.wy = ny; break; }
          }
        }
        stepToward(e, e.wx, e.wy);
      }
    }

    var exposed = [];
    for (var k = 0; k < state.enemies.length; k++) {
      var en = state.enemies[k];
      if (en.hp <= 0) continue;
      var ev = SOP.visionCone(mapObj, en.x, en.y, en.dir, en.view);
      filterSmoke(ev, en.x, en.y);
      for (var q = 0; q < state.agents.length; q++) {
        var a2 = state.agents[q];
        if (a2.alive && ev[SOP.idx(a2.x, a2.y)]) {
          var nm = SOP.CLASSES[a2.cls].name;
          if (exposed.indexOf(nm) < 0) exposed.push(nm);
        }
      }
    }
    if (exposed.length) {
      state.alert = Math.min(ALERT_MAX, state.alert + exposed.length);
      state.calm = 0;                                  // 被看见一次，安静计时清零
      pushNote('⚠ 暴露：' + exposed.join('、') + '（警戒 +' + exposed.length + '）');
    } else if (state.alert > 0) {
      // 还有人在追你 / 在翻你刚才的位置，警戒就不会自己退
      var stillHunting = false;
      for (var hh = 0; hh < state.enemies.length; hh++) {
        var he = state.enemies[hh];
        if (he.hp > 0 && he.state !== 'patrol') { stillHunting = true; break; }
      }
      if (stillHunting) {
        state.calm = 0;                                // 外面还有人找你，这会儿不算安静
        pushNote('回合 ' + state.turn + ' 结算：没人看见你，但外面还在找（警戒维持 ' + state.alert + '/' + ALERT_MAX + '）');
      } else {
        // 安静是要攒的：连着 CALM_TURNS 个回合没惊动任何人，警戒才退一格
        state.calm = (state.calm || 0) + 1;
        if (state.calm >= CALM_TURNS) {
          state.calm = 0;
          state.alert = Math.max(0, state.alert - 1);
          pushNote('回合 ' + state.turn + ' 结算：安静了 ' + CALM_TURNS + ' 回合 · 警戒 -1（' + state.alert + '/' + ALERT_MAX + '）');
        } else {
          pushNote('回合 ' + state.turn + ' 结算：暂时没人注意（再安静 ' + (CALM_TURNS - state.calm) + ' 回合警戒 -1）');
        }
      }
    } else {
      pushNote('回合 ' + state.turn + ' 结算：没有暴露 · 警戒已清空');
    }

    // 肾上腺素的账要在新回合前结清：透支的那 1 点血躲不掉
    for (var d9 = 0; d9 < state.agents.length; d9++) {
      var ad = state.agents[d9];
      if (!ad.alive || !ad.adrenDrain) continue;
      var n9 = ad.adrenDrain;
      ad.adrenDrain = 0;
      ad.hp -= n9;
      pushNote('💉 肾上腺素反噬：' + SOP.CLASSES[ad.cls].name + ' -' + n9 + ' HP（剩 ' + Math.max(0, ad.hp) + '）');
      if (ad.hp <= 0) {
        ad.hp = 0;
        ad.alive = false;
        pushNote(SOP.CLASSES[ad.cls].name + ' 倒下');
        setEvent(SOP.CLASSES[ad.cls].name + ' 倒下了');
      }
    }

    for (var r = 0; r < state.agents.length; r++) {
      if (state.agents[r].alive) {
        state.agents[r].ap = AP_MAX;
        state.agents[r].ready = false;
        state.agents[r].forced = 0;       // 房主托管只管上一回合，别赖到这一回合来
        state.agents[r].peek = null;      // 新回合，探出去的头先收回来
        state.agents[r].peekUsed = false;
      }
    }
    state.loadoutLocked = true;           // 第一回合过去，装备就不能再换了
    state.turn++;
    // 烟散：过了生效回合就从地图上抹掉
    if (state.smokes && state.smokes.length) {
      var kept = [];
      for (var sm = 0; sm < state.smokes.length; sm++) {
        if (state.smokes[sm].untilTurn >= state.turn) kept.push(state.smokes[sm]);
      }
      if (kept.length < state.smokes.length) pushNote('💨 烟散了');
      state.smokes = kept;
    }
    tryReinforce();      // 警戒到"增援"档，双数回合会有人从另一头摸进来

    checkEnd();
    afterChange();
  }

  /* ---------------- 狙击手 ----------------
     一回合只干一件事：架枪瞄准，或者对着已经瞄好的格子扣扳机。
     瞄的是格子不是人——目标挪开这一枪就空了，然后重新架。逼你别站着不动。
     ---------------------------------------- */
  function doSniperTurn(e, spotted, blind) {
    var d = SOP.dist(e, spotted);
    var inRange = d <= e.range && SOP.hasLOS(mapObj, e.x, e.y, spotted.x, spotted.y);
    var aimed = e.aim && e.aim.x === spotted.x && e.aim.y === spotted.y;

    if (!blind && aimed && inRange) {
      faceToward(e, spotted.x, spotted.y);
      var cover = SOP.coverBetween(mapObj, e.x, e.y, spotted.x, spotted.y);
      var chance = Math.max(72, SOP.enemyHitChance(e, d, cover) + 18);
      var hit = Math.random() * 100 < chance;
      var esx = spotted.x, esy = spotted.y;
      if (!hit) {
        var vx = spotted.x - e.x, vy = spotted.y - e.y;
        var vl = Math.sqrt(vx * vx + vy * vy) || 1;
        var side = Math.random() < 0.5 ? -1 : 1;
        esx += (-vy / vl) * 0.55 * side;
        esy += (vx / vl) * 0.55 * side;
      }
      // 看不见枪口就被打：把它的位置亮出来，跟普通敌人一个待遇
      var sv = SOP.visionSet(mapObj, spotted.x, spotted.y, VIEW);
      if (!sv[SOP.idx(e.x, e.y)]) {
        e.revealUntil = state.turn + 2;
        pushNote('⚠ ' + e.name + ' 从视野外开的枪 · 位置标记 2 回合');
      }

      emitShot({ x0: e.x, y0: e.y, x1: esx, y1: esy,
                 hit: hit, gun: true, by: e.id, t: spotted.id, delay: 90 });

      var nm = SOP.CLASSES[spotted.cls].name;
      if (hit) {
        spotted.hp -= e.dmg;
        pushNote('🎯 ' + e.name + ' 一枪命中 ' + nm + '（-' + e.dmg + ' HP）');
        setEvent('狙击手命中 -' + e.dmg + ' HP');
        if (spotted.hp <= 0) {
          spotted.hp = 0;
          spotted.alive = false;
          pushNote(nm + ' 倒下');
          setEvent(nm + ' 倒下了');
        }
      } else {
        pushNote('🎯 ' + e.name + ' 这一枪打空了 · ' + nm + ' 挪开了');
      }
      e.aim = null;
      e.lastSeen = { x: spotted.x, y: spotted.y };
      return;
    }

    // 没瞄好 / 目标刚换位置：重新架枪，红线指到格子上
    faceToward(e, spotted.x, spotted.y);
    e.lastSeen = { x: spotted.x, y: spotted.y };
    if (blind) return;                     // 被闪光晃着，架不稳
    e.aim = { x: spotted.x, y: spotted.y, turn: state.turn };
    pushNote('🎯 ' + e.name + ' 架起枪，红线对准 ' + SOP.CLASSES[spotted.cls].name +
             ' 脚下的格子 · 移动就能躲');
    setEvent('被狙击手瞄上了 · 移动可躲');
  }

  function faceToward(e, tx, ty) {
    var dv = SOP.dirOf(tx - e.x, ty - e.y);
    if (dv) e.dir = dv;
  }

  function stepToward(e, tx, ty) {
    var res = SOP.findPath(mapObj, e.x, e.y, tx, ty);
    if (res && res.path.length) {
      var nx = res.path[0][0], ny = res.path[0][1];
      // 特工占着的格子不踩上去（免得两个单位叠在一块）
      for (var i = 0; i < state.agents.length; i++) {
        var ag = state.agents[i];
        if (ag.alive && ag.x === nx && ag.y === ny) {
          faceToward(e, nx, ny);
          return true;                  // 不是没路，只是人堵在那儿
        }
      }
      faceToward(e, nx, ny);
      e.x = nx;
      e.y = ny;
      return true;
    }
    faceToward(e, tx, ty);
    return false;
  }

  /* ============================================================
     玩家操作
     ============================================================ */
  /* 目标在另一个房间、而那个房间的门是关着的 —— 九成是门挡的 */
  function likelyDoorBlocked(a, tx, ty) {
    if (!mapObj || !mapObj.roomOf) return false;
    var ri = mapObj.roomOf[SOP.idx(tx, ty)];
    var ri2 = mapObj.roomOf[SOP.idx(a.x, a.y)];
    if (ri < 0 || ri === ri2) return false;
    var rm = mapObj.rooms[ri];
    if (!rm) return false;
    for (var x = rm.x - 1; x <= rm.x + rm.w; x++) {
      for (var y = rm.y - 1; y <= rm.y + rm.h; y++) {
        if (!SOP.inb(x, y)) continue;
        if (mapObj.map[SOP.idx(x, y)] !== T.DOOR) continue;
        if (SOP.doorClosed(mapObj, x, y)) return true;
      }
    }
    return false;
  }

  function doMove(tx, ty) {
    if (!state || !mapObj || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;

    if (!SOP.walkable(mapObj, tx, ty)) {
      if (mapObj.map[SOP.idx(tx, ty)] === T.DOOR && SOP.doorClosed(mapObj, tx, ty)) {
        // 走路不会顺手把门推开：开关门是独立动作，按 E 或点门
        toast('门关着 · 按 E 开关门' + DOOR_AP_BTN);
        return;
      }
      if (SOP.vaultable(mapObj, tx, ty)) toast('桌上站不住，得翻到对面去');
      else toast('那里翻不过去（高柜/机柜）');
      return;
    }
    var res = SOP.findPath(mapObj, mine.x, mine.y, tx, ty);
    if (!res) {
      toast(likelyDoorBlocked(mine, tx, ty)
        ? '路不通：中间有扇关着的门（走到门口点一下就能开）'
        : '没有通路');
      return;
    }
    if (res.cost > mine.ap) {
      toast(res.vaults > 0
        ? 'AP 不足（翻障碍要 ' + res.cost + ' 点，剩 ' + mine.ap + '）'
        : 'AP 不足（需 ' + res.cost + '，剩 ' + mine.ap + '）');
      return;
    }

    if (isHost) hostMove(mine, { x: tx, y: ty });
    else Net.send({ t: 'action', act: 'move', by: me.name, x: tx, y: ty });
  }

  function doAttack(tx, ty) {
    if (!state || !mapObj || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;

    var wk = SOP.currentWeapon(mine);
    var snap = !!mine.peek;
    var from = snap ? mine.peek : mine;
    var d = SOP.dist(from, { x: tx, y: ty });
    if (snap) {
      if (d > peekRange(wk)) {
        toast('探身开火只有 ' + peekRange(wk) + ' 格射程（现在 ' + d + ' 格）');
        return;
      }
    } else if (SOP.hitChance(wk, d) <= 0) {
      toast('超出射程（' + SOP.WEAPONS[wk].name + '）'); return;
    }
    if (!SOP.hasLOS(mapObj, from.x, from.y, tx, ty)) { toast('看不见目标'); return; }
    var apNeed = snap ? 0 : (SOP.shotApCost ? SOP.shotApCost(wk) : 1);
    if (!snap && mine.ap < apNeed) {
      var why = (wk === 'awm' && mine.ap >= 1) ? 'AWM 拉栓换位要多 1 AP（共 ' + apNeed + ' AP）' : 'AP 不足';
      toast(peekOptions(mine).length ? why + '（按 Q 探头就能开这一枪）' : why);
      return;
    }
    if (SOP.WEAPONS[wk].slot === 'gun' && mine[mine.wslot].mag <= 0) {
      toast('弹匣空了，先换弹');
      return;
    }

    if (isHost) hostAttack(mine, { tx: tx, ty: ty });
    else Net.send({ t: 'action', act: 'attack', by: me.name, tx: tx, ty: ty });
  }

  /* WASD 单步移动：一格一按，翻桌子照样吃 AP */
  var lastStepAt = 0;
  function doStep(dx, dy) {
    if (!state || !mapObj || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;

    var tx = mine.x + dx, ty = mine.y + dy;
    if (!SOP.inb(tx, ty)) return;
    if (findEnemyAt(tx, ty)) { toast('那儿站着人'); return; }
    if (!SOP.walkable(mapObj, tx, ty)) {
      if (mapObj.map[SOP.idx(tx, ty)] === T.DOOR && SOP.doorClosed(mapObj, tx, ty)) {
        toast('门关着 · 按 E 开关门' + DOOR_AP_BTN);
        return;
      }
      toast('走不过去（墙）');
      return;
    }

    var cost = SOP.moveCost(mapObj, tx, ty);
    if (cost > mine.ap) { toast('AP 不足（这格要 ' + cost + '，剩 ' + mine.ap + '）'); return; }

    if (!isHost) {
      Net.send({ t: 'action', act: 'move', by: me.name, x: tx, y: ty });
      return;
    }
    hostMove(mine, { x: tx, y: ty });
  }

  function tryStep(dx, dy) {
    var now = Date.now();
    if (now - lastStepAt < STEP_MS) return;  // 按住时别一口气冲出半张地图（节奏和走路动画一致）
    lastStepAt = now;
    doStep(dx, dy);
  }

  function doPeek() {
    if (!state || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;
    if (mine.peek) { toast('已经在探头了'); return; }
    if (mine.ap > 0) { toast('行动点还够，先把该走的走完'); return; }
    if (mine.peekUsed) { toast('这回合已经探身开过火了'); return; }
    if (!peekOptions(mine).length) { toast('这儿没有墙角也没有门框，探不出去'); return; }
    if (isHost) hostPeek(mine);
    else Net.send({ t: 'action', act: 'peek', by: me.name });
  }

  function doUnpeek() {
    if (!state || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive || !mine.peek) return;
    if (isHost) hostUnpeek(mine);
    else Net.send({ t: 'action', act: 'unpeek', by: me.name });
  }

  function doSwap(slot) {
    if (!state || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive || mine.wslot === slot) return;
    if (slot === 'loot' && !mine.loot) { toast('身上还没缴获到枪'); return; }
    if (isHost) hostSwap(mine, { slot: slot });
    else Net.send({ t: 'action', act: 'swap', by: me.name, slot: slot });
  }

  function doReload() {
    if (!state || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;
    if (isHost) hostReload(mine);
    else Net.send({ t: 'action', act: 'reload', by: me.name });
  }

  /* ---------------- 道具 ----------------
     投掷类先按一下"端着"，再点地图选落点；自用类按了就直接吃。
     ---------------------------------------- */
  var aimItem = -1;

  function doItem(idx) {
    if (!state || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;
    var it = (mine.items || [])[idx];
    if (!it || it.left <= 0) { toast('这一格道具用完了'); return; }
    var def = SOP.ITEMS[it.key];
    if (!def) return;
    if (mine.ap < def.ap) { toast(def.name + ' 要 ' + def.ap + ' AP，不够'); return; }

    if (def.kind === 'throw') {
      if (aimItem === idx) { aimItem = -1; toast('收回 ' + def.name); updateUI(); return; }
      aimItem = idx;
      toast(def.name + ' · 点 ' + def.range + ' 格内的地面投出去 · 波及 ' + def.r + ' 格 半径（再按一次 / Esc 取消）');
      updateUI();
      return;
    }
    aimItem = -1;
    sendItem(idx, mine.x, mine.y);
  }

  function sendItem(idx, x, y) {
    var mine = myAgent();
    if (!mine) return;
    if (isHost) hostItem(mine, { idx: idx, x: x, y: y });
    else Net.send({ t: 'action', act: 'item', by: me.name, idx: idx, x: x, y: y });
  }

  /* ---------------- 战前准备 ---------------- */
  var equip = { primary: null, secondary: null, items: [] };

  function canEquip() {
    var mine = myAgent();
    return !!mine && mine.alive && state && !state.over &&
           state.turn === 1 && !state.loadoutLocked;
  }

  function openEquip() {
    var mine = myAgent();
    if (!mine) return;
    if (!canEquip()) { toast('装备已经定死了（开过枪或过了第一回合）'); return; }
    equip = {
      primary: mine.primary ? mine.primary.key : SOP.CLASSES[mine.cls].primary,
      secondary: mine.secondary ? mine.secondary.key : SOP.CLASSES[mine.cls].secondary,
      items: (mine.items || []).map(function (x) { return x.key; })
    };
    while (equip.items.length < SOP.ITEM_SLOTS) equip.items.push(null);
    paintEquip();
    el('equipPanel').className = 'on';
  }

  function closeEquip() { el('equipPanel').className = ''; }

  function paintEquip() {
    var mine = myAgent();
    var pBox = el('epPrimary'), sBox = el('epSecondary'), iBox = el('epItems');
    if (!mine || !pBox) return;

    pBox.innerHTML = '';
    SOP.primaryList().forEach(function (k) {
      var w = SOP.WEAPONS[k];
      var b = document.createElement('button');
      b.className = 'ep-btn' + (equip.primary === k ? ' on' : '');
      b.innerHTML = '<b>' + w.name + '</b><small>射程 ' + w.range + ' · 伤害 ' + w.dmg +
                    ' · 弹匣 ' + w.mag + ' / 备弹 ' + w.reserve +
                    ((SOP.shotApCost ? SOP.shotApCost(k) : 1) > 1 ? ' · 开火 ' + SOP.shotApCost(k) + ' AP' : '') +
                    (w.burst ? ' · 连射 1~3' : '') + '</small>';
      b.onclick = function () { equip.primary = k; paintEquip(); };
      pBox.appendChild(b);
    });

    sBox.innerHTML = '';
    SOP.secondaryList().forEach(function (k) {
      var w = SOP.WEAPONS[k];
      var b = document.createElement('button');
      b.className = 'ep-btn' + (equip.secondary === k ? ' on' : '');
      b.innerHTML = '<b>' + w.name + '</b><small>射程 ' + w.range + ' · 伤害 ' + w.dmg +
                    ' · 弹匣 ' + w.mag + ' / 备弹 ' + w.reserve + (w.silent ? ' · 消音' : '') + '</small>';
      b.onclick = function () { equip.secondary = k; paintEquip(); };
      sBox.appendChild(b);
    });

    iBox.innerHTML = '';
    SOP.ITEM_ORDER.forEach(function (k) {
      var it = SOP.ITEMS[k];
      var n = 0;
      for (var i = 0; i < equip.items.length; i++) if (equip.items[i] === k) n++;
      var b = document.createElement('button');
      b.className = 'ep-btn' + (n ? ' on' : '');
      b.innerHTML = '<b>' + it.name + (n ? ' ×' + n : '') + '</b><small>' + it.desc +
                    (it.ap ? ' · ' + it.ap + ' AP' : ' · 免费') + '</small>';
      b.onclick = function () {
        var at = equip.items.indexOf(k);
        if (at >= 0) { equip.items[at] = null; }
        else {
          var empty = equip.items.indexOf(null);
          if (empty < 0) { toast('两个槽都占着了，先点掉一个'); return; }
          equip.items[empty] = k;
        }
        paintEquip();
      };
      iBox.appendChild(b);
    });

    var bag = equip.items.filter(function (x) { return !!x; })
      .map(function (x) { return SOP.ITEMS[x].name; });
    el('epBag').textContent = bag.length ? ('背包：' + bag.join('、') +
      (bag.length < SOP.ITEM_SLOTS ? '（还有一个空槽）' : '')) : '背包：空手（也能上，就是别后悔）';
  }

  function submitEquip() {
    var pickItems = equip.items.filter(function (x) { return !!x; });
    var pick = { primary: equip.primary, secondary: equip.secondary, items: pickItems };
    if (isHost) {
      hostEquip(myAgent(), pick);
      closeEquip();
    } else {
      Net.send({ t: 'action', act: 'equip', by: me.name,
                 primary: pick.primary, secondary: pick.secondary, items: pick.items });
      closeEquip();
    }
  }

  function doReady() {
    if (!state || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;
    var v = !mine.ready;
    if (isHost) { mine.ready = v; afterChange(); }
    else Net.send({ t: 'action', act: 'ready', by: me.name, value: v });
  }

  /* ============================================================
     渲染
     ============================================================ */
  var COL = {
    concrete: '#2b3644',
    carpet:   '#33383f',
    machine:  '#22303f',
    wall:     '#1a2634',
    wallTop:  '#55708f',
    wallSide: '#2b3d52'
  };

  /* ---------------- 烟墙 ----------------
     只挡视线：不挡人、不挡子弹，也不挡投掷线路。
     而且是对等的——敌人看不进来，你在烟里也一样看不出去。
     ---------------------------------------- */
  function activeSmokes() {
    if (!state || !state.smokes) return [];
    var out = [];
    for (var i = 0; i < state.smokes.length; i++) {
      var s = state.smokes[i];
      if (state.turn <= s.untilTurn) out.push(s);
    }
    return out;
  }

  function smokeCells() {
    var list = activeSmokes(), cells = null;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      for (var dy = -s.r; dy <= s.r; dy++) {
        for (var dx = -s.r; dx <= s.r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) > s.r) continue;   // 方形烟团，和闪光/震爆的波及判定一致
          var x = s.x + dx, y = s.y + dy;
          if (!SOP.inb(x, y)) continue;
          if (!cells) cells = {};
          cells[SOP.idx(x, y)] = true;
        }
      }
    }
    return cells;
  }

  function smokeBlocks(fromX, fromY, toX, toY, cells) {
    var line = SOP.lineCells(fromX, fromY, toX, toY);
    for (var i = 1; i < line.length; i++) {      // 起点那格不算，免得站在烟边把自己也糊了
      if (cells[SOP.idx(line[i][0], line[i][1])]) return true;
    }
    return false;
  }

  /* 把被烟挡住的可见格从视野集合里删掉 */
  function filterSmoke(vis, ox, oy) {
    var cells = smokeCells();
    if (!vis || !cells) return vis;
    for (var k in vis) {
      if (!vis.hasOwnProperty(k)) continue;
      var x = k % SOP.W, y = Math.floor(k / SOP.W);
      if (x === ox && y === oy) continue;
      if (smokeBlocks(ox, oy, x, y, cells)) delete vis[k];
    }
    return vis;
  }

  function ownVision() {
    var mine = myAgent();
    if (!mine || !mine.alive) return null;
    if (window.__REVEAL_ALL) {          // 调试开关：临时照亮全场，用来检查地图美术
      var all = {};
      for (var i = 0; i < SOP.W * SOP.H; i++) all[i] = true;
      return all;
    }
    var v = SOP.visionSet(mapObj, mine.x, mine.y, VIEW);
    filterSmoke(v, mine.x, mine.y);
    var pk = mine.peek;
    if (pk && typeof pk.x === 'number') {
      var pv = SOP.visionSet(mapObj, pk.x, pk.y, VIEW - 1);
      filterSmoke(pv, pk.x, pk.y);
      for (var k in pv) { if (pv.hasOwnProperty(k)) v[k] = true; }
    }
    return v;
  }

  /* ---------------- 移动动画：格子之间滑过去，而不是瞬移 ---------------- */
  function nowMs(ts) {
    if (typeof ts === 'number') return ts;
    if (typeof performance !== 'undefined' && performance.now) return performance.now();
    return Date.now();
  }

  function easeOut(t) { return t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.pow(1 - t, 2.2); }

  /* 逐格行走：不是从 A 直线滑到 B，而是顺着寻路路径一格一格挪过去。
     走三格就是真的走三格，不会中间穿墙划过去；以后换人形模型，
     腿的节奏直接挂在这一格一格上就行。 */
  var STEP_MS = 132;        // 一格走多久 —— 正好压住按键盘的节奏
  var camLastTs = 0;

  function walkPoint(d, now) {
    var pts = d.plan;
    if (!pts || !pts.length) return { x: d.gx, y: d.gy };

    var el = (now - d.t0) / STEP_MS;
    if (el < 0) el = 0;
    var i = Math.floor(el);

    if (i >= pts.length) {
      var last = pts[pts.length - 1];
      d.gx = last[0]; d.gy = last[1];
      return { x: d.gx, y: d.gy };
    }

    var to = pts[i];
    var from = (i === 0) ? { x: d.fx, y: d.fy } : { x: pts[i - 1][0], y: pts[i - 1][1] };
    var f = el - i;                    // 段内进度，匀速，一格一格踏
    return { x: from.x + (to[0] - from.x) * f, y: from.y + (to[1] - from.y) * f };
  }

  function planTo(d, u, now) {
    var cur = walkPoint(d, now);
    var res = mapObj ? SOP.findPath(mapObj, Math.round(cur.x), Math.round(cur.y), u.x, u.y) : null;
    var pts = (res && res.path && res.path.length) ? res.path : [[u.x, u.y]];
    d.fx = cur.x; d.fy = cur.y;        // 从当前视觉位置起步，不往回跳
    d.plan = pts;
    d.t0 = now;
    d.dest = u.x + ',' + u.y;
  }

  function unitPos(u, now) {
    var d = disp[u.id];
    if (!d) {
      d = disp[u.id] = { gx: u.x, gy: u.y, fx: u.x, fy: u.y, plan: null, t0: now, dest: u.x + ',' + u.y };
      return { x: u.x, y: u.y };
    }
    if (d.dest !== u.x + ',' + u.y) planTo(d, u, now);
    return walkPoint(d, now);
  }

  function clampNum(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  /* ---------------- 开火表现 ---------------- */
  function addShake(mag, dur) {
    var now = nowMs();
    // 连着开火别叠成地震：新旧幅度取个加权，保持"轻微"
    shake.mag = Math.min(9, Math.max(shake.mag * 0.55, mag));
    shake.t0 = now;
    shake.dur = dur || 240;
  }

  function shakeOffset(now) {
    if (shake.mag <= 0) return { x: 0, y: 0 };
    var k = (now - shake.t0) / shake.dur;
    if (k >= 1) { shake.mag = 0; return { x: 0, y: 0 }; }
    var a = shake.mag * Math.pow(1 - k, 1.7);   // 先猛地一抖，再快速收住
    // 两条不同频率的正弦叠一起：看起来是"抖"，不是规律性的左右摆
    return {
      x: Math.sin(now * 0.105) * a,
      y: Math.sin(now * 0.147 + 1.7) * a * 0.8
    };
  }

  function spawnShot(shot) {
    if (!shot) return;
    var t0 = nowMs() + (shot.delay || 0);
    var fly = shot.gun === false ? 90 : FX_FLY_MS;   // 匕首不用飞那么久
    fxShots.push({
      x0: shot.x0, y0: shot.y0, x1: shot.x1, y1: shot.y1,
      hit: !!shot.hit, gun: shot.gun !== false,
      by: shot.by || '', tgt: shot.t || '',
      fly: fly, t0: t0, land: 0,
      live: t0 + fly + FX_KEEP_MS + 40
    });
    if (fxShots.length > 48) fxShots.splice(0, fxShots.length - 48);

    if (shot.id && shot.id > fxSeen) fxSeen = shot.id;

    if (shot.gun !== false) {
      var mag = shot.hit ? 2.6 : 2.0;
      var mineShot = shot.by && shot.by === me.name;
      if (mineShot) mag += 0.8;                   // 自己开的枪，手上要有感觉
      else mag *= 0.72;                          // 别人的枪，远处听着就够了
      if (shot.t && shot.t === me.name) mag = 4.2; // 子弹是冲自己来的，这一下最重
      addShake(mag, 300);
    } else if (shot.by === me.name) {
      addShake(1.0, 180);
    }
  }

  /* 房主把这一发记进状态，客端拿到 fxLog 后各播各的 */
  function spawnBurst(b) {
    var now = nowMs();
    fxBursts.push({
      x: b.x, y: b.y, r: b.r || 2, kind: b.kind || 'flash',
      t0: now, live: now + FX_BURST_MS
    });
    if (fxBursts.length > 12) fxBursts.shift();
  }

  function emitBurst(b) {
    if (!b) return;
    b.id = ++fxSeq;
    b.burst = 1;
    if (state) {
      if (!state.fxLog) state.fxLog = [];
      state.fxLog.push(b);
      if (state.fxLog.length > FX_LOG_MAX) state.fxLog.splice(0, state.fxLog.length - FX_LOG_MAX);
    }
    spawnBurst(b);
  }

  function emitShot(shot) {
    if (!shot) return;
    shot.id = ++fxSeq;
    if (state) {
      if (!state.fxLog) state.fxLog = [];
      state.fxLog.push(shot);
      if (state.fxLog.length > FX_LOG_MAX) {
        state.fxLog.splice(0, state.fxLog.length - FX_LOG_MAX);
      }
    }
    spawnShot(shot);
  }

  /* ---------------- 烟墙 ----------------
     先铺一层把烟里的人糊掉，再叠几团慢慢晃的白雾。
     卡面本身是懂的：中心浓、边上淡，看起来才像烟不像灰方块。
     ---------------------------------------- */
  /* 离屏画一张柔边的烟团，每帧贴图就行，别一格一个硬圆 */
  var __smokeTex = null;
  function smokeTexture() {
    if (__smokeTex) return __smokeTex;
    var S = 128;
    var cv = document.createElement('canvas');
    cv.width = cv.height = S;
    var c2 = cv.getContext('2d');
    var g = c2.createRadialGradient(S / 2, S / 2, S * 0.04, S / 2, S / 2, S / 2);
    g.addColorStop(0, 'rgba(236,243,249,0.95)');
    g.addColorStop(0.42, 'rgba(214,224,234,0.62)');
    g.addColorStop(0.75, 'rgba(196,208,220,0.26)');
    g.addColorStop(1, 'rgba(190,203,216,0)');
    c2.fillStyle = g;
    c2.fillRect(0, 0, S, S);
    __smokeTex = cv;
    return cv;
  }

  /* 一团烟由哪些小烟团组成：一格一颗，位置和节奏只跟坐标有关，房主客机看到的是同一团 */
  function smokePuffs(s) {
    if (s._pf) return s._pf;
    var seed = (((s.x * 73856093) ^ (s.y * 19349663)) >>> 0) || 12345;
    function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }
    var arr = [];
    for (var dy = -s.r; dy <= s.r; dy++) {
      for (var dx = -s.r; dx <= s.r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) > s.r) continue;
        arr.push({
          ox: dx + (rnd() - 0.5) * 0.16,                       // 相对烟心的格偏移
          oy: dy + (rnd() - 0.5) * 0.16,
          ph: rnd() * Math.PI * 2,                             // 相位
          spd: (0.35 + rnd() * 0.55) * (rnd() < 0.5 ? -1 : 1), // 绕自己格心转的速度
          wob: 0.09 + rnd() * 0.11,                            // 晃动半径（格）
          sz: 0.84 + rnd() * 0.24,                             // 半径（格）
          br: 0.5 + rnd() * 0.8,                               // 呼吸速度
          al: 0.30 + rnd() * 0.16,                             // 基础浓度
          edge: Math.max(Math.abs(dx), Math.abs(dy)) / (s.r + 0.5)   // 0 中心 → 1 最外圈
        });
      }
    }
    s._pf = arr;
    return arr;
  }

  /* 圆角矩形路径（老浏览器没有 roundRect，自己画） */
  function smokeRoundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  /* 烟心里那块「还剩几回合」的小牌子：一个小钟表 + 数字，压在烟里也读得清 */
  function drawSmokeBadge(cx, cy, left, t) {
    var pulse = 0.5 + 0.5 * Math.sin(t * 2.6);
    var warn = left <= 1;
    var num = String(left);
    ctx.save();
    ctx.font = 'bold 12px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    var tw = ctx.measureText(num).width;
    var w = 27 + tw, h = 18;
    var x0 = cx - w / 2, y0 = cy - h / 2;

    ctx.globalAlpha = 0.92;
    ctx.fillStyle = 'rgba(16,22,29,0.74)';
    smokeRoundRect(x0, y0, w, h, 8);
    ctx.fill();
    ctx.globalAlpha = warn ? 0.55 + 0.40 * pulse : 0.30 + 0.22 * pulse;
    ctx.lineWidth = 1;
    ctx.strokeStyle = warn ? '#ffc26b' : '#cfe0ee';
    smokeRoundRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1, 7.5);
    ctx.stroke();

    // 小钟表：一个圈两根针，省得玩家以为这数字是别的什么
    var ix = x0 + 9.5, iy = cy;
    ctx.globalAlpha = warn ? 0.9 : 0.68;
    ctx.strokeStyle = warn ? '#ffc26b' : '#cfe0ee';
    ctx.beginPath();
    ctx.arc(ix, iy, 4.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(ix, iy - 2.5);
    ctx.lineTo(ix, iy);
    ctx.lineTo(ix + 2, iy + 1.2);
    ctx.stroke();

    ctx.globalAlpha = 1;
    ctx.fillStyle = warn ? '#ffd08a' : '#eef6ff';
    ctx.fillText(num, x0 + w - 9 - tw / 2, cy + 0.5);
    ctx.restore();
  }

  function drawSmoke(now) {
    var list = activeSmokes();
    if (!list.length) return;
    var C = SOP.CELL;
    var t = now * 0.001;              // 秒
    var tex = smokeTexture();

    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var cx = (s.x + 0.5) * C, cy = (s.y + 0.5) * C;
      var R = (s.r + 0.72) * C;

      // 整团烟被风推着轻轻晃两下，幅度不到半格
      var swayX = Math.sin(t * 0.53 + s.x * 0.9) * C * 0.055;
      var swayY = Math.cos(t * 0.41 + s.y * 1.1) * C * 0.045;
      var dx0 = cx + swayX, dy0 = cy + swayY;

      // ---- a. 底衬：一大张柔光，整体慢慢呼吸，保证烟里就是看不清东西 ----
      var breath = 1 + 0.035 * Math.sin(t * 0.85 + s.x * 0.7 + s.y * 1.3);
      ctx.globalAlpha = 0.27 + 0.05 * Math.sin(t * 1.1 + s.y * 0.8);
      ctx.drawImage(tex, dx0 - R * breath, dy0 - R * breath, R * 2 * breath, R * 2 * breath);

      // ---- b. 一格一颗的烟团：各自绕自己格心打转 + 呼吸，看起来像在翻而不是在抖 ----
      var puffs = smokePuffs(s);
      for (var p = 0; p < puffs.length; p++) {
        var q = puffs[p];
        var ang = q.ph + q.spd * t;
        var px = dx0 + (q.ox + Math.cos(ang) * q.wob) * C;
        var py = dy0 + (q.oy + Math.sin(ang) * q.wob) * C;
        var sz = q.sz * C * (1 + 0.08 * Math.sin(t * q.br + q.ph));
        var al = q.al * (1 - q.edge * 0.32) + 0.06 * Math.sin(t * q.br * 1.6 + q.ph);
        if (al <= 0.01) continue;
        ctx.globalAlpha = al;
        ctx.drawImage(tex, px - sz, py - sz, sz * 2, sz * 2);
      }

      // ---- c. 边缘飘丝：小烟点往外飘，边飘边淡，飘没了再从边上长出来 ----
      for (var w = 0; w < 7; w++) {
        var wa = (w / 7) * Math.PI * 2 + t * (0.18 + (w % 3) * 0.05);
        var u = (t * 0.26 + w * 0.31) % 1;
        var a2 = 0.17 * Math.sin(Math.PI * u);
        if (a2 <= 0.006) continue;
        var wr = (s.r + 0.05) * C + u * C * 1.05;
        var ws = C * (0.26 + 0.24 * u);
        ctx.globalAlpha = a2;
        ctx.drawImage(tex, dx0 + Math.cos(wa) * wr - ws, dy0 + Math.sin(wa) * wr * 0.92 - ws, ws * 2, ws * 2);
      }
      ctx.globalAlpha = 1;

      // ---- d. 中心标一下还能撑几回合，别让人以为是永久地形 ----
      var left = s.untilTurn - state.turn + 1;
      if (left > 0) drawSmokeBadge(cx, cy, left, t);
    }
  }

  /* ---------------- 狙击手瞄准线 ----------------
     看得见枪手：红线从枪口拉到你脚下那格。
     看不见枪手但你被瞄着：只在自己脚下画准星，不泄露它在哪。
     ---------------------------------------- */
  /* 有没有狙击手正瞄着这个格子 */
  function sniperOnMe(a) {
    if (!state || !state.enemies || !a) return false;
    for (var i = 0; i < state.enemies.length; i++) {
      var e = state.enemies[i];
      if (e.hp > 0 && e.type === 'sniper' && e.aim && e.aim.x === a.x && e.aim.y === a.y) return true;
    }
    return false;
  }

  function drawSniperAim(vis, now) {
    if (!state || !state.enemies) return;
    var C = SOP.CELL;
    var pulse = 0.5 + 0.5 * Math.sin(now * 0.006);
    var mine = myAgent();

    for (var i = 0; i < state.enemies.length; i++) {
      var e = state.enemies[i];
      if (e.hp <= 0 || e.type !== 'sniper' || !e.aim) continue;

      var ax = e.aim.x, ay = e.aim.y;
      var seen = !vis || !!vis[SOP.idx(e.x, e.y)];
      var onMe = mine && mine.alive && mine.x === ax && mine.y === ay;
      if (!seen && !onMe) continue;

      var cx2 = ax * C + C / 2, cy2 = ay * C + C / 2;
      ctx.save();

      if (seen) {
        ctx.setLineDash([5, 7]);
        ctx.strokeStyle = 'rgba(255,74,74,' + (0.30 + 0.30 * pulse).toFixed(2) + ')';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(e.x * C + C / 2, e.y * C + C / 2);
        ctx.lineTo(cx2, cy2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(255,120,120,' + (0.55 + 0.35 * pulse).toFixed(2) + ')';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(e.x * C + C / 2, e.y * C + C / 2, C * 0.42, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 呼吸的外圈
      ctx.strokeStyle = 'rgba(255,96,96,' + (0.18 + 0.24 * pulse).toFixed(2) + ')';
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(cx2, cy2, C * 0.50, 0, Math.PI * 2); ctx.stroke();

      // 四角括号：比画个圆更不会被自己的图标挡住
      var r0 = C * 0.46, t0 = C * 0.16;
      ctx.strokeStyle = 'rgba(255,86,86,' + (0.70 + 0.30 * pulse).toFixed(2) + ')';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(cx2 - r0, cy2 - r0 + t0); ctx.lineTo(cx2 - r0, cy2 - r0); ctx.lineTo(cx2 - r0 + t0, cy2 - r0);
      ctx.moveTo(cx2 + r0 - t0, cy2 - r0); ctx.lineTo(cx2 + r0, cy2 - r0); ctx.lineTo(cx2 + r0, cy2 - r0 + t0);
      ctx.moveTo(cx2 + r0, cy2 + r0 - t0); ctx.lineTo(cx2 + r0, cy2 + r0); ctx.lineTo(cx2 + r0 - t0, cy2 + r0);
      ctx.moveTo(cx2 - r0 + t0, cy2 + r0); ctx.lineTo(cx2 - r0, cy2 + r0); ctx.lineTo(cx2 - r0, cy2 + r0 - t0);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawFx(now, vis) {
    var C = SOP.CELL, i;
    function seen(x, y) {
      if (!vis) return true;
      return !!vis[SOP.idx(Math.round(x), Math.round(y))];
    }

    // 1) 弹道：前面亮、后面淡的一小截，头是个亮点
    for (i = fxShots.length - 1; i >= 0; i--) {
      var f = fxShots[i];
      if (now > f.live) { fxShots.splice(i, 1); continue; }
      if (f.t0 > now) continue;
      if (!seen(f.x0, f.y0) && !seen(f.x1, f.y1)) continue;   // 看不见就别隔着黑幕显形

      var t = Math.min(1, (now - f.t0) / f.fly);
      var e = easeOut(t);
      var dx = f.x1 - f.x0, dy = f.y1 - f.y0;
      var hx = (f.x0 + dx * e) * C + C / 2;
      var hy = (f.y0 + dy * e) * C + C / 2;

      if (f.gun) {
        var fade = t < 1 ? 1 : Math.max(0, 1 - (now - f.t0 - f.fly) / FX_KEEP_MS);
        var tailT = Math.max(0, e - 0.55);       // 尾巴拖长一点，才看得出是"飞过去"
        var tx2 = (f.x0 + dx * tailT) * C + C / 2;
        var ty2 = (f.y0 + dy * tailT) * C + C / 2;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = 'rgba(255,168,60,' + (0.30 * fade) + ')';
        ctx.lineWidth = 7;
        ctx.beginPath(); ctx.moveTo(tx2, ty2); ctx.lineTo(hx, hy); ctx.stroke();
        ctx.strokeStyle = 'rgba(255,196,92,' + (0.72 * fade) + ')';
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(tx2, ty2); ctx.lineTo(hx, hy); ctx.stroke();
        ctx.strokeStyle = 'rgba(255,250,226,' + (0.95 * fade) + ')';
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(tx2, ty2); ctx.lineTo(hx, hy); ctx.stroke();
        ctx.fillStyle = 'rgba(255,244,196,' + fade + ')';
        ctx.beginPath(); ctx.arc(hx, hy, 3, 0, Math.PI * 2); ctx.fill();

        // 枪口火光：出膛那一下才有
        if (t < 0.3) {
          var mf = 1 - t / 0.3;
          var mx = f.x0 * C + C / 2, my = f.y0 * C + C / 2;
          ctx.fillStyle = 'rgba(255,214,120,' + (0.70 * mf) + ')';
          ctx.beginPath(); ctx.arc(mx, my, 3.5 + 9 * mf, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = 'rgba(255,255,240,' + (0.90 * mf) + ')';
          ctx.beginPath(); ctx.arc(mx, my, 1.6 + 2.5 * mf, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }

      // 到点了才砸火花，而且只砸一次
      if (t >= 1 && !f.land) {
        f.land = now;
        fxHits.push({ x: f.x1, y: f.y1, t0: now, hit: f.hit, gun: f.gun });
      }
    }

    // 2) 命中 / 擦过去
    for (i = fxHits.length - 1; i >= 0; i--) {
      var h = fxHits[i];
      var age = now - h.t0;
      if (age > FX_HIT_MS) { fxHits.splice(i, 1); continue; }
      if (!seen(h.x, h.y)) continue;
      var k = age / FX_HIT_MS;
      var cx2 = h.x * C + C / 2, cy2 = h.y * C + C / 2;
      var col = h.hit ? '255,120,90' : '190,205,220';
      ctx.save();
      if (h.hit) {
        // 白热核心：刚打中那一下最亮，比圆环更抓眼
        var core = Math.max(0, 1 - k * 2.6);
        ctx.fillStyle = 'rgba(255,176,96,' + (0.42 * (1 - k)) + ')';
        ctx.beginPath(); ctx.arc(cx2, cy2, 10 + 16 * k, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(255,250,226,' + (0.95 * core) + ')';
        ctx.beginPath(); ctx.arc(cx2, cy2, 3 + 6.5 * core, 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = 'rgba(' + col + ',' + (0.85 * (1 - k)) + ')';
      ctx.lineWidth = 2.6 * (1 - k) + 0.6;
      ctx.beginPath(); ctx.arc(cx2, cy2, 4 + 20 * k, 0, Math.PI * 2); ctx.stroke();
      if (h.hit) {
        for (var sp2 = 0; sp2 < 4; sp2++) {
          var ang = sp2 * Math.PI / 2 + 0.6;
          var r0 = 4 + 12 * k, r1 = 9 + 24 * k;
          ctx.strokeStyle = 'rgba(255,214,150,' + (0.85 * (1 - k)) + ')';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(cx2 + Math.cos(ang) * r0, cy2 + Math.sin(ang) * r0);
          ctx.lineTo(cx2 + Math.cos(ang) * r1, cy2 + Math.sin(ang) * r1);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 3) 投掷物炸开：一圈冲击波 + 中心闪白
    for (i = fxBursts.length - 1; i >= 0; i--) {
      var bu = fxBursts[i];
      if (now > bu.live) { fxBursts.splice(i, 1); continue; }
      if (!seen(bu.x, bu.y)) continue;
      var bk = (now - bu.t0) / FX_BURST_MS;
      var bx = bu.x * C + C / 2, by = bu.y * C + C / 2;
      var ring = (bu.r + 0.5) * C * easeOut(Math.min(1, bk * 1.6));
      var glow = Math.max(0, 1 - bk * 1.4);
      var isStun = bu.kind === 'stun';
      ctx.save();
      // 中心那一下的白热
      ctx.fillStyle = isStun
        ? 'rgba(255,179,71,' + (0.55 * glow) + ')'
        : 'rgba(255,255,255,' + (0.65 * glow) + ')';
      ctx.beginPath(); ctx.arc(bx, by, 6 + 12 * glow, 0, Math.PI * 2); ctx.fill();
      // 冲击波圈
      ctx.strokeStyle = isStun
        ? 'rgba(255,140,60,' + (0.85 * (1 - bk)) + ')'
        : 'rgba(220,240,255,' + (0.9 * (1 - bk)) + ')';
      ctx.lineWidth = 3.2 * (1 - bk) + 0.8;
      ctx.beginPath(); ctx.arc(bx, by, ring, 0, Math.PI * 2); ctx.stroke();
      // 光晕：范围内那一层薄雾
      if (bk < 0.75) {
        ctx.fillStyle = isStun
          ? 'rgba(255,150,70,' + (0.16 * (1 - bk)) + ')'
          : 'rgba(230,245,255,' + (0.20 * (1 - bk)) + ')';
        ctx.beginPath(); ctx.arc(bx, by, ring, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
  }


  function updateCam(now, instant) {
    var mine = myAgent();
    if (!mine) return;
    var C = SOP.CELL;
    var p = unitPos(mine, now);
    var maxX = SOP.W * C - VW, maxY = SOP.H * C - VH;

    if (instant || !cam.ready) {
      cam.x = clampNum(p.x * C + C / 2 - VW / 2, 0, maxX);
      cam.y = clampNum(p.y * C + C / 2 - VH / 2, 0, maxY);
      cam.ready = true;
      camLastTs = now;
      return;
    }

    /* 死区：人站在画面正中这一圈里晃，镜头一动不动。
       只有走到圈边上，镜头才把画面轻轻往前推。
       这样挪一格不会带着整张地图抖一下，看久了也不晕。*/
    var dzx = VW * 0.13, dzy = VH * 0.13;
    var cx = cam.x + VW / 2, cy = cam.y + VH / 2;
    var ux = p.x * C + C / 2, uy = p.y * C + C / 2;
    var wantX = cam.x, wantY = cam.y;
    if (ux - cx > dzx) wantX = cam.x + (ux - dzx - cx);
    else if (ux - cx < -dzx) wantX = cam.x + (ux + dzx - cx);
    if (uy - cy > dzy) wantY = cam.y + (uy - dzy - cy);
    else if (uy - cy < -dzy) wantY = cam.y + (uy + dzy - cy);

    wantX = clampNum(wantX, 0, maxX);
    wantY = clampNum(wantY, 0, maxY);

    /* 按时间平滑，不按帧数。掉帧的时候也不会突然飘一下。*/
    var dt = (now - camLastTs) / 1000;
    camLastTs = now;
    if (!(dt > 0)) dt = 1 / 60;
    if (dt > 0.1) dt = 0.1;
    var k = 1 - Math.exp(-dt * 14);
    cam.x += (wantX - cam.x) * k;
    cam.y += (wantY - cam.y) * k;
    if (Math.abs(wantX - cam.x) < 0.12) cam.x = wantX;
    if (Math.abs(wantY - cam.y) < 0.12) cam.y = wantY;
  }

  function render(ts) {
    if (!state || !mapObj) return;
    var now = nowMs(ts);
    fxLastNow = now;
    frame++;

    var C = SOP.CELL;
    var vis = ownVision();

    // 视线之外再扩一圈：墙、家具这些"挡视线的实体"只要挨着可见格就露出来，
    // 否则走廊走到黑，玩家根本看不见房间轮廓
    var shown = null;
    if (vis) {
      shown = {};
      for (var vk in vis) {
        if (!vis.hasOwnProperty(vk)) continue;
        var vkn = +vk;
        var vx = vkn % SOP.W, vy = (vkn - vx) / SOP.W;
        // 关着的门是实心的：光不往门后渗，屋里就一直是黑的
        if (SOP.doorClosed(mapObj, vx, vy)) continue;
        for (var ddy = -1; ddy <= 1; ddy++) {
          for (var ddx = -1; ddx <= 1; ddx++) {
            var ax = vx + ddx, ay = vy + ddy;
            if (ax < 0 || ay < 0 || ax >= SOP.W || ay >= SOP.H) continue;
            shown[SOP.idx(ax, ay)] = true;
          }
        }
      }
    }

    // 记忆更新
    if (shown) {
      for (var key in shown) {
        if (shown.hasOwnProperty(key)) remember[key] = true;
      }
    }

    updateCam(now, false);

    // 只画镜头里这一片，屏幕外的格子不进渲染队列
    var x0 = Math.max(0, Math.floor(cam.x / C) - 1);
    var x1 = Math.min(SOP.W - 1, Math.ceil((cam.x + VW) / C) + 1);
    var y0 = Math.max(0, Math.floor(cam.y / C) - 1);
    var y1 = Math.min(SOP.H - 1, Math.ceil((cam.y + VH) / C) + 1);

    ctx.clearRect(0, 0, VW, VH);
    // 开火震动只晃画面（镜头），HUD 不跟着抖，读数字不会眼花
    var shk = shakeOffset(now);
    fxLastShk = shk;
    ctx.save();
    ctx.translate(-Math.round(cam.x) + Math.round(shk.x * 2) / 2,
                  -Math.round(cam.y) + Math.round(shk.y * 2) / 2);

    // ---- 1. 地板 ----
    for (var y = y0; y <= y1; y++) {
      for (var x = x0; x <= x1; x++) {
        drawFloor(x, y);
      }
    }

    // ---- 2. 家具 ----
    for (var p = 0; p < mapObj.props.length; p++) {
      var pr0 = mapObj.props[p];
      if (pr0.x + pr0.w < x0 || pr0.x > x1 || pr0.y + pr0.h < y0 || pr0.y > y1) continue;
      drawProp(pr0);
    }

    // ---- 3. 墙 ----
    for (var y2 = y0; y2 <= y1; y2++) {
      for (var x2 = x0; x2 <= x1; x2++) {
        var i2 = SOP.idx(x2, y2);
        if (mapObj.map[i2] === T.WALL) drawWall(x2, y2);
      }
    }

    // ---- 4. 门框 ----
    for (var y3 = y0; y3 <= y1; y3++) {
      for (var x3 = x0; x3 <= x1; x3++) {
        if (mapObj.map[SOP.idx(x3, y3)] === T.DOOR) drawDoor(x3, y3);
      }
    }

    // ---- 5. 敌视野（只画玩家看得见的部分）----
    if (vis) {
      for (var j = 0; j < state.enemies.length; j++) {
        var en = state.enemies[j];
        if (!vis[SOP.idx(en.x, en.y)]) continue;
        var ev = SOP.visionCone(mapObj, en.x, en.y, en.dir, en.view);
        filterSmoke(ev, en.x, en.y);
        ctx.fillStyle = en.state === 'hunt' ? 'rgba(255,60,60,0.20)' : 'rgba(255,93,93,0.11)';
        for (var kk in ev) {
          if (!ev.hasOwnProperty(kk)) continue;
          var kx = kk % SOP.W, ky = Math.floor(kk / SOP.W);
          if (kx < x0 || kx > x1 || ky < y0 || ky > y1) continue;
          ctx.fillRect(kx * C, ky * C, C, C);
        }
      }
    }

    // ---- 6. 迷雾 ----
    for (var y4 = y0; y4 <= y1; y4++) {
      for (var x4 = x0; x4 <= x1; x4++) {
        var i4 = SOP.idx(x4, y4);
        if (vis && vis[i4]) continue;
        // 墙 / 家具：挨着可见格就露出来（不穿透，只露实体本身）
        var solid = (mapObj.map[i4] === T.WALL) || (mapObj.propOf && mapObj.propOf[i4] >= 0);
        if (shown && solid && shown[i4]) continue;
        ctx.fillStyle = remember[i4] ? 'rgba(4,7,11,0.52)' : '#04070b';
        ctx.fillRect(x4 * C, y4 * C, C, C);
        if (!remember[i4]) {
          // 没扫过的区域铺一层极暗网格：是"还没看见"，不是"没画出来"
          ctx.strokeStyle = 'rgba(64,96,128,0.10)';
          ctx.lineWidth = 1;
          ctx.strokeRect(x4 * C + 0.5, y4 * C + 0.5, C - 1, C - 1);
        }
      }
    }

    // ---- 7. 走位预览（翻越格单独标色）----
    if (previewPath) {
      for (var q = 0; q < previewPath.length; q++) {
        var pvx = previewPath[q][0], pvy = previewPath[q][1];
        var vaulting = SOP.moveCost(mapObj, pvx, pvy) > 1;
        ctx.fillStyle = vaulting ? 'rgba(255,179,71,0.45)' : 'rgba(78,225,160,0.30)';
        ctx.fillRect(pvx * C + 12, pvy * C + 12, 16, 16);
        if (vaulting) {
          ctx.strokeStyle = 'rgba(255,179,71,0.9)';
          ctx.lineWidth = 2;
          ctx.strokeRect(pvx * C + 3, pvy * C + 3, C - 6, C - 6);
        }
      }
    }

    // ---- 8. 射程高亮 ----
    var mine = myAgent();
    if (mine && mine.alive && !state.over && vis) {
      var wk = SOP.currentWeapon(mine);
      for (var e2 = 0; e2 < state.enemies.length; e2++) {
        var tgt = state.enemies[e2];
        if (!vis[SOP.idx(tgt.x, tgt.y)]) continue;
        if (SOP.hitChance(wk, SOP.dist(mine, tgt)) > 0 &&
            SOP.hasLOS(mapObj, mine.x, mine.y, tgt.x, tgt.y)) {
          var pulse = 0.5 + 0.5 * Math.sin(frame * 0.15);
          ctx.strokeStyle = 'rgba(255,80,80,' + (0.45 + pulse * 0.55) + ')';
          ctx.lineWidth = 2;
          ctx.strokeRect(tgt.x * C + 3, tgt.y * C + 3, C - 6, C - 6);
        }
      }
    }

    // ---- 9. 目标点 ----
    if (state.objective) {
      var oi = SOP.idx(state.objective.x, state.objective.y);
      if (vis && vis[oi]) drawObjective(state.objective, 1);
      else if (remember[oi]) drawObjective(state.objective, 0.45);
    }

    // ---- 9.1 关键目标：只在看得见的时候金圈点名 ----
    if (state.mission && state.mission.tasks) {
      for (var kt = 0; kt < state.mission.tasks.length; kt++) {
        var tk = state.mission.tasks[kt];
        if (tk.kind !== 'kill' || tk.done) continue;
        for (var ke = 0; ke < state.enemies.length; ke++) {
          var kn = state.enemies[ke];
          if (kn.id !== tk.enemy) continue;
          if (!kn.hp) continue;
          var ki = SOP.idx(kn.x, kn.y);
          if (!vis || !vis[ki]) continue;
          drawKillMark(kn);
        }
      }
    }

    // ---- 9.2 任务物件：文件 / 终端 / 炸药 ----
    if (state.mission && state.mission.tasks) {
      var misAll = state.mission.tasks;
      for (var mm = 0; mm < misAll.length; mm++) {
        if (!misAll[mm].cells || !misAll[mm].cells.length) continue;
        var mt = misAll[mm];
        var mAlpha = 0;
        for (var mc = 0; mc < mt.cells.length; mc++) {
          var mci = SOP.idx(mt.cells[mc][0], mt.cells[mc][1]);
          if (vis && vis[mci]) { mAlpha = 1; break; }
          if (remember[mci]) mAlpha = Math.max(mAlpha, 0.42);
        }
        if (mAlpha > 0) drawMissionMark(mt, mAlpha);
      }
    }

    // ---- 9.4 巡逻路线：看得见的敌人，黄虚线指着它要去的地方 ----
    if (vis) {
      for (var pr2 = 0; pr2 < state.enemies.length; pr2++) {
        var pe = state.enemies[pr2];
        if (pe.hp <= 0) continue;
        if (!vis[SOP.idx(pe.x, pe.y)]) continue;
        if (pe.state !== 'patrol' || pe.wx === undefined) continue;
        drawPatrolRoute(pe);
      }
    }

    // ---- 9.5 偷袭标记：刚朝你打过黑枪、但你现在看不见的敌人 ----
    for (var rv = 0; rv < state.enemies.length; rv++) {
      var er = state.enemies[rv];
      if (er.hp <= 0) continue;
      if (typeof er.revealUntil !== 'number') continue;
      if (state.turn > er.revealUntil) continue;
      if (vis && vis[SOP.idx(er.x, er.y)]) continue;
      drawRevealMark(er.x, er.y);
    }

    // ---- 9.6 探头标记：从墙角/门框伸出去的那一格 ----
    var pme = myAgent();
    if (pme && pme.alive && pme.peek) drawPeekMark(pme);

    // ---- 9.7 脚边有能搜的东西：头顶飘 [F] ----
    drawUseHint();
    drawDrops(vis);

    // ---- 10. 单位（坐标是插值出来的，所以是"走"过去不是"跳"过去）----
    for (var n = 0; n < state.enemies.length; n++) {
      var ee = state.enemies[n];
      if (!vis || !vis[SOP.idx(ee.x, ee.y)]) continue;
      var ep = unitPos(ee, now);
      drawUnit(ep.x, ep.y, SOP.ENEMIES[ee.type].color, 1, ee.hp, ee.maxHp, true, false, ee.dir);
      if (ee.state === 'block') drawBlockMark(ep.x, ep.y);
    }
    // 队友先在烟底下画，自己留到烟层上面，免得一头扎进烟里找不着自己
    for (var a = 0; a < state.agents.length; a++) {
      var ag2 = state.agents[a];
      if (ag2.id === me.name) continue;
      var ai = SOP.idx(ag2.x, ag2.y);
      var seen = vis && vis[ai];
      var ap2 = unitPos(ag2, now);
      if (!ag2.alive) {
        if (seen || remember[ai]) drawUnit(ap2.x, ap2.y, '#2a3542', 0.9, 0, 1, false, false);
        continue;
      }
      if (!seen) continue;
      drawUnit(ap2.x, ap2.y, SOP.CLASSES[ag2.cls].color, 0.9, ag2.hp, ag2.maxHp, false, false);
    }

    // ---- 10.4 烟墙 ----
    drawSmoke(now);

    var meAg = myAgent();
    if (meAg) {
      var mi = SOP.idx(meAg.x, meAg.y);
      var mseen = vis && vis[mi];
      var mp = unitPos(meAg, now);
      if (!meAg.alive) {
        if (mseen || remember[mi]) drawUnit(mp.x, mp.y, '#2a3542', 0.9, 0, 1, false, false);
      } else if (mseen) {
        drawUnit(mp.x, mp.y, SOP.CLASSES[meAg.cls].color, 1.15, meAg.hp, meAg.maxHp, false, true);
      } else if (remember[mi]) {
        drawUnit(mp.x, mp.y, SOP.CLASSES[meAg.cls].color, 1, meAg.hp, meAg.maxHp, false, true);
      }
    }

    // ---- 10.45 狙击手的瞄准线：压在单位上面才看得清，不然被自己脑袋挡住 ----
    drawSniperAim(vis, now);

    // ---- 10.5 开火表现：弹道 / 枪口火光 / 命中火花 ----
    drawFx(now, vis);

    ctx.restore();

    // ---- 11. 结束遮罩（画在屏幕上，不跟着镜头走）----
    if (state.over) drawEndOverlay(now);

    // ---- 12. 目标在镜头外：屏幕边缘给个方向，跑图不至于迷路 ----
    drawObjectivePointer();

    // ---- 13. 指着哪格就说这是啥 ----
    drawHoverInfo();
  }

  /* ============================================================
     结束遮罩：赢 = 绿色 0/1 数据流，输 = 红色警报灯呼吸
     ============================================================ */
  var END_BAND_H = 96;

  function endHash(a, b, c) {
    var h = (a * 374761393 + b * 668265263 + c * 1442695041) | 0;
    h = (h ^ (h >>> 13)) | 0;
    h = (h * 1274126177) | 0;
    return (h ^ (h >>> 16)) >>> 0;
  }

  /* 绿色 0/1 数据流：每列一条尾巴，头亮尾散，慢慢往下滚 */
  function drawWinRain(g, now, top, h) {
    g.save();
    g.beginPath();
    g.rect(0, top, VW, h);
    g.clip();
    g.textAlign = 'center';
    g.textBaseline = 'top';

    var step = 14;
    var tsec = now * 0.001;
    for (var c = 0; VW > c * step; c++) {
      var seed = endHash(c, 17, 5);
      var spd = 26 + (seed % 52);
      var len = 6 + ((seed >>> 7) % 5);
      var phase = ((seed >>> 13) % 100) / 100;
      var travel = (tsec * spd + phase * (h + 140)) % (h + 140);
      var headY = top - 34 + travel;

      for (var k = 0; k < len; k++) {
        var y = headY - k * 11;
        if (top - 10 > y || y > top + h) continue;
        var cell = Math.floor(k * 0.5 + travel / 11);
        var ch = (endHash(c, cell, 91) & 1) ? '1' : '0';
        var fade = 1 - k / len;
        g.font = (k === 0 ? 'bold 13px ' : '12px ') + 'Consolas, monospace';
        g.fillStyle = 'rgba(78,225,160,' + (k === 0 ? 0.55 : 0.05 + 0.26 * fade * fade).toFixed(3) + ')';
        g.fillText(ch, c * step, y);
      }
    }
    g.restore();
  }

  /* 红色警报灯：左右两只反相一亮一暗，整条跟着喘，返回主灯的亮度 0..1 */
  function drawLoseAlarm(g, now, top, h) {
    var ph = now * 0.0068;
    /* 曲线压一压：暗得久、亮得短，才像那种转起来的警报灯 */
    var raw = 0.5 + 0.5 * Math.sin(ph);
    var p = 0.08 + 0.92 * Math.pow(raw, 2.4);                 // 主灯（左）
    var raw2 = 0.5 + 0.5 * Math.sin(ph + Math.PI);
    var q = 0.08 + 0.92 * Math.pow(raw2, 2.4);                // 副灯（右），反相

    g.save();
    g.beginPath();
    g.rect(0, top, VW, h);
    g.clip();

    g.fillStyle = 'rgba(150,18,18,' + (0.02 + 0.30 * p).toFixed(3) + ')';
    g.fillRect(0, top, VW, h);

    var R = Math.max(260, VW * 0.45);
    var lights = [[22, p], [VW - 22, q]];
    for (var i = 0; i < lights.length; i++) {
      var lx = lights[i][0], lp = lights[i][1];
      var grd = g.createRadialGradient(lx, top + h / 2, 0, lx, top + h / 2, R);
      grd.addColorStop(0, 'rgba(255,74,74,' + (0.05 + 0.62 * lp).toFixed(3) + ')');
      grd.addColorStop(0.32, 'rgba(210,36,36,' + (0.02 + 0.24 * lp).toFixed(3) + ')');
      grd.addColorStop(1, 'rgba(120,10,10,0)');
      g.fillStyle = grd;
      g.fillRect(0, top, VW, h);
    }

    for (var j = 0; j < lights.length; j++) {
      var cxx = lights[j][0], cp = lights[j][1];
      g.beginPath();
      g.arc(cxx, top + h / 2, 4 + 7 * cp, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255,' + Math.round(74 - 40 * cp) + ',' + Math.round(70 - 38 * cp) + ',' + (0.35 + 0.65 * cp).toFixed(3) + ')';
      g.fill();
    }
    g.restore();
    return p;
  }

  function drawEndOverlay(now) {
    var win = state.over === 'win';
    var abort = state.over === 'abort';   // 房主手动收尾：不算赢，也不算输
    var h = END_BAND_H;
    var top = VH / 2 - h / 2;
    var g = ctx;

    g.save();
    g.fillStyle = 'rgba(6,9,13,0.88)';
    g.fillRect(0, top, VW, h);

    var pulse = 1;
    if (win) drawWinRain(g, now, top, h);
    else if (!abort) pulse = drawLoseAlarm(g, now, top, h);

    /* 上下边线：赢是稳住不动的绿线，输是跟着灯一起呼吸的红线 */
    g.fillStyle = win
      ? 'rgba(78,225,160,0.55)'
      : (abort ? 'rgba(140,163,184,0.45)'
               : 'rgba(255,93,93,' + (0.10 + 0.80 * pulse).toFixed(3) + ')');
    g.fillRect(0, top, VW, 2);
    g.fillRect(0, top + h - 2, VW, 2);

    var txt = win ? '任务完成' : (abort ? '本局中止' : '行动失败');
    g.font = 'bold 36px Consolas, "Microsoft YaHei", monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';

    /* 字底下垫一层暗底，别让数字雨糊在字身上 */
    var tw = g.measureText(txt).width;
    g.fillStyle = win ? 'rgba(6,9,13,0.66)'
      : (abort ? 'rgba(10,14,18,0.40)' : 'rgba(18,4,4,0.30)');
    g.fillRect(VW / 2 - tw / 2 - 30, VH / 2 - 31, tw + 60, 62);

    g.shadowColor = win ? 'rgba(78,225,160,0.9)'
      : (abort ? 'rgba(150,172,192,0.75)' : 'rgba(255,64,64,0.95)');
    g.shadowBlur = win ? 16 : (abort ? 10 : 6 + 30 * pulse);
    g.fillStyle = win ? '#5cf0b0'
      : (abort ? '#9fb4c6'
               : 'rgba(255,' + Math.round(80 + 152 * pulse) + ',' + Math.round(78 + 148 * pulse) + ',1)');
    g.fillText(txt, VW / 2, VH / 2 + 1);
    g.shadowBlur = 0;

    if (!win) {
      g.strokeStyle = abort ? 'rgba(140,163,184,0.35)'
        : 'rgba(255,93,93,' + (0.10 + 0.72 * pulse).toFixed(3) + ')';
      g.lineWidth = 2;
      g.strokeRect(1, top + 3, VW - 2, h - 6);
    }

    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.restore();
  }

  function drawObjectivePointer() {
    if (!state || !state.objective) return;
    var C = SOP.CELL;
    var oi = SOP.idx(state.objective.x, state.objective.y);
    var known = !!remember[oi];            // 见过就亮，没见过给个淡的

    var ox = (state.objective.x + 0.5) * C - cam.x;
    var oy = (state.objective.y + 0.5) * C - cam.y;
    var pad = 30;
    if (ox > pad && ox < VW - pad && oy > pad && oy < VH - pad) return;

    var cx = VW / 2, cy = VH / 2;
    var ang = Math.atan2(oy - cy, ox - cx);
    var ca = Math.cos(ang), sa = Math.sin(ang);
    var mx = (VW / 2 - pad) / Math.max(0.0001, Math.abs(ca));
    var my = (VH / 2 - pad) / Math.max(0.0001, Math.abs(sa));
    var m = Math.min(mx, my);
    var px = cx + ca * m, py = cy + sa * m;

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(ang);
    ctx.fillStyle = known ? 'rgba(255,214,102,0.9)' : 'rgba(255,214,102,0.42)';
    ctx.beginPath();
    ctx.moveTo(10, 0);
    ctx.lineTo(-6, -7);
    ctx.lineTo(-6, 7);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.fillStyle = known ? 'rgba(255,214,102,0.75)' : 'rgba(255,214,102,0.4)';
    ctx.font = '11px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('目标', px, py + 22);
    ctx.restore();
  }

  function drawFloor(x, y) {
    var C = SOP.CELL, px = x * C, py = y * C;
    var tile = mapObj.map[SOP.idx(x, y)];
    if (tile === T.WALL) return;

    if (tile === T.CARPET) {
      ctx.fillStyle = COL.carpet;
      ctx.fillRect(px, py, C, C);
      ctx.fillStyle = 'rgba(255,255,255,0.022)';
      for (var i = 0; i < 6; i++) {
        ctx.fillRect(px + ((x * 7 + i * 11) % C), py + ((y * 13 + i * 9) % C), 2, 2);
      }
      ctx.strokeStyle = 'rgba(0,0,0,0.22)';
      ctx.strokeRect(px + 0.5, py + 0.5, C - 1, C - 1);
    } else if (tile === T.MACHINE) {
      ctx.fillStyle = COL.machine;
      ctx.fillRect(px, py, C, C);
      ctx.strokeStyle = 'rgba(110,180,215,0.16)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, py + 0.5, C / 2 - 1, C / 2 - 1);
      ctx.strokeRect(px + C / 2 + 0.5, py + 0.5, C / 2 - 1, C / 2 - 1);
      ctx.strokeRect(px + 0.5, py + C / 2 + 0.5, C / 2 - 1, C / 2 - 1);
      ctx.strokeRect(px + C / 2 + 0.5, py + C / 2 + 0.5, C / 2 - 1, C / 2 - 1);
    } else {
      ctx.fillStyle = COL.concrete;
      ctx.fillRect(px, py, C, C);
      ctx.strokeStyle = 'rgba(0,0,0,0.30)';
      ctx.strokeRect(px + 0.5, py + 0.5, C - 1, C - 1);
      ctx.fillStyle = 'rgba(255,255,255,0.030)';
      ctx.fillRect(px + 3, py + 3, C - 6, 2);
    }

    // 上方有墙 → 在脚下投影，制造高低差
    if (SOP.inb(x, y - 1) && mapObj.map[SOP.idx(x, y - 1)] === T.WALL) {
      var grad = ctx.createLinearGradient(px, py, px, py + 10);
      grad.addColorStop(0, 'rgba(0,0,0,0.42)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(px, py, C, 10);
    }
  }

  function drawWall(x, y) {
    var C = SOP.CELL, px = x * C, py = y * C;

    ctx.fillStyle = COL.wall;
    ctx.fillRect(px, py, C, C);

    var above = SOP.inb(x, y - 1) && mapObj.map[SOP.idx(x, y - 1)] !== T.WALL;
    var below = SOP.inb(x, y + 1) && mapObj.map[SOP.idx(x, y + 1)] !== T.WALL;
    var left  = SOP.inb(x - 1, y) && mapObj.map[SOP.idx(x - 1, y)] !== T.WALL;
    var right = SOP.inb(x + 1, y) && mapObj.map[SOP.idx(x + 1, y)] !== T.WALL;

    if (above) {
      ctx.fillStyle = COL.wallTop;
      ctx.fillRect(px, py, C, 12);
      ctx.fillStyle = '#7c9bbc';
      ctx.fillRect(px, py, C, 3);
      ctx.fillStyle = 'rgba(0,0,0,0.30)';
      ctx.fillRect(px, py + 11, C, 2);
    }
    if (left) {
      ctx.fillStyle = COL.wallSide;
      ctx.fillRect(px, py, 5, C);
      ctx.fillStyle = 'rgba(140,170,200,0.25)';
      ctx.fillRect(px, py, 2, C);
    }
    if (right) {
      ctx.fillStyle = COL.wallSide;
      ctx.fillRect(px + C - 5, py, 5, C);
    }
    if (below) {
      ctx.fillStyle = 'rgba(0,0,0,0.60)';
      ctx.fillRect(px, py + C - 7, C, 7);
    }

    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, C - 1, C - 1);
  }

  function drawDoor(x, y) {
    var C = SOP.CELL, px = x * C, py = y * C;
    var i = SOP.idx(x, y);
    var sealed = !!mapObj.block[i];
    var shut = SOP.doorClosed(mapObj, x, y);

    // 左右有地面 = 门洞横着开（人沿 x 轴穿过）
    var horizontal = (SOP.inb(x - 1, y) && mapObj.map[SOP.idx(x - 1, y)] !== T.WALL) ||
                     (SOP.inb(x + 1, y) && mapObj.map[SOP.idx(x + 1, y)] !== T.WALL);

    // ① 门槽：比墙更深，一眼就和地板分开
    ctx.fillStyle = '#0b1016';
    ctx.fillRect(px, py, C, C);

    // ② 门洞里的地面
    ctx.fillStyle = shut ? '#241c14' : '#2c3742';
    if (horizontal) ctx.fillRect(px, py + 11, C, C - 22);
    else ctx.fillRect(px + 11, py, C - 22, C);

    // ③ 门框：亮青色 + 微光，全场最显眼的记号之一
    ctx.save();
    ctx.strokeStyle = shut ? '#4fc9ff' : 'rgba(79,201,255,0.55)';
    ctx.shadowColor = 'rgba(79,201,255,0.7)';
    ctx.shadowBlur = shut ? 7 : 3;
    ctx.lineWidth = 4;
    ctx.beginPath();
    if (horizontal) {
      ctx.moveTo(px, py + 3); ctx.lineTo(px + C, py + 3);
      ctx.moveTo(px, py + C - 3); ctx.lineTo(px + C, py + C - 3);
    } else {
      ctx.moveTo(px + 3, py); ctx.lineTo(px + 3, py + C);
      ctx.moveTo(px + C - 3, py); ctx.lineTo(px + C - 3, py + C);
    }
    ctx.stroke();
    ctx.restore();

    if (sealed) {
      // 封死的门框：门后头砌上了，这辈子都推不开
      ctx.fillStyle = '#20262d';
      ctx.fillRect(px + 4, py + 4, C - 8, C - 8);
      ctx.strokeStyle = 'rgba(150,160,172,0.5)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px + 8, py + 8); ctx.lineTo(px + C - 8, py + C - 8);
      ctx.moveTo(px + C - 8, py + 8); ctx.lineTo(px + 8, py + C - 8);
      ctx.stroke();
      return;
    }

    if (shut) {
      // 关着的门：暖木色整块门板 —— 整张图唯一的暖色大块，想忽略都难
      var grd = ctx.createLinearGradient(px, py, px + C, py + C);
      grd.addColorStop(0, '#c98b4b');
      grd.addColorStop(0.5, '#a06a32');
      grd.addColorStop(1, '#6e4520');
      ctx.fillStyle = grd;
      if (horizontal) ctx.fillRect(px + 2, py + 7, C - 4, C - 14);
      else ctx.fillRect(px + 7, py + 2, C - 14, C - 4);

      // 门缝：中间一道深线，看着像两扇对开
      ctx.strokeStyle = 'rgba(38,24,12,0.7)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (horizontal) { ctx.moveTo(px + C / 2, py + 7); ctx.lineTo(px + C / 2, py + C - 7); }
      else { ctx.moveTo(px + 7, py + C / 2); ctx.lineTo(px + C - 7, py + C / 2); }
      ctx.stroke();

      // 门板上沿一道亮高光
      ctx.strokeStyle = 'rgba(255,214,150,0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (horizontal) { ctx.moveTo(px + 3, py + 8); ctx.lineTo(px + C - 3, py + 8); }
      else { ctx.moveTo(px + 8, py + 3); ctx.lineTo(px + 8, py + C - 3); }
      ctx.stroke();

      // 门把手：金色圆点，暗示"能推"
      ctx.fillStyle = '#ffe27a';
      ctx.beginPath();
      if (horizontal) ctx.arc(px + C - 9, py + C / 2, 2.6, 0, Math.PI * 2);
      else ctx.arc(px + C / 2, py + C - 9, 2.6, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // 开着的门洞：门扇折起来贴着门框，中间是空档
      ctx.fillStyle = 'rgba(201,139,75,0.9)';
      if (horizontal) {
        ctx.fillRect(px + 5, py + 1, C - 10, 6);
        ctx.fillRect(px + 5, py + C - 7, C - 10, 6);
      } else {
        ctx.fillRect(px + 1, py + 5, 6, C - 10);
        ctx.fillRect(px + C - 7, py + 5, 6, C - 10);
      }
      // 通行方向的小箭头
      ctx.strokeStyle = 'rgba(79,201,255,0.8)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (horizontal) {
        ctx.moveTo(px + 10, py + C / 2); ctx.lineTo(px + C - 10, py + C / 2);
        ctx.moveTo(px + C - 14, py + C / 2 - 4); ctx.lineTo(px + C - 10, py + C / 2);
        ctx.lineTo(px + C - 14, py + C / 2 + 4);
      } else {
        ctx.moveTo(px + C / 2, py + 10); ctx.lineTo(px + C / 2, py + C - 10);
        ctx.moveTo(px + C / 2 - 4, py + C - 14); ctx.lineTo(px + C / 2, py + C - 10);
        ctx.lineTo(px + C / 2 + 4, py + C - 14);
      }
      ctx.stroke();
    }
  }

  var PROP_DESC = {
    desk: '低矮 · 可以翻越（过一次 -2 AP）',
    table: '低矮 · 可以翻越（过一次 -2 AP）',
    crate: '低矮 · 可以翻越（过一次 -2 AP）',
    cabinet: '高的 · 挡视线，翻不过去',
    rack: '高的 · 挡视线，翻不过去',
    server: '高的 · 挡视线，翻不过去',
    chair: '能站上去，不挡路',
    plant: '装饰，不挡路'
  };

  function propName(pr) {
    var d = SOP.PROPS[pr.type];
    return d ? d.name : pr.type;
  }

  function miniMonitor(x, y) {
    ctx.fillStyle = '#151d27';
    ctx.fillRect(x, y, 18, 13);
    ctx.fillStyle = '#2f5d7a';
    ctx.fillRect(x + 2, y + 2, 14, 9);
    ctx.fillStyle = 'rgba(150,225,255,0.55)';
    ctx.fillRect(x + 3, y + 3, 11, 2);
    ctx.fillStyle = 'rgba(150,225,255,0.22)';
    ctx.fillRect(x + 3, y + 6, 7, 1);
    ctx.fillStyle = '#0d131b';
    ctx.fillRect(x + 7, y + 13, 4, 2);
  }

  function miniKeyboard(x, y) {
    ctx.fillStyle = '#1c2634';
    ctx.fillRect(x, y, 16, 6);
    ctx.fillStyle = 'rgba(160,190,215,0.35)';
    for (var i = 0; i < 5; i++) ctx.fillRect(x + 1 + i * 3, y + 1, 2, 1);
    for (var j = 0; j < 5; j++) ctx.fillRect(x + 1 + j * 3, y + 3, 2, 1);
  }

  function miniPapers(x, y) {
    ctx.fillStyle = 'rgba(226,232,238,0.90)';
    ctx.fillRect(x, y, 11, 8);
    ctx.fillStyle = 'rgba(200,210,220,0.85)';
    ctx.fillRect(x + 2, y + 2, 11, 8);
    ctx.strokeStyle = 'rgba(60,80,100,0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 4, y + 5); ctx.lineTo(x + 11, y + 5);
    ctx.moveTo(x + 4, y + 7); ctx.lineTo(x + 10, y + 7);
    ctx.stroke();
  }

  function miniMug(x, y) {
    ctx.fillStyle = '#c9d4de';
    ctx.beginPath(); ctx.arc(x, y, 3.6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#6d7b88';
    ctx.beginPath(); ctx.arc(x, y, 2, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#c9d4de'; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(x + 4.6, y, 2, -Math.PI / 2, Math.PI / 2); ctx.stroke();
  }

  function drawProp(pr) {
    var C = SOP.CELL;
    var px = pr.x * C, py = pr.y * C;
    var w = pr.w * C, h = pr.h * C;
    var type = pr.type;

    ctx.save();

    // 落地投影：所有家具都往右下压一层影子，先让人看出它有体积
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(px + 3, py + 6, w - 1, h - 2);

    if (type === 'desk' || type === 'table') {
      var horiz = w >= h;
      // 桌腿/支架
      ctx.fillStyle = '#2b1f14';
      ctx.fillRect(px + 4, py + h - 8, 5, 6);
      ctx.fillRect(px + w - 9, py + h - 8, 5, 6);
      // 桌面
      var grd = ctx.createLinearGradient(px, py + 4, px, py + h);
      grd.addColorStop(0, '#a37b4f');
      grd.addColorStop(1, '#6d4e2e');
      ctx.fillStyle = grd;
      ctx.fillRect(px + 2, py + 4, w - 4, h - 9);
      // 桌面高光边（远端）+ 暗边（近端）
      ctx.fillStyle = 'rgba(255,230,190,0.35)';
      ctx.fillRect(px + 2, py + 4, w - 4, 2);
      ctx.fillStyle = 'rgba(40,26,14,0.55)';
      ctx.fillRect(px + 2, py + h - 7, w - 4, 3);
      // 木纹
      ctx.strokeStyle = 'rgba(60,40,22,0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px + 6, py + 9); ctx.lineTo(px + w - 6, py + 9);
      ctx.moveTo(px + 6, py + h - 12); ctx.lineTo(px + w - 6, py + h - 12);
      ctx.stroke();

      // 桌上的办公摆件：显示器 / 键盘 / 文件 / 杯子
      if (horiz) {
        miniMonitor(px + w * 0.07, py + h * 0.16);
        miniKeyboard(px + w * 0.07, py + h * 0.62);
        miniPapers(px + w * 0.46, py + h * 0.20);
        miniMug(px + w * 0.80, py + h * 0.34);
      } else {
        miniMonitor(px + w * 0.14, py + h * 0.05);
        miniKeyboard(px + w * 0.30, py + h * 0.26);
        miniPapers(px + w * 0.18, py + h * 0.50);
        miniMug(px + w * 0.62, py + h * 0.66);
      }

      ctx.strokeStyle = 'rgba(20,14,8,0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 2.5, py + 4.5, w - 5, h - 10);

    } else if (type === 'chair') {
      ctx.fillStyle = '#1b232e';
      ctx.beginPath(); ctx.arc(px + C / 2, py + C / 2 + 1, C * 0.26, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#3c4f63';
      ctx.beginPath(); ctx.arc(px + C / 2, py + C / 2, C * 0.22, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#6f8aa6';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px + C / 2, py + C / 2, C * 0.26, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();

    } else if (type === 'cabinet') {
      var tall = h >= w;
      ctx.fillStyle = '#2b3846';
      ctx.fillRect(px + 3, py + 2, w - 6, h - 5);
      ctx.fillStyle = '#3d4e60';
      ctx.fillRect(px + 3, py + 2, w - 6, tall ? 12 : 8);
      ctx.fillStyle = 'rgba(150,180,205,0.30)';
      ctx.fillRect(px + 3, py + 2, w - 6, 2);
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.lineWidth = 1;
      var drawers = tall ? 3 : 1;
      for (var i = 1; i <= drawers; i++) {
        if (!tall) break;
        var ly = py + 14 + i * (h - 18) / (drawers + 1);
        ctx.beginPath(); ctx.moveTo(px + 4, ly); ctx.lineTo(px + w - 4, ly); ctx.stroke();
        ctx.fillStyle = '#8fa6bb';
        ctx.fillRect(px + w / 2 - 4, ly - 5, 8, 2);
        ctx.fillStyle = '#2b3846';
      }
      ctx.strokeRect(px + 3.5, py + 2.5, w - 7, h - 6);

    } else if (type === 'rack') {
      ctx.fillStyle = '#0f1720';
      ctx.fillRect(px + 3, py + 2, w - 6, h - 5);
      ctx.fillStyle = '#1d2a37';
      ctx.fillRect(px + 3, py + 2, w - 6, 6);
      // 竖向机位
      ctx.strokeStyle = 'rgba(70,95,120,0.85)';
      ctx.lineWidth = 1;
      for (var u = 0; u < 5; u++) {
        var uy = py + 9 + u * (h - 15) / 5;
        ctx.beginPath(); ctx.moveTo(px + 6, uy); ctx.lineTo(px + w - 6, uy); ctx.stroke();
        ctx.fillStyle = 'rgba(90,120,145,0.45)';
        ctx.fillRect(px + 7, uy + 2, w - 20, 2);
      }
      // 电源灯（绿）——就是它最容易被当成"地板上的绿点"
      for (var l = 0; l < 3; l++) {
        ctx.fillStyle = l === 1 ? '#7dffb0' : '#39c97a';
        ctx.fillRect(px + w - 11, py + 12 + l * 9, 3, 3);
      }
      ctx.strokeStyle = 'rgba(120,160,190,0.35)';
      ctx.strokeRect(px + 3.5, py + 2.5, w - 7, h - 6);

    } else if (type === 'server') {
      ctx.fillStyle = '#0f1720';
      ctx.fillRect(px + 3, py + 3, w - 6, h - 7);
      ctx.fillStyle = '#22303d';
      ctx.fillRect(px + 3, py + 3, w - 6, 5);
      for (var s2 = 0; s2 < 4; s2++) {
        ctx.strokeStyle = 'rgba(70,95,120,0.8)';
        ctx.beginPath();
        ctx.moveTo(px + 6, py + 11 + s2 * 6);
        ctx.lineTo(px + w - 6, py + 11 + s2 * 6);
        ctx.stroke();
      }
      ctx.fillStyle = '#39c97a';
      ctx.fillRect(px + w - 12, py + 13, 3, 3);
      ctx.fillStyle = '#ffb347';
      ctx.fillRect(px + w - 12, py + 20, 3, 3);

    } else if (type === 'crate') {
      ctx.fillStyle = '#5b4327';
      ctx.fillRect(px + 4, py + 5, C - 9, C - 11);
      ctx.fillStyle = '#6f5331';
      ctx.fillRect(px + 4, py + 5, C - 9, 5);
      ctx.strokeStyle = '#3f2f19';
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 5, py + 6, C - 11, C - 13);
      ctx.beginPath();
      ctx.moveTo(px + 5, py + 6); ctx.lineTo(px + C - 6, py + C - 7);
      ctx.moveTo(px + C - 6, py + 6); ctx.lineTo(px + 5, py + C - 7);
      ctx.stroke();
      ctx.fillStyle = 'rgba(200,190,160,0.25)';
      ctx.fillRect(px + 6, py + 7, C - 13, 2);

    } else if (type === 'plant') {
      // 花盆 + 叶子，别再像地上一颗绿点了
      ctx.fillStyle = '#2a1d13';
      ctx.beginPath();
      ctx.moveTo(px + C * 0.34, py + C * 0.72);
      ctx.lineTo(px + C * 0.66, py + C * 0.72);
      ctx.lineTo(px + C * 0.60, py + C * 0.86);
      ctx.lineTo(px + C * 0.40, py + C * 0.86);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#3fbf7f';
      ctx.beginPath(); ctx.arc(px + C * 0.50, py + C * 0.52, C * 0.17, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#2e9c66';
      ctx.beginPath(); ctx.arc(px + C * 0.36, py + C * 0.60, C * 0.13, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(px + C * 0.64, py + C * 0.58, C * 0.12, 0, Math.PI * 2); ctx.fill();
    }

    ctx.restore();
  }

  /* 关键目标：金色菱形 + 斜角框，比普通守卫多一层「就是这家伙」 */
  function drawKillMark(e) {
    var C = SOP.CELL;
    var cx = (e.x + 0.5) * C, cy = (e.y + 0.5) * C;
    var pulse = 0.5 + 0.5 * Math.sin(frame * 0.16);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,214,102,' + (0.55 + pulse * 0.45).toFixed(2) + ')';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy - C * 0.42);
    ctx.lineTo(cx + C * 0.42, cy);
    ctx.lineTo(cx, cy + C * 0.42);
    ctx.lineTo(cx - C * 0.42, cy);
    ctx.closePath();
    ctx.stroke();
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    ctx.moveTo(cx - 3.5, cy - 3.5);
    ctx.lineTo(cx + 3.5, cy + 3.5);
    ctx.moveTo(cx + 3.5, cy - 3.5);
    ctx.lineTo(cx - 3.5, cy + 3.5);
    ctx.stroke();
    ctx.restore();
  }

  /* 任务物件标记：文件是白纸呼吸框，终端是青色屏幕 + 破译进度点 */
  function drawMissionMark(t, alpha) {
    var C = SOP.CELL;
    var cx = 0, cy = 0, i;
    for (i = 0; i < t.cells.length; i++) {
      cx += t.cells[i][0] + 0.5;
      cy += t.cells[i][1] + 0.5;
    }
    cx = cx / t.cells.length * C;
    cy = cy / t.cells.length * C;

    var pulse = 0.5 + 0.5 * Math.sin(frame * 0.12);
    ctx.save();
    ctx.globalAlpha = alpha;

    if (t.kind === 'doc') {
      // 没拿到的文件：白色虚线框在呼吸
      if (!t.done) {
        ctx.strokeStyle = 'rgba(232,238,244,' + (0.35 + pulse * 0.45).toFixed(2) + ')';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(cx - C * 0.34, cy - C * 0.34, C * 0.68, C * 0.68);
        ctx.setLineDash([]);
      }
      ctx.fillStyle = t.done ? 'rgba(78,225,160,0.75)' : '#e8eef4';
      ctx.fillRect(cx - 5, cy - 6.5, 10, 13);
      ctx.fillStyle = t.done ? 'rgba(18,37,29,0.9)' : 'rgba(70,90,110,0.85)';
      ctx.fillRect(cx - 3, cy - 4, 6, 1.6);
      ctx.fillRect(cx - 3, cy - 1, 6, 1.6);
      ctx.fillRect(cx - 3, cy + 2, 4, 1.6);
      if (t.need > 1 && !t.done) {
        // 文件柜要翻两层：右边两根小竖条表示进度
        for (i = 0; i < t.need; i++) {
          ctx.fillStyle = i < t.prog ? '#ffb347' : 'rgba(255,179,71,0.28)';
          ctx.fillRect(cx + 8, cy - 6 + i * 6, 3, 4);
        }
      }
    } else if (t.kind === 'sabotage') {
      // 炸药：橙色框 + 一个炸药块，贴好了变绿打勾
      ctx.strokeStyle = t.done
        ? 'rgba(78,225,160,0.85)'
        : 'rgba(255,179,71,' + (0.45 + pulse * 0.45).toFixed(2) + ')';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - C * 0.32, cy - C * 0.32, C * 0.64, C * 0.64);
      ctx.fillStyle = t.done ? 'rgba(78,225,160,0.85)' : '#ffb347';
      ctx.fillRect(cx - 7, cy - 4, 14, 9);
      ctx.fillStyle = 'rgba(20,14,4,0.9)';
      ctx.fillRect(cx - 4.5, cy - 1, 9, 2);
      if (t.done) {
        ctx.strokeStyle = '#4ee1a0'; ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(cx - 5, cy + 0.5); ctx.lineTo(cx - 1, cy + 4.5); ctx.lineTo(cx + 6, cy - 4);
        ctx.stroke();
      }
    } else {
      // 终端：青屏 + 进度条
      ctx.strokeStyle = t.done
        ? 'rgba(78,225,160,0.85)'
        : 'rgba(127,224,255,' + (0.45 + pulse * 0.45).toFixed(2) + ')';
      ctx.lineWidth = 2;
      ctx.strokeRect(cx - C * 0.32, cy - C * 0.32, C * 0.64, C * 0.64);
      ctx.fillStyle = t.done ? 'rgba(78,225,160,0.85)' : 'rgba(127,224,255,0.85)';
      ctx.fillRect(cx - 6, cy - 5, 12, 8);
      ctx.fillStyle = 'rgba(8,14,20,0.9)';
      ctx.fillRect(cx - 4, cy - 3, 8, 1.5);
      ctx.fillRect(cx - 4, cy, 5, 1.5);
      for (i = 0; i < t.need; i++) {
        ctx.fillStyle = i < t.prog
          ? (t.done ? '#4ee1a0' : '#7fe0ff')
          : 'rgba(127,224,255,0.25)';
        ctx.fillRect(cx - 7 + i * 5, cy + 7, 3, 3);
      }
    }
    ctx.restore();
  }

  /* ---- 站到任务物件旁边：物件头顶飘一个 [F] 提示 ----
     只画最近的那一个，免得一排柜子糊满屏幕；贴身格与玩家相邻才亮 */
  function drawUseHint() {
    if (!state || state.over) return;
    var mine = myAgent();
    if (!mine || !mine.alive) return;
    var t = touchTarget(mine);
    var loot = null;
    if (t) {
      // 任务物件优先
    } else {
      loot = lootNear(mine);
      if (!loot) return;
      t = { cells: loot.cells, kind: 'loot', type: loot.type, id: 'L' + loot.i };
    }

    // 锚点 = 贴着玩家那一格，柜子横着占两格才不会歪到边上
    var anc = null;
    for (var c = 0; c < t.cells.length; c++) {
      var cl = t.cells[c];
      if (Math.abs(cl[0] - mine.x) + Math.abs(cl[1] - mine.y) === 1) { anc = cl; break; }
    }
    if (!anc) return;

    var used = loot ? !!(state.lootOp && state.lootOp[loot.i] === state.turn)
                    : !!(state.objOp && state.objOp[t.id] === state.turn);
    var cost = t.kind === 'doc' ? SEARCH_AP
             : (t.kind === 'sabotage' ? PLANT_AP : (t.kind === 'loot' ? LOOT_AP : HACK_AP));
    var label, col, showKey;
    if (used) {
      label = '这回合已动过'; col = 'rgba(140,160,180,'; showKey = false;
    } else if (mine.ap < cost) {
      label = 'AP 不足'; col = 'rgba(255,179,71,'; showKey = false;
    } else {
      label = t.kind === 'doc' ? '搜查'
            : (t.kind === 'sabotage' ? '贴炸药'
            : (t.kind === 'loot' ? ((SOP.LOOT_PROPS[t.type] && SOP.LOOT_PROPS[t.type].label) || '翻找') : '接入'));
      col = 'rgba(78,225,160,'; showKey = true;
    }

    var C = SOP.CELL;
    var pulse = 0.72 + 0.28 * Math.sin(frame * 0.11);
    var h = 21, padx = 8, keyW = 17, gap = 6;

    ctx.save();
    ctx.font = 'bold 12px "Microsoft YaHei", Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    var tw = ctx.measureText(label).width;
    var bw = Math.ceil(padx + (showKey ? keyW + gap : 0) + tw + padx);
    var cxm = anc[0] * C + C / 2;
    var bx = Math.round(cxm - bw / 2);
    var by = Math.round(anc[1] * C - h - 6);
    // 贴着屏幕边缘的物件：气泡别被裁掉，尖角也别跑出框外
    if (bx < 4) bx = 4;
    if (bx + bw > VW - 4) bx = VW - 4 - bw;
    if (by < 6) by = 6;
    var tipx = Math.max(bx + 8, Math.min(bx + bw - 8, cxm));

    // 背板 + 指向物件的小尖角：一条闭合路径，描边才会跟着尖角走
    ctx.beginPath();
    ctx.moveTo(bx + 0.5, by + 0.5);
    ctx.lineTo(bx + bw - 0.5, by + 0.5);
    ctx.lineTo(bx + bw - 0.5, by + h - 0.5);
    ctx.lineTo(tipx + 4, by + h - 0.5);
    ctx.lineTo(tipx, by + h + 4.5);
    ctx.lineTo(tipx - 4, by + h - 0.5);
    ctx.lineTo(bx + 0.5, by + h - 0.5);
    ctx.closePath();
    ctx.fillStyle = 'rgba(6,12,18,0.90)';
    ctx.fill();
    ctx.strokeStyle = col + pulse.toFixed(2) + ')';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    var tx = bx + padx;
    if (showKey) {
      // 键帽
      ctx.fillStyle = col + '0.22)';
      ctx.fillRect(tx, by + 4, keyW, h - 8);
      ctx.strokeStyle = col + pulse.toFixed(2) + ')';
      ctx.lineWidth = 1;
      ctx.strokeRect(tx + 0.5, by + 4.5, keyW - 1, h - 9);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText('F', tx + keyW / 2, by + h / 2 + 0.5);
      ctx.textAlign = 'left';
      tx += keyW + gap;
    }
    ctx.fillStyle = col + '1)';
    ctx.fillText(label, tx, by + h / 2 + 0.5);
    ctx.restore();
  }

  /* 地上的缴获品：子弹画个小菱形（颜色 = 口径），枪画个黄圈 */
  function drawDrops(vis) {
    if (!state || !state.drops || !state.drops.length) return;
    var C = SOP.CELL;
    for (var i = 0; i < state.drops.length; i++) {
      var d = state.drops[i];
      var gi = SOP.idx(d.x, d.y);
      if (vis && !vis[gi] && !remember[gi]) continue;
      var cx = d.x * C + C / 2, cy = d.y * C + C / 2;
      ctx.save();
      if (d.gun) {
        var pulse = 0.55 + 0.45 * Math.sin(frame * 0.09 + i);
        ctx.fillStyle = 'rgba(255,214,102,0.16)';
        ctx.strokeStyle = 'rgba(255,214,102,' + pulse.toFixed(2) + ')';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(cx, cy, C * 0.30, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffd666';
        ctx.fillRect(cx - C * 0.19, cy - C * 0.035, C * 0.38, C * 0.07);
        ctx.fillRect(cx + C * 0.04, cy - C * 0.15, C * 0.10, C * 0.12);
      } else {
        var col = '#8fa6bb', cal;
        for (cal in d.ammo) { if (SOP.AMMO[cal]) { col = SOP.AMMO[cal].color; break; } }
        var s = C * 0.14;
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        ctx.moveTo(cx, cy - s);
        ctx.lineTo(cx + s, cy);
        ctx.lineTo(cx, cy + s);
        ctx.lineTo(cx - s, cy);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  /* 鼠标指着哪儿，就在底部报这是什么 */
  function drawHoverInfo() {
    if (!hover || hover.x < 0 || !mapObj || !SOP.inb(hover.x, hover.y)) return;
    var C = SOP.CELL;
    var i = SOP.idx(hover.x, hover.y);
    if (mapObj.map[i] === T.WALL) return;

    var pi = mapObj.propOf ? mapObj.propOf[i] : -1;
    var label, desc;
    if (pi >= 0) {
      var pr = mapObj.props[pi];
      var tg = targetAt(hover.x, hover.y);
      if (tg && !tg.done) {
        label = propName(pr) + (tg.kind === 'doc' ? '（可疑）' : '（可用终端）');
        if (tg.kind === 'doc') {
          desc = '站旁边按 F 搜查 · -' + SEARCH_AP + ' AP · 要搜 ' + tg.need + ' 次（现在 ' + tg.prog + '/' + tg.need + '）';
        } else if (tg.kind === 'sabotage') {
          desc = '站旁边按 F 贴炸药 · -' + PLANT_AP + ' AP · 警戒 +2';
        } else {
          desc = '站旁边按 F 接入 · -' + HACK_AP + ' AP · 破译 ' + tg.need + ' 段（现在 ' + tg.prog + '/' + tg.need + '）';
        }
      } else if (tg && tg.done) {
        label = propName(pr);
        desc = tg.kind === 'sabotage' ? '炸药已经贴好了 · 撤离时起爆' : '已经搜干净了';
      } else {
        label = propName(pr);
        desc = PROP_DESC[pr.type] || '';
        var Lz = findLootByProp(pi);
        if (Lz) {
          desc = Lz.bag.length
            ? '站旁边按 F 翻一把 · -' + LOOT_AP + ' AP · 里面有什么，翻之前谁也看不见'
            : '已经翻空了';
        }
      }
    } else if (mapObj.map[i] === T.DOOR) {
      if (mapObj.block[i]) { label = '门口（封死）'; desc = '门后头砌上了，进不去'; }
      else if (SOP.doorClosed(mapObj, hover.x, hover.y)) {
        label = '门（关着）';
        desc = '挡视线也不通人 · 站旁边按 E 或点门单独开合（不花 AP，一回合一次）';
      } else { label = '门口（开着）'; desc = '过道，能走'; }
    } else {
      var fi = SOP.FLOOR_INFO[mapObj.map[i]];
      label = fi ? fi.name : '地面';
      desc = '平地 · 每格 1 AP';
    }

    var txt = coord({ x: hover.x, y: hover.y }) + ' · ' + label + (desc ? '   ' + desc : '');
    ctx.save();
    ctx.font = '13px Consolas, monospace';
    var tw = ctx.measureText(txt).width;
    ctx.fillStyle = 'rgba(6,10,15,0.86)';
    ctx.fillRect(8, VH - 30, tw + 20, 22);
    ctx.strokeStyle = 'rgba(90,130,170,0.5)';
    ctx.lineWidth = 1;
    ctx.strokeRect(8.5, VH - 29.5, tw + 19, 21);
    ctx.fillStyle = '#cfe0ee';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, 18, VH - 19);
    ctx.restore();
  }

  function drawObjective(o, alpha) {
    var C = SOP.CELL, px = o.x * C, py = o.y * C;
    var ready = missionLeft().count === 0;     // 活儿干完了，直升机才肯下来
    var tt = nowMs();
    var cx = px + C / 2, cy = py + C / 2;

    ctx.save();
    ctx.globalAlpha = alpha;
    if (ready) {
      // 条件够了：绿圈一呼一吸，隔着半个屏幕也看得见
      var pl = 0.5 + 0.5 * Math.sin(tt * 0.004);
      var rg = ctx.createRadialGradient(cx, cy, 2, cx, cy, C * 0.95);
      rg.addColorStop(0, 'rgba(92,240,176,' + (0.26 + 0.30 * pl).toFixed(3) + ')');
      rg.addColorStop(1, 'rgba(92,240,176,0)');
      ctx.fillStyle = rg;
      ctx.fillRect(px - C, py - C, C * 3, C * 3);
      ctx.strokeStyle = 'rgba(92,240,176,' + (0.5 + 0.42 * pl).toFixed(3) + ')';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, C * (0.55 + 0.2 * pl), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeStyle = ready ? '#5cf0b0' : '#ffd666';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(px + 5, py + 5, C - 10, C - 10);
    ctx.setLineDash([]);
    ctx.fillStyle = ready ? 'rgba(92,240,176,0.9)' : 'rgba(255,214,102,0.85)';
    ctx.fillRect(px + C / 2 - 6, py + C / 2 - 4, 12, 9);
    ctx.fillStyle = '#0a0f16';
    ctx.fillRect(px + C / 2 - 2, py + C / 2 + 1, 4, 3);
    ctx.restore();
  }

  /* 探头标记：玩家到探出点的一条虚线 + 一只"眼睛" */
  function drawPeekMark(a) {
    var C = SOP.CELL;
    var up = unitPos(a, nowMs());
    var cx = up.x * C + C / 2, cy = up.y * C + C / 2;
    var px = a.peek.x * C + C / 2, py = a.peek.y * C + C / 2;

    ctx.strokeStyle = 'rgba(255,214,102,0.55)';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(px, py);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = 'rgba(255,214,102,0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(px, py, C * 0.24, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,214,102,0.9)';
    ctx.beginPath();
    ctx.arc(px, py, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }

  /* 巡逻路线：黄色虚线 + 终点方框，告诉你这个保安打算走到哪 */
  function drawPatrolRoute(e) {
    var C = SOP.CELL;
    var res = SOP.findPath(mapObj, e.x, e.y, e.wx, e.wy);
    if (!res || !res.path.length) return;

    ctx.strokeStyle = 'rgba(255,214,102,0.38)';
    ctx.lineWidth = 2;
    ctx.setLineDash([3, 6]);
    ctx.beginPath();
    ctx.moveTo(e.x * C + C / 2, e.y * C + C / 2);
    for (var i = 0; i < res.path.length; i++) {
      ctx.lineTo(res.path[i][0] * C + C / 2, res.path[i][1] * C + C / 2);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    var last = res.path[res.path.length - 1];
    ctx.strokeStyle = 'rgba(255,214,102,0.50)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(last[0] * C + 13, last[1] * C + 13, 14, 14);
  }

  /* 偷袭标记：虚线红框 + 半透明敌影，告诉你子弹是从哪个格来的 */
  function drawRevealMark(gx, gy) {
    var C = SOP.CELL;
    var pulse = 0.5 + 0.5 * Math.sin(frame * 0.18);
    var s = Math.floor(C * 0.6);
    var px = gx * C + (C - s) / 2;
    var py = gy * C + (C - s) / 2;

    ctx.fillStyle = 'rgba(255,60,60,' + (0.08 + pulse * 0.10).toFixed(3) + ')';
    ctx.fillRect(gx * C, gy * C, C, C);

    ctx.globalAlpha = 0.30 + pulse * 0.25;
    ctx.fillStyle = '#ff5d5d';
    ctx.fillRect(px, py, s, s);
    ctx.globalAlpha = 1;

    ctx.strokeStyle = 'rgba(255,93,93,' + (0.55 + pulse * 0.45).toFixed(3) + ')';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(gx * C + 3, gy * C + 3, C - 6, C - 6);
    ctx.setLineDash([]);

    ctx.fillStyle = '#ff8a8a';
    ctx.font = 'bold 13px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('!', gx * C + C / 2, gy * C + 13);
    ctx.textAlign = 'left';
  }

  /* 堵门的敌人头顶挂个"守"，免得玩家以为它只是站那发呆 */
  function drawBlockMark(gx, gy) {
    var C = SOP.CELL;
    ctx.save();
    ctx.font = 'bold 11px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,179,71,0.9)';
    ctx.fillText('守', (gx + 0.5) * C, gy * C + 6);
    ctx.restore();
  }

  function drawUnit(gx, gy, color, scale, hp, maxHp, isEnemy, isMe, dir) {    var C = SOP.CELL;
    var s = Math.floor(C * 0.6 * (scale || 1));
    var px = gx * C + (C - s) / 2;
    var py = gy * C + (C - s) / 2;

    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(px - 2, py + 3, s + 4, s);

    ctx.fillStyle = color;
    ctx.fillRect(px, py, s, s);
    ctx.fillStyle = 'rgba(255,255,255,0.30)';
    ctx.fillRect(px + 1, py + 1, s - 2, 3);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(px, py + s - 4, s, 4);

    if (isMe) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(px - 1, py - 1, s + 2, s + 2);
    }

    // 朝向：方块边缘的小三角，指着它正在看的方向
    if (isEnemy && dir) {
      var dv = SOP.DIRS[dir] || [0, 1];
      var cx = gx * C + C / 2, cy = gy * C + C / 2;
      var tip = s / 2 + 5, base = s / 2 - 1;
      ctx.fillStyle = 'rgba(255,236,200,0.92)';
      ctx.beginPath();
      ctx.moveTo(cx + dv[0] * tip, cy + dv[1] * tip);
      ctx.lineTo(cx + dv[0] * base - dv[1] * 4.5, cy + dv[1] * base - dv[0] * 4.5);
      ctx.lineTo(cx + dv[0] * base + dv[1] * 4.5, cy + dv[1] * base + dv[0] * 4.5);
      ctx.closePath();
      ctx.fill();
    }

    if (maxHp && maxHp > 0) {
      var pw = C - 10;
      var seg = Math.max(1, maxHp);
      var wSeg = pw / seg;
      var by = gy * C + 3;
      for (var i = 0; i < seg; i++) {
        ctx.fillStyle = i < hp ? (isEnemy ? '#ff5d5d' : '#4ee1a0') : 'rgba(70,90,110,0.5)';
        ctx.fillRect(gx * C + 5 + i * wSeg, by, Math.max(1.5, wSeg - 1.5), 3);
      }
    }
  }

  /* ============================================================
     图例：图标直接用地图上的同一套画法，看到什么就是什么
     ============================================================ */
  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  function propIcon(type) {
    var def = SOP.PROPS[type];
    var c = makeCanvas(def.w * SOP.CELL, def.h * SOP.CELL);
    var old = ctx;
    ctx = c.getContext('2d');
    ctx.fillStyle = (type === 'rack' || type === 'server') ? COL.machine : COL.carpet;
    ctx.fillRect(0, 0, c.width, c.height);
    drawProp({ type: type, x: 0, y: 0, w: def.w, h: def.h, rot: 0 });
    ctx = old;
    var k = 28 / (def.h * SOP.CELL);
    c.style.height = '28px';
    c.style.width = Math.round(c.width * k) + 'px';
    return c;
  }

  function tileIcon(tile) {
    var c = makeCanvas(28, 28);
    var c2 = c.getContext('2d');
    if (tile === T.CARPET) {
      c2.fillStyle = COL.carpet; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = 'rgba(0,0,0,0.25)'; c2.strokeRect(0.5, 0.5, 27, 27);
    } else if (tile === T.MACHINE) {
      c2.fillStyle = COL.machine; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = 'rgba(110,180,215,0.25)';
      c2.strokeRect(0.5, 0.5, 13, 13); c2.strokeRect(14.5, 0.5, 13, 13);
      c2.strokeRect(0.5, 14.5, 13, 13); c2.strokeRect(14.5, 14.5, 13, 13);
    } else if (tile === T.DOOR) {
      c2.fillStyle = '#33414f'; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = '#7d9cbb'; c2.lineWidth = 2;
      c2.beginPath(); c2.moveTo(2, 6); c2.lineTo(26, 6);
      c2.moveTo(2, 22); c2.lineTo(26, 22); c2.stroke();
      c2.fillStyle = '#5d6a76'; c2.fillRect(3, 8, 22, 12);
      c2.fillStyle = '#ffd666';
      c2.beginPath(); c2.arc(22, 14, 1.6, 0, Math.PI * 2); c2.fill();
    } else {
      c2.fillStyle = COL.concrete; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = 'rgba(0,0,0,0.30)'; c2.strokeRect(0.5, 0.5, 27, 27);
    }
    return c;
  }

  /* 键位图标：一个键帽，字自适应缩放（WASD / 空格 / 123 都能塞进去） */
  function keyIcon(txt) {
    var c = makeCanvas(28, 28);
    var c2 = c.getContext('2d');
    c2.fillStyle = '#141d27'; c2.fillRect(0, 0, 28, 28);
    c2.strokeStyle = 'rgba(120,160,200,0.75)'; c2.lineWidth = 1.6;
    c2.strokeRect(3.5, 3.5, 21, 21);
    c2.fillStyle = '#dce9f5';
    c2.textAlign = 'center'; c2.textBaseline = 'middle';
    // 字太小就没法认了：优先保住字高，太宽就横向压一压（WASD 这种）
    c2.font = 'bold 13px "Microsoft YaHei", Consolas, monospace';
    var tw = c2.measureText(txt).width;
    var kx = tw > 20 ? 20 / tw : 1;
    c2.save();
    c2.translate(14, 15);
    if (kx < 1) c2.scale(kx, 1);
    c2.fillText(txt, 0, 0);
    c2.restore();
    return c;
  }

  function specialIcon(kind) {
    var c = makeCanvas(28, 28);
    var c2 = c.getContext('2d');
    if (kind === 'objective') {
      c2.fillStyle = '#3a3524'; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = '#ffd666'; c2.lineWidth = 2; c2.setLineDash([4, 3]);
      c2.strokeRect(3.5, 3.5, 21, 21); c2.setLineDash([]);
      c2.fillStyle = '#ffd666'; c2.fillRect(11, 12, 6, 5);
    } else if (kind === 'enemyview') {
      c2.fillStyle = '#1a1013'; c2.fillRect(0, 0, 28, 28);
      c2.fillStyle = 'rgba(255,93,93,0.30)'; c2.fillRect(0, 0, 28, 28);
    } else if (kind === 'fog') {
      c2.fillStyle = '#04070b'; c2.fillRect(0, 0, 28, 28);
    } else if (kind === 'me') {
      c2.fillStyle = '#22303f'; c2.fillRect(0, 0, 28, 28);
      c2.fillStyle = '#4ee1a0'; c2.fillRect(7, 7, 14, 14);
      c2.strokeStyle = '#fff'; c2.lineWidth = 2; c2.strokeRect(6.5, 6.5, 15, 15);
    } else if (kind === 'enemy') {
      c2.fillStyle = '#22303f'; c2.fillRect(0, 0, 28, 28);
      c2.fillStyle = '#ff5d5d'; c2.fillRect(7, 7, 14, 14);
    } else if (kind === 'peek') {
      c2.fillStyle = '#04070b'; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = 'rgba(255,214,102,0.8)'; c2.lineWidth = 2;
      c2.setLineDash([3, 4]);
      c2.beginPath(); c2.moveTo(4, 24); c2.lineTo(18, 10); c2.stroke();
      c2.setLineDash([]);
      c2.beginPath(); c2.arc(20, 8, 5, 0, Math.PI * 2); c2.stroke();
      c2.fillStyle = '#ffd666';
      c2.beginPath(); c2.arc(20, 8, 1.6, 0, Math.PI * 2); c2.fill();
    } else if (kind === 'patrol') {
      c2.fillStyle = '#04070b'; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = 'rgba(255,214,102,0.75)'; c2.lineWidth = 2;
      c2.setLineDash([4, 4]);
      c2.beginPath(); c2.moveTo(4, 22); c2.lineTo(22, 6); c2.stroke();
      c2.setLineDash([]);
      c2.strokeRect(18, 2, 8, 8);
    } else if (kind === 'reveal') {
      c2.fillStyle = '#04070b'; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = '#ff5d5d'; c2.lineWidth = 2;
      c2.setLineDash([4, 3]); c2.strokeRect(2.5, 2.5, 23, 23); c2.setLineDash([]);
      c2.globalAlpha = 0.45; c2.fillStyle = '#ff5d5d';
      c2.fillRect(8, 8, 12, 12); c2.globalAlpha = 1;
    } else if (kind === 'doc') {
      c2.fillStyle = '#2a3340'; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = 'rgba(232,238,244,0.85)'; c2.lineWidth = 2;
      c2.setLineDash([3, 3]); c2.strokeRect(4.5, 4.5, 19, 19); c2.setLineDash([]);
      c2.fillStyle = '#e8eef4'; c2.fillRect(9, 6, 10, 15);
      c2.fillStyle = 'rgba(70,90,110,0.9)';
      c2.fillRect(11, 10, 6, 1.6); c2.fillRect(11, 13.5, 6, 1.6); c2.fillRect(11, 17, 4, 1.6);
    } else if (kind === 'sabotage') {
      c2.fillStyle = '#2a2418'; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = 'rgba(255,179,71,0.85)'; c2.lineWidth = 2;
      c2.strokeRect(4.5, 4.5, 19, 19);
      c2.fillStyle = '#ffb347'; c2.fillRect(8, 12, 12, 8);
      c2.fillStyle = 'rgba(20,14,4,0.9)'; c2.fillRect(10.5, 15, 7, 2);
      c2.strokeStyle = '#ffb347'; c2.lineWidth = 2;
      c2.beginPath(); c2.moveTo(14, 12); c2.quadraticCurveTo(18, 7, 21, 8); c2.stroke();
    } else if (kind === 'kill') {
      c2.fillStyle = '#04070b'; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = '#ffd666'; c2.lineWidth = 2;
      c2.beginPath();
      c2.moveTo(14, 4); c2.lineTo(24, 14); c2.lineTo(14, 24); c2.lineTo(4, 14);
      c2.closePath(); c2.stroke();
      c2.beginPath();
      c2.moveTo(10.5, 10.5); c2.lineTo(17.5, 17.5);
      c2.moveTo(17.5, 10.5); c2.lineTo(10.5, 17.5);
      c2.stroke();
    } else if (kind === 'hack') {
      c2.fillStyle = '#16232e'; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = 'rgba(127,224,255,0.85)'; c2.lineWidth = 2;
      c2.strokeRect(4.5, 5.5, 19, 16);
      c2.fillStyle = 'rgba(127,224,255,0.85)'; c2.fillRect(9, 10, 10, 6);
      c2.fillStyle = 'rgba(8,14,20,0.9)'; c2.fillRect(11, 12, 6, 1.5);
      c2.fillStyle = '#7fe0ff'; c2.fillRect(9, 23, 3, 2.5);
      c2.fillStyle = 'rgba(127,224,255,0.35)'; c2.fillRect(13, 23, 3, 2.5);
      c2.fillRect(17, 23, 3, 2.5);
    } else if (kind === 'alert') {
      c2.fillStyle = '#1a1416'; c2.fillRect(0, 0, 28, 28);
      c2.strokeStyle = 'rgba(255,93,93,0.55)'; c2.lineWidth = 1.4;
      c2.strokeRect(3.5, 3.5, 21, 21);
      // 四格一路涨上来的警戒条，最后一格红透
      var segs = ['#ffb347', '#ff8a4b', '#ff5d5d', '#ff5d5d'];
      for (var ai = 0; ai < segs.length; ai++) {
        c2.fillStyle = segs[ai];
        c2.fillRect(6, 19.5 - ai * 4.2, 6 + ai * 4.2, 2.6);
      }
    }
    return c;
  }

  /* 图鉴内容：单位/标记 -> 物件 -> 地形，点按钮才展开，不占侧栏高度 */
  var CODEX_GROUPS = [
    {
      title: '操作键位',
      rows: [
        { key: 'WASD',  name: '走位',     desc: '一格 1 AP，方向键也行；点地面也会自己找最近的走法' },
        { key: 'F',     name: '动手',     desc: '对脚边最近的物件下手：搜查文件 / 接入终端 / 贴炸药；身边没有任务物件时，就翻桌子木箱' },
        { key: 'E',     name: '开关门',   desc: '站到门边开合，不花 AP，一回合一次' },
        { key: '123',   name: '换武器',   desc: '1 主武器 · 2 副武器 · 3 匕首' },
        { key: 'G',     name: '缴获枪',   desc: '从尸体上捡到的枪在第四个枪位，切进切出都不花 AP，但备弹只能靠自己捡' },
        { key: '弹袋',  name: '弹袋',     desc: '捡到的子弹先补同口径的枪，补不进去就记在弹袋，换弹时自动顶上' },
        { key: 'R',     name: '换弹',     desc: '把弹匣压满，一回合一次' },
        { key: 'Q',     name: '探身',     desc: 'AP 用完后靠墙角/门框伸出去一格看，开火即暴露' },
        { key: 'X',     name: '收探身',   desc: '把探出去的身位收回来' },
        { key: '空格',  name: '结算回合', desc: '只有房主能按，全员准备好了才推进' },
        { key: '回车',  name: '准备',     desc: '准备 / 取消准备' },
        { key: '点击',  name: '鼠标操作', desc: '点敌人开火 · 点物件动手 · 点门开合 · 点地面走位' }
      ]
    },
    {
      title: '单位与标记',
      rows: [
        { icon: 'me',        title: '你的特工', desc: '白框那个就是你' },
        { icon: 'enemy',     title: '敌人',     desc: '头顶小血条，红=杂兵' },
        { icon: 'alert',     title: '警戒值',   desc: '开枪、破译、被看见都会涨，但同一回合的枪声只记一次；满格不判负，只是全场转猎杀' },
        { icon: 'enemyview', title: '敌人视野', desc: '红色区域 = 它正面 120°，站进去就暴露' },
        { icon: 'patrol',    title: '巡逻路线', desc: '黄虚线：它正走去哪；贴背后两步就安全' },
        { icon: 'peek',      title: '探头',     desc: '行动点用完后，靠墙角/门框伸头看一格；开火即暴露' },
        { icon: 'reveal',    title: '偷袭标记', desc: '视野外开过枪的敌人，亮两回合' },
        { icon: 'objective', title: '目标点',   desc: '情报齐了，全员站上去才算撤离' },
        { icon: 'fog',       title: '记忆迷雾', desc: '暗格=看过但不在视野' }
      ]
    },
    {
      title: '任务（开局随机抽一个）',
      rows: [
        { icon: 'doc',      title: '机密文件', desc: '白纸呼吸框 · 办公桌/会议桌搜 1 次、文件柜搜 2 次，每次 -1 AP' },
        { icon: 'hack',     title: '终端破译', desc: '青屏 · 机柜/服务器破译 3 段，每段警戒 +1，破完敌人亮 3 回合' },
        { icon: 'sabotage', title: '破坏设备', desc: '橙框 · 机柜/服务器上贴炸药 -1 AP，警戒 +2' },
        { icon: 'kill',     title: '关键目标', desc: '金菱形 · 打死头上带金圈的那个守卫' }
      ]
    },
    {
      title: '场景物件',
      rows: [
        { prop: 'desk',    desc: '低矮 · 可翻越（一次 -2 AP） · 按 F 翻抽屉 1 次，偏道具' },
        { prop: 'table',   desc: '低矮 · 可翻越（一次 -2 AP） · 按 F 翻桌面 1 次，偏道具' },
        { prop: 'crate',   desc: '低矮 · 可翻越（一次 -2 AP） · 按 F 撬开能翻 2 次，偏弹药' },
        { prop: 'chair',   desc: '能站，不挡路' },
        { prop: 'plant',   desc: '装饰，不挡路' },
        { prop: 'cabinet', desc: '高 · 挡视线，翻不过 · 按 F 翻 2 次，偏道具和子弹' },
        { prop: 'rack',    desc: '高 · 挡视线，翻不过' },
        { prop: 'server',  desc: '高 · 挡视线，翻不过' }
      ]
    },
    {
      title: '地面与门',
      rows: [
        { tile: 'concrete', desc: '走廊，每格 1 AP' },
        { tile: 'carpet',   desc: '办公室，每格 1 AP' },
        { tile: 'machine',  desc: '机房，每格 1 AP' },
        { tile: 'door',     desc: '门 · 关着时挡视线也不通人，站旁边按 E 或点门单独开合（不花 AP，一回合一次）' }
      ]
    }
  ];

  var TILE_BY_KEY = { concrete: T.CONCRETE, carpet: T.CARPET, machine: T.MACHINE, door: T.DOOR };
  var codexEl = null;

  function codexEntry(row) {
    if (row.key) {
      return { cvs: keyIcon(row.key), name: row.name, desc: row.desc || '' };
    }
    if (row.prop) {
      return { cvs: propIcon(row.prop), name: SOP.PROPS[row.prop].name, desc: row.desc || '' };
    }
    if (row.tile) {
      var t = TILE_BY_KEY[row.tile];
      var info = SOP.FLOOR_INFO ? SOP.FLOOR_INFO[t] : null;
      return { cvs: tileIcon(t), name: (info && info.name) ? info.name : row.tile, desc: row.desc || '' };
    }
    return { cvs: specialIcon(row.icon), name: row.title, desc: row.desc || '' };
  }

  function buildCodex() {
    var box = el('legend');
    if (!box || !SOP.PROPS.desk) return;

    var total = 0;
    for (var g = 0; g < CODEX_GROUPS.length; g++) total += CODEX_GROUPS[g].rows.length;

    box.innerHTML =
      '<button id="btnCodex" style="padding:6px 10px;font-size:12px;" ' +
      'title="点开查图标含义，地图上指着格子也会提示">图鉴 · ' + total + ' 项</button>';

    var wrap = document.createElement('div');
    wrap.id = 'codex';
    wrap.innerHTML =
      '<div class="mask" data-close="1"></div>' +
      '<div class="panel">' +
        '<div class="head">' +
          '<span class="ttl">图鉴</span>' +
          '<input id="codexSearch" type="text" placeholder="搜索：桌子 / 迷雾 / 翻越 / 按键" autocomplete="off">' +
          '<button class="x" data-close="1">关闭 ✕</button>' +
        '</div>' +
        '<div class="body" id="codexBody"></div>' +
      '</div>';
    document.body.appendChild(wrap);
    codexEl = wrap;

    var body = el('codexBody');
    var entries = [];
    var html = '';
    for (var gi = 0; gi < CODEX_GROUPS.length; gi++) {
      var grp = CODEX_GROUPS[gi];
      html += '<div class="grp"><div class="gt">' + esc(grp.title) + '</div><div class="grid">';
      for (var ri = 0; ri < grp.rows.length; ri++) {
        var e = codexEntry(grp.rows[ri]);
        entries.push(e);
        html += '<div class="cdx" data-q="' + esc((e.name + ' ' + e.desc).toLowerCase()) + '">' +
                  '<i class="ico" data-i="' + (entries.length - 1) + '"></i>' +
                  '<div class="txt"><b>' + esc(e.name) + '</b><span>' + esc(e.desc) + '</span></div>' +
                '</div>';
      }
      html += '</div></div>';
    }
    html += '<div class="empty" id="codexEmpty" style="display:none;">没有匹配的条目</div>';
    body.innerHTML = html;

    // canvas 塞不进 innerHTML，图标按顺序补回去
    var slots = body.getElementsByClassName('ico');
    for (var s = 0; s < slots.length; s++) {
      var idx = parseInt(slots[s].getAttribute('data-i'), 10);
      if (entries[idx]) slots[s].appendChild(entries[idx].cvs);
    }

    el('btnCodex').addEventListener('click', openCodex);
    var closer = wrap.querySelectorAll('[data-close]');
    for (var c = 0; c < closer.length; c++) closer[c].addEventListener('click', closeCodex);
    var search = el('codexSearch');
    if (search) search.addEventListener('input', function () { filterCodex(this.value); });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && codexEl && codexEl.className.indexOf('on') >= 0) closeCodex();
    });
  }

  function openCodex() {
    if (!codexEl) return;
    codexEl.className = 'on';
    document.body.classList.add('lock');
    var s = el('codexSearch');
    if (s) { s.value = ''; filterCodex(''); }
    setTimeout(function () { if (s) s.focus(); }, 20);
  }

  function closeCodex() {
    if (!codexEl) return;
    codexEl.className = '';
    document.body.classList.remove('lock');
    var b = el('btnCodex');
    if (b) b.blur();
  }

  function filterCodex(q) {
    if (!codexEl) return;
    var keys = String(q || '').toLowerCase().trim().split(/\s+/);
    if (keys.length === 1 && !keys[0]) keys = [];
    var cards = codexEl.getElementsByClassName('cdx');
    var shown = 0;
    for (var i = 0; i < cards.length; i++) {
      var hay = cards[i].getAttribute('data-q') || '';
      var ok = true;
      for (var k = 0; k < keys.length; k++) {
        if (hay.indexOf(keys[k]) < 0) { ok = false; break; }
      }
      cards[i].style.display = ok ? '' : 'none';
      if (ok) shown++;
    }
    var grps = codexEl.getElementsByClassName('grp');
    for (var g = 0; g < grps.length; g++) {
      var vis = 0, cs = grps[g].getElementsByClassName('cdx');
      for (var j = 0; j < cs.length; j++) if (cs[j].style.display !== 'none') vis++;
      grps[g].style.display = vis ? '' : 'none';
    }
    var empty = el('codexEmpty');
    if (empty) empty.style.display = shown ? 'none' : '';
  }

  /* 任务清单：文件几份、终端破到第几段、都离你多远 */
  function stepCostTo(a, t) {
    if (!a || !a.alive) return null;
    var res = SOP.findPath(mapObj, a.x, a.y, t.from.x, t.from.y);
    return res ? res.cost : null;
  }

  var TASK_ICON = { doc: '▢', hack: '▣', sabotage: '✸', kill: '☠' };

  function taskLine(t, mine) {
    var nm = (SOP.PROPS[t.type] && SOP.PROPS[t.type].name) || '柜子';
    var color = t.done ? '#4ee1a0' : (t.kind === 'hack' ? '#7fe0ff' : (t.kind === 'sabotage' ? '#ffb347' : (t.kind === 'kill' ? '#ff8080' : '#cfe0ee')));
    var head = (t.done ? '✓' : TASK_ICON[t.kind] || '▢');

    if (t.kind === 'kill') {
      return '<div style="color:' + color + ';font-size:13px;">' + head + ' ' +
             (t.name || '关键目标') + (t.done ? '　已清除' : '　还活着') + '</div>';
    }

    var label;
    if (t.kind === 'doc') label = nm + ' · ' + coord(t.from);
    else if (t.kind === 'sabotage') label = nm + ' 安炸药 · ' + coord(t.from);
    else {
      var pips = '';
      for (var k = 0; k < t.need; k++) pips += (k < t.prog ? '▮' : '▯');
      label = '终端 ' + pips + ' · ' + coord(t.from);
    }

    var tail = '';
    if (!t.done) {
      var cost = stepCostTo(mine, t);
      tail = (cost === null ? ' · 路不通' : ' · 约 ' + cost + ' 步');
      if (t.need > 1 && t.kind !== 'sabotage') tail += ' · ' + t.prog + '/' + t.need;
    } else {
      tail = (t.kind === 'sabotage' ? '　已布置' : '');
    }
    return '<div style="color:' + color + ';font-size:13px;">' + head + ' ' + label + tail + '</div>';
  }

  function missionPanelHtml(mine) {
    var mi = state && state.mission;
    if (!mi || !mi.tasks || !mi.tasks.length) {
      return '<div style="color:#5b7085;font-size:12px;">这局只要求撤离</div>';
    }
    var h = '';
    h += '<div style="color:#8fa6bb;font-size:12px;letter-spacing:1px;">' +
         (mi.title || '任务') + '</div>';
    for (var i = 0; i < mi.tasks.length; i++) h += taskLine(mi.tasks[i], mine);

    var lack = missionLeft();
    h += '<div style="margin-top:3px;font-size:12px;line-height:1.5;color:' +
         (lack.count ? '#ffb347' : '#4ee1a0') + ';">' +
         (lack.count ? '撤离条件：还差 ' + missionNeedTxt(lack) : '撤离条件已满足 · 去撤离点') +
         '</div>';
    return h;
  }

  /* ============================================================
     侧栏
     ============================================================ */
  var introRef = null;
  var introArmedGuest = false;
  var lastSeen = {};          // 房主侧：客端最后一次有动静的时间（看门狗用）   // 客端只在房主开新局时看开场，自己刚进房间不播
  /* 新的一局（state 换了对象）就播一次开局仪式；?nointro 跳过 */
  function maybeIntro() {
    if (!state || !state.mission) return;
    if (introRef === state) return;
    introRef = state;
    /* 客端只在房主"重开"这一次看开场。state 每次广播都是新对象，
       introRef 的比对在客端永远不相等，所以这个标志必须用完就清，
       否则重开之后再点一次「行动完毕」就会把开场又放一遍。 */
    if (!isHost) {
      if (!introArmedGuest) return;
      introArmedGuest = false;
    }
    if (location.search.indexOf('nointro') >= 0) return;
    if (!window.MissionIntro) return;
    window.MissionIntro.play(state.mission);
  }

  function paintItemBar(mine) {
    var bar = el('itemBar');
    if (!bar) return;
    var kindEl = el('itemKinds');
    if (kindEl) kindEl.textContent = SOP.ITEM_ORDER.length + ' 种';
    var list = (mine && mine.items) || [];
    var sig = (mine ? mine.ap : 'x') + '|';
    for (var i = 0; i < SOP.ITEM_SLOTS; i++) {
      var it = list[i];
      sig += (it ? it.key + ':' + it.left : '-') + ',' + (aimItem === i ? 'a' : '') + ';';
    }
    sig += (state && state.over ? 'O' : '') + (mine && mine.alive ? 'L' : 'D');
    if (bar.__sig === sig) return;
    bar.__sig = sig;

    bar.innerHTML = '';
    for (var j = 0; j < SOP.ITEM_SLOTS; j++) {
      var b = document.createElement('button');
      b.style.cssText = 'flex:1;padding:7px 3px;font-size:12px;line-height:1.45;';
      (function (idx) {
        var it2 = list[idx];
        if (!it2) {
          b.textContent = '空槽';
          b.style.opacity = '0.35';
          b.onclick = function () { toast('这格是空的 · 开局的战前准备里能换'); };
          return;
        }
        var def = SOP.ITEMS[it2.key];
        b.innerHTML = def.name + '<br><span style="font-size:11px;color:#5b7085;">×' + it2.left +
                      ' · ' + (def.ap ? def.ap + 'AP' : '免费') + '</span>';
        var dis = it2.left <= 0 || !mine || mine.ap < def.ap || (state && state.over) || !mine.alive;
        b.style.opacity = dis ? '0.42' : '1';
        if (aimItem === idx) { b.style.borderColor = '#ffd666'; b.style.color = '#ffd666'; }
        b.onclick = function () { doItem(idx); };
      })(j);
      bar.appendChild(b);
    }
  }

  function updateUI() {
    if (!state) return;
    maybeIntro();

    var html = '';
    for (var i = 0; i < state.agents.length; i++) {
      var a = state.agents[i];
      var c = SOP.CLASSES[a.cls];
      var dead = !a.alive;
      html += '<div class="pl' + (a.id === me.name ? ' me' : '') + '">' +
                '<span class="dot" style="background:' + (dead ? '#2a3542' : c.color) + '"></span>' +
                '<span class="nm">' + esc(a.id) + '</span>' +
                '<span class="ap">' + (dead ? '阵亡' : c.name + ' · ' + a.hp + '/' + a.maxHp + ' · AP' + a.ap +
                  (a.ready ? ' · ✔' : '') + (a.absent ? ' · 掉线' : '') +
                  (a.forced === state.turn ? ' · 托管' : '')) + '</span>' +
              '</div>';
    }
    if (!html) html = '<div style="color:#5b7085;font-size:13px;">等待特工接入…</div>';
    el('plist').innerHTML = html;

    var tier = ALERT_TIERS[alertTier()];
    el('alertBig').textContent = state.alert + ' / ' + ALERT_MAX;
    el('alertBig').style.color = tier.color;
    if (el('alertTier')) {
      el('alertTier').textContent = tier.name;
      el('alertTier').style.color = tier.color;
    }
    if (el('alertDesc')) el('alertDesc').textContent = tier.desc;
    var nowTier = alertTier();
    if (uiTier >= 0 && nowTier > uiTier && !state.over) toast('警戒升级：' + ALERT_TIERS[nowTier].name);
    uiTier = nowTier;
    el('turnNum').textContent = state.turn;

    var mine = myAgent();
    var info = '<div style="color:#5b7085;font-size:13px;">还没分配到特工</div>';
    if (mine) {
      var wk = SOP.currentWeapon(mine);
      var w = SOP.WEAPONS[wk];
      var ammo;
      if (w.slot === 'gun') {
        var slot = mine[mine.wslot];
        ammo = '<div style="color:#8fa6bb;">弹匣 ' + slot.mag + ' / ' + w.mag + '　备弹 ' + slot.reserve + '</div>';
      } else {
        ammo = '<div style="color:#8fa6bb;">近战 · 无弹药限制</div>';
      }
      info =
        '<div style="color:' + SOP.CLASSES[mine.cls].color + ';">' + SOP.CLASSES[mine.cls].name +
        '　HP ' + mine.hp + '/' + mine.maxHp + '　AP ' + mine.ap + '/' + AP_MAX + '</div>' +
        '<div>' + w.name + '　射程 ' + w.range + '（必中 ' + SOP.sureRange(wk) + '）　伤害 ' + w.dmg +
        ((SOP.shotApCost ? SOP.shotApCost(wk) : 1) > 1 ? '　开火 ' + SOP.shotApCost(wk) + ' AP' : '') +
        (w.burst ? '　连射 1~3' : '') + '</div>' +
        ammo;
      if (mine.loot) {
        var lw = SOP.WEAPONS[mine.loot.key];
        info += '<div style="color:#ffd666;">缴获 ' + lw.name + '　弹匣 ' + mine.loot.mag + '/' + lw.mag +
                '　备弹 ' + mine.loot.reserve +
                (mine.wslot === 'loot' ? '　· 手里拿着' : '　· 按 G 换上（0 AP）') + '</div>';
      }
      var spareTxt = [];
      if (mine.spare) {
        for (var ci = 0; ci < SOP.AMMO_ORDER.length; ci++) {
          var ck = SOP.AMMO_ORDER[ci];
          if (mine.spare[ck] > 0) {
            spareTxt.push((SOP.AMMO[ck] ? SOP.AMMO[ck].name : ck) + ' ×' + mine.spare[ck]);
          }
        }
      }
      if (spareTxt.length) {
        info += '<div style="color:#8fa6bb;font-size:12px;">弹袋 ' + spareTxt.join('　') + '</div>';
      }
      if (sniperOnMe(mine)) {
        info += '<div style="color:#ff6b6b;">🎯 被狙击手瞄着 · 挪一格就能躲</div>';
      }
    }
    el('meInfo').innerHTML = info;

    // 缴获了枪才亮出第四个枪位按钮
    var b4 = el('btnW4');
    if (b4) {
      if (mine && mine.loot) {
        b4.style.display = '';
        b4.textContent = '缴获·' + SOP.WEAPONS[mine.loot.key].name;
        b4.style.color = mine.wslot === 'loot' ? '#ffd666' : '';
        b4.style.borderColor = mine.wslot === 'loot' ? '#8a6a25' : '';
      } else {
        b4.style.display = 'none';
      }
    }

    // 目标方位
    var objBox = el('objInfo');
    if (objBox) {
      if (mine && mine.alive) {
        var res = SOP.findPath(mapObj, mine.x, mine.y, state.objective.x, state.objective.y);
        var dx = state.objective.x - mine.x, dy = state.objective.y - mine.y;
        var dirTxt = '';
        if (Math.abs(dy) > Math.abs(dx)) dirTxt = dy < 0 ? '北' : '南';
        else if (Math.abs(dx) > Math.abs(dy)) dirTxt = dx < 0 ? '西' : '东';
        else dirTxt = (dy < 0 ? '北' : '南') + (dx < 0 ? '西' : '东');
        objBox.innerHTML =
          '<div style="color:#ffd666;">' + (res ? '约 ' + res.cost + ' 步' : '无通路') +
          '　方位 ' + dirTxt + '</div>' +
          '<div style="color:#5b7085;font-size:12px;">目标点在 ' + coord(state.objective) + '</div>';
      } else {
        objBox.innerHTML = '<div style="color:#5b7085;">—</div>';
      }
    }

    // 任务清单
    var misBox = el('misInfo');
    if (misBox) misBox.innerHTML = missionPanelHtml(mine);

    paintItemBar(mine);

    if (mine) {
      // 战前准备：只有第一回合、没开过枪之前还能改
      var be = el('btnEquip');
      if (be) {
        var okE = canEquip();
        be.style.opacity = okE ? '1' : '0.4';
        be.style.borderColor = okE ? '#8a6a25' : '#2c415a';
        be.style.color = okE ? '#ffd666' : '#7d8fa3';
        be.textContent = okE ? '战前准备 · 换装（B）' : '装备已定 · 开局后不可改';
      }
      el('btnW1').style.opacity = mine.wslot === 'primary' ? '1' : '0.5';
      el('btnW2').style.opacity = mine.wslot === 'secondary' ? '1' : '0.5';
      el('btnW3').style.opacity = mine.wslot === 'knife' ? '1' : '0.5';

      var opts = peekOptions(mine);
      var bp = el('btnPeek');
      if (bp) {
        if (mine.peek) {
          bp.style.display = 'none';
        } else {
          bp.style.display = 'block';
          var ready = mine.ap <= 0 && opts.length > 0 && !state.over;
          bp.textContent = opts.length
            ? (mine.ap > 0 ? '探头（行动点用完后可用）' : '探头观察（剩 ' + opts.length + ' 处）')
            : '探头（此处没有墙角/门框）';
          bp.style.opacity = ready ? '1' : '0.45';
          bp.style.borderColor = ready ? '#8a6a25' : '#2c415a';
          bp.style.color = ready ? '#ffd666' : '#7d8fa3';
        }
      }
      var bu = el('btnUnpeek');
      if (bu) bu.style.display = mine.peek ? 'block' : 'none';

      // 开门按钮：站在门边上、这扇门这回合还没动过的时候才亮（不花 AP，不再看余量）
      var bd = el('btnDoor');
      if (bd) {
        var near = adjDoor(mine);
        var used = false;
        if (near) {
          var gg = doorGroup(near.x, near.y);
          for (var gi = 0; gi < gg.length; gi++) if (state.doorOp[gg[gi]] === state.turn) used = true;
        }
        var canDoor = !!near && !used && !state.over;
        bd.textContent = near
          ? (SOP.doorClosed(mapObj, near.x, near.y) ? '推开门 · E' + DOOR_AP_BTN : '带上门 · E' + DOOR_AP_BTN)
          : '开关门 · E（身边没有门）';
        bd.style.opacity = canDoor ? '1' : '0.42';
        bd.style.borderColor = canDoor ? '#8a6a25' : '#2c415a';
        bd.style.color = canDoor ? '#ffd666' : '#7d8fa3';
      }

      // 搜索/接入按钮：脚边有任务物件才亮，一回合只准动一次
      var bu2 = el('btnUse');
      if (bu2) {
        var ut = touchTarget(mine);
        var utUsed = !!(ut && state.objOp && state.objOp[ut.id] === state.turn);
        var utCost = ut ? (ut.kind === 'doc' ? SEARCH_AP : (ut.kind === 'sabotage' ? PLANT_AP : HACK_AP)) : 0;
        var canUse = !!ut && !utUsed && mine.ap >= utCost && !state.over;
        var utLabel;
        if (!ut) {
          /* 脚边没有任务物件时，F 会退到「翻家具」那条路上，按钮别再说身边没东西 */
          var ln2 = lootNear(mine);
          if (ln2 && !state.over) {
            utLabel = '翻找' + ((SOP.LOOT_PROPS[ln2.type] && SOP.LOOT_PROPS[ln2.type].label) || '家具') +
                      ' · F（-' + LOOT_AP + ' AP）';
            canUse = mine.ap >= LOOT_AP;   // 翻一件家具要 1 AP，按钮别写「不花 AP」
          } else {
            utLabel = '搜索 / 接入 · F（身边没有能搜的东西）';
          }
        } else if (utUsed) {
          utLabel = '这回合动过了 · 等下回合';
        } else if (ut.kind === 'doc') {
          utLabel = '搜查' + ((SOP.PROPS[ut.type] && SOP.PROPS[ut.type].name) || '柜子') +
                    ' · F（-' + SEARCH_AP + ' AP' +
                    (ut.need > 1 ? ' · ' + ut.prog + '/' + ut.need : '') + '）';
        } else if (ut.kind === 'sabotage') {
          utLabel = '在' + ((SOP.PROPS[ut.type] && SOP.PROPS[ut.type].name) || '设备') +
                    '上贴炸药 · F（-' + PLANT_AP + ' AP）';
        } else {
          utLabel = '接入终端 · F（-' + HACK_AP + ' AP · ' + ut.prog + '/' + ut.need + '）';
        }
        bu2.textContent = utLabel;
        bu2.style.opacity = canUse ? '1' : '0.42';
        bu2.style.borderColor = canUse ? '#2c6b52' : '#2c415a';
        bu2.style.color = canUse ? '#4ee1a0' : '#7d8fa3';
      }

      el('btnReady').textContent = mine.ready ? '已完毕 ✓（再按可取消）' : '行动完毕';      el('btnReady').style.color = mine.ready ? '#4ee1a0' : '#cfe0ee';
      el('btnReady').style.borderColor = mine.ready ? '#2c6b52' : '#2c415a';
      el('btnReady').style.background = mine.ready ? '#12251d' : '#1a2836';
    }

    if (isHost) {
      var ok = allReady();
      el('btnEnd').style.opacity = (state.over || !ok) ? '0.35' : '1';
      el('btnEnd').textContent = state.over ? '本局已结束' : (ok ? '结算回合' : '等待队友完成行动');
    }
    if (el('btnAbort')) {
      /* 只有"席位里真有人回不来"时才亮，别让这按钮变成随便弃局的捷径 */
      var goneLobby = state.agents.some(function (x) { return x.alive && x.absent; });
      el('btnAbort').style.display = (isHost && !state.over && goneLobby) ? 'block' : 'none';
    }
    if (el('btnRestart')) el('btnRestart').style.display = (isHost && state.over) ? 'block' : 'none';
    if (el('clientRestartHint')) el('clientRestartHint').style.display = (!isHost && state.over) ? 'block' : 'none';

    var logHtml = '';
    for (var n = 0; n < state.notes.length; n++) {
      logHtml += '<div><b>▸</b> ' + esc(state.notes[n]) + '</div>';
    }
    el('log').innerHTML = logHtml;
  }

  /* ============================================================
     输入
     ============================================================ */
  function cellFromEvent(ev) {
    var r = canvas.getBoundingClientRect();
    var sx = canvas.width / r.width;
    var sy = canvas.height / r.height;
    var cx = ev.clientX - r.left;
    var cy = ev.clientY - r.top;
    if (cx < 0 || cy < 0 || cx > r.width || cy > r.height) return null;
    var x = Math.floor((cx * sx + cam.x) / SOP.CELL);
    var y = Math.floor((cy * sy + cam.y) / SOP.CELL);
    if (!SOP.inb(x, y)) return null;
    return { x: x, y: y };
  }

  canvas.addEventListener('click', function (ev) {
    var c = cellFromEvent(ev);
    if (!c) return;
    if (aimItem >= 0) {                       // 端着投掷物的时候，点哪扔哪
      var ai = aimItem;
      aimItem = -1;
      sendItem(ai, c.x, c.y);
      updateUI();
      return;
    }
    if (findEnemyAt(c.x, c.y)) { doAttack(c.x, c.y); return; }
    // 点任务物件（桌子/文件柜/机柜）= 搜查 / 接入；站得远就自己给提示
    var tg = targetAt(c.x, c.y);
    if (tg) { doUse(tg.id); return; }
    // 点木箱 / 抽屉 / 文件柜 = 翻一把（站得远就自己给提示）
    var lpi = mapObj && mapObj.propOf ? mapObj.propOf[SOP.idx(c.x, c.y)] : -1;
    if (lpi >= 0 && findLootByProp(lpi)) { doLootProp(lpi); return; }
    // 点门 = 独立发起一次开关门动作（要站在旁边、不花 AP）；其余照旧走位
    if (mapObj && mapObj.map[SOP.idx(c.x, c.y)] === T.DOOR && doorGroup(c.x, c.y).length) {
      doToggleDoor(c.x, c.y);
      return;
    }
    doMove(c.x, c.y);
  });

  canvas.addEventListener('mousemove', function (ev) {
    if (!state || !mapObj) return;
    var c = cellFromEvent(ev);
    hover = c || { x: -1, y: -1 };
    var mine = myAgent();
    if (!c || !mine || !mine.alive) { previewPath = null; render(); return; }
    if (findEnemyAt(c.x, c.y) || !SOP.walkable(mapObj, c.x, c.y)) { previewPath = null; render(); return; }
    var res = SOP.findPath(mapObj, mine.x, mine.y, c.x, c.y);
    previewPath = (res && res.cost <= mine.ap) ? res.path : null;
    render();
  });

  canvas.addEventListener('mouseleave', function () {
    hover = { x: -1, y: -1 };
    previewPath = null;
    render();
  });

  document.addEventListener('keydown', function (ev) {
    if (el('room').style.display !== 'flex') return;
    if (el('equipPanel') && el('equipPanel').className.indexOf('on') >= 0) {
      if (ev.key === 'Escape') closeEquip();
      return;                                  // 装备面板开着，别的键先别管
    }
    if (window.MissionIntro && window.MissionIntro.blocking()) return;   // 开场动画挡着键盘
    var tg = ev.target;
    if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'TEXTAREA')) return;
    if (ev.code === 'Space') {
      ev.preventDefault();
      if (isHost) endTurn();
      else toast('只有房主能结算回合');
      return;
    }
    if (ev.key === 'Escape' && aimItem >= 0) { aimItem = -1; updateUI(); return; }
    if (ev.key === '1') doSwap('primary');
    if (ev.key === '2') doSwap('secondary');
    if (ev.key === '3') doSwap('knife');
    if (ev.key === '4') doItem(0);
    if (ev.key === '5') doItem(1);
    if (ev.key === 'b' || ev.key === 'B') openEquip();
    if (ev.key === 'r' || ev.key === 'R') doReload();
    if (ev.key === 'q' || ev.key === 'Q') doPeek();
    if (ev.key === 'x' || ev.key === 'X') doUnpeek();

    var k = (ev.key || '').toLowerCase();
    if (k === 'e') { ev.preventDefault(); doDoorAction(); return; }
    if (k === 'f') { ev.preventDefault(); doUse(); return; }
    if (k === 'g') { ev.preventDefault(); doSwap('loot'); return; }
    if (k === 'w' || k === 'arrowup') { ev.preventDefault(); tryStep(0, -1); return; }
    if (k === 's' || k === 'arrowdown') { ev.preventDefault(); tryStep(0, 1); return; }
    if (k === 'a' || k === 'arrowleft') { ev.preventDefault(); tryStep(-1, 0); return; }
    if (k === 'd' || k === 'arrowright') { ev.preventDefault(); tryStep(1, 0); return; }
    if (ev.key === 'Enter') doReady();
  });

  /* 每帧渲染：移动动画、镜头跟随都靠它 */
  (function frameLoop(ts) {
    requestAnimationFrame(frameLoop);
    if (!state || !mapObj) return;
    try {
      render(ts);
    } catch (e) {
      // 一处画崩不能让整张棋盘黑掉：报一次错，然后继续下一帧
      if (!frameLoop.warned) {
        frameLoop.warned = true;
        console.error('[render] 这一帧画崩了：', e);
      }
    }
  })(0);

  buildCodex();

  /* ---------------- 按钮 ---------------- */
  el('btnCreate').addEventListener('click', hostCreate);
  el('btnJoin').addEventListener('click', clientJoin);
  el('btnEnd').addEventListener('click', endTurn);

  el('btnForce').addEventListener('click', function () {
    if (!isHost || !state || state.over) return;
    var names = [];
    for (var fi = 0; fi < state.agents.length; fi++) {
      var fa = state.agents[fi];
      if (fa.alive && !fa.ready) {
        fa.ready = true;
        /* 只管这一回合：记成 forced，回合推进时清掉。
           以前这里写的是 absent = true，等于把人家永久判成掉线——
           下一回合他照常走位、房主界面还挂着「掉线」，再点结算又跳过他。 */
        if (fa.id !== me.name) fa.forced = state.turn;
        names.push(fa.id);
      }
    }
    if (!names.length) { el('btnForce').style.display = 'none'; return; }
    pushNote('🛠 房主托管了：' + names.join('、') + '（这一回合按行动完毕算）');
    el('btnForce').style.display = 'none';
    afterChange();
    endTurn();
  });
  if (el('btnAbort')) el('btnAbort').addEventListener('click', function () {
    if (!isHost || !state || state.over) return;
    var gone = state.agents.filter(function (x) { return x.alive && x.absent; })
      .map(function (x) { return x.id; });
    if (!gone.length) return;
    if (!window.confirm('结束本局？\n\n席位里 ' + gone.join('、') + ' 已经确认回不来了。\n' +
      '这一局直接中止、进度不保留，结束后可以点「再来一局」重开。')) return;
    state.over = 'abort';
    state.abandoned = gone.slice();   // 记下来：重开时释放这些席位
    /* 只留一条，「重开时释放席位」这句等真重开时再报，免得一次刷满 4 条 */
    pushNote('⏹ 房主结束了本局（' + gone.join('、') + ' 回不来）');
    setEvent('本局中止');
    afterChange();
    updateUI();
  });
  if (el('btnRestart')) el('btnRestart').addEventListener('click', restartRound);

  /* 本地测试后门：?dbg 时可从控制台摆弄局面 */
  if (location.search.indexOf('dbg') >= 0) {
    window.__dbg = {
      state: function () { return state; },
      setOver: function (v) { if (state) { state.over = v; afterChange(); updateUI(); } },
      restart: restartRound,
      /* 调 bug 用的三件套：强制换个任务、把某个敌人打成半死、原地开一枪 */
      forceKillTask: function () {
        if (!state || !state.enemies.length) return null;
        var e = state.enemies[0];
        state.mission = { kind: 'eliminate', title: '清除关键目标', brief: '', tasks: [
          { kind: 'kill', id: 'T1', enemy: e.id, name: e.name, type: e.type,
            x: -1, y: -1, cells: [], from: null, need: 1, prog: 0, done: false }] };
        if (typeof drawMissionTargetMarks === 'function') {}
        afterChange(); updateUI();
        return e.id;
      },
      weak: function (id, hp) {
        for (var i = 0; i < state.enemies.length; i++) {
          if (state.enemies[i].id === id) { state.enemies[i].hp = hp; return true; }
        }
        return false;
      },
      shoot: function (x, y) { doAttack(x, y); },
      ap: function (n) { var a = myAgent(); if (a) a.ap = n; afterChange(); },
      left: function () { var l = missionLeft(); return { count: l.count, total: l.total }; },
      checkEnd: function () { checkEnd(); afterChange(); updateUI(); },
      walkable: function (x, y) { return SOP.inb(x, y) && mapObj.cost[SOP.idx(x, y)] === 1; },
      los: function (x0, y0, x1, y1) { return SOP.hasLOS(mapObj, x0, y0, x1, y1); },
      place: function (x, y) { var a = myAgent(); if (a) { a.x = x; a.y = y; } afterChange(); }
    };
  }
  el('btnW1').addEventListener('click', function () { doSwap('primary'); });
  el('btnW2').addEventListener('click', function () { doSwap('secondary'); });
  el('btnW3').addEventListener('click', function () { doSwap('knife'); });
  if (el('btnW4')) el('btnW4').addEventListener('click', function () { doSwap('loot'); });
  el('btnReload').addEventListener('click', doReload);
  if (el('btnEquip')) el('btnEquip').addEventListener('click', openEquip);
  if (el('epCancel')) el('epCancel').addEventListener('click', closeEquip);
  if (el('epOk')) el('epOk').addEventListener('click', submitEquip);
  if (el('btnDoor')) el('btnDoor').addEventListener('click', doDoorAction);
  if (el('btnUse')) el('btnUse').addEventListener('click', function () { doUse(); });
  if (el('btnPeek')) el('btnPeek').addEventListener('click', doPeek);
  if (el('btnUnpeek')) el('btnUnpeek').addEventListener('click', doUnpeek);
  el('btnReady').addEventListener('click', doReady);
  el('btnQuit').addEventListener('click', function () {
    /* 先喊一声再关通道：以前是 Net.leave() 把通道直接关掉，bye 消息发不出去，
       房主要等满 12 秒心跳超时才把席位标成掉线。 */
    if (!isHost && me.name) Net.send({ t: 'bye', name: me.name });
    setTimeout(function () { Net.leave(); location.reload(); }, 300);
  });
  el('btnCopy').addEventListener('click', function () {
    var text = roomCode || '';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('房间码已复制'); },
        function () { toast('复制失败，手动抄：' + text); });
    } else {
      toast('房间码：' + text);
    }
  });
  el('inCode').addEventListener('input', function () {
    this.value = this.value.toUpperCase();
  });

  /* 调试钩子：控制台里能手动造一局，排查生成/画图问题用，正常玩不碰它 */
  if (typeof window !== 'undefined') {
    window.__SOP_DEBUG = {
      buildWorld: buildWorld,
      addAgent: addAgent,
      setState: function (s) { state = s; },
      setMe: function (n) { me.name = n; },
      setHost: function (v) { isHost = !!v; },
      setAp: function (v) { var a = myAgent(); if (a) { a.ap = v; afterChange(); } },
      view: function () { return { cam: cam, disp: disp, vw: VW, vh: VH }; },
      unitPos: function (id, ts) {
        if (!state) return null;
        var u = null, i;
        for (i = 0; i < state.agents.length; i++) if (state.agents[i].id === id) u = state.agents[i];
        for (i = 0; i < state.enemies.length; i++) if (state.enemies[i].id === id) u = state.enemies[i];
        if (!u) return null;
        return unitPos(u, nowMs(ts));
      },
      render: render,
      ui: updateUI,
      map: function () { return mapObj; }
    };
  }

  /* 想直接看图：online.html?auto=1 自动开一局（自己测地图用） */
  /* 调试钩子：地址带 ?dbg=1 才挂出来，给自动化跑测看内部状态用 */
  if (/(\?|&)dbg=1/.test(location.search || '')) {
    window.__game = {
      get state() { return state; },
      get map() { return mapObj; },
  get cam() { return cam; },
      endTurn: endTurn,
      setAlert: function (v) { if (state) { state.alert = Math.max(0, Math.min(ALERT_MAX, v)); updateUI(); } },
      search: function (i) { if (state && state.enemies[i]) startSearch(state.enemies[i]); },
      reinforce: tryReinforce,
      toggleDoor: doToggleDoor,
      doorAction: doDoorAction,
      step: doStep,
      use: doUse,
      attack: doAttack,
      item: doItem,
      sendItem: sendItem,
      openEquip: openEquip,
      submitEquip: submitEquip,
      equipPick: function (o) { equip = o; paintEquip(); },
      aim: function () { return aimItem; },
      smokes: function () { return activeSmokes(); },
      smokeCells: function () { return smokeCells(); },
      sees: function (x, y) { var v = ownVision(); return v ? !!v[SOP.idx(x, y)] : false; },
      sniperOnMe: sniperOnMe,
      fx: function () {          // 开火表现的自检口：有没有弹道 / 火花 / 震动
        var now = nowMs();
        var off = shakeOffset(now);
        return { shots: fxShots.length, hits: fxHits.length, shake: shake.mag,
                 offX: off.x, offY: off.y, lastX: fxLastShk.x, lastY: fxLastShk.y,
                 now: now, renderNow: fxLastNow, t0: shake.t0, dur: shake.dur };
      },
      fxFly: function (ms) { FX_FLY_MS = Math.max(20, ms || 160); },
      fxHit: function (ms) { FX_HIT_MS = Math.max(60, ms || 300); },
      fxShake: function (mag, dur) { addShake(mag === undefined ? 6 : mag, dur || 300); },
      roomCode: function () { return roomCode; },
      targets: missionTargets,
      reroll: function (want) {
        // 测试用：反复抽，抽到 want 这种为止（最多 60 次）
        for (var k = 0; k < 60; k++) {
          state.mission = buildMission(state);
          if (!want || state.mission.kind === want) return state.mission.kind;
        }
        return state.mission.kind;
      },
      mission: function () { return state ? state.mission : null; },
      check: checkEnd,
      ui: updateUI,
      cam: function () { return { x: cam.x, y: cam.y, ready: cam.ready, vw: VW, vh: VH }; },
      teleport: function (x, y) {
        var a = state && state.agents[0];
        if (!a) return false;
        a.x = x; a.y = y; a.peek = null;
        delete disp[a.id];          // 清掉平滑位移，直接落格
        cam.ready = false;          // 相机立刻贴上去
        updateUI();
        return true;
      },
      doorHelp: function () {
        if (!state) return null;
        return { shut: Object.keys(state.doors || {}).length, cells: mapObj ? mapObj.doorCells.length : 0 };
      }
    };
  }

  (function autoTest() {
    try {
      var q = (location.search || '').indexOf('auto=1') >= 0;
      if (!q) return;
      var nm = 'kiroto';
      var m2 = (location.search || '').match(/name=([A-Za-z0-9_\-]+)/);
      if (m2) nm = m2[1];
      el('inName').value = nm;
      setTimeout(function () { hostCreate(); }, 200);
    } catch (e) {}
  })();
})();
