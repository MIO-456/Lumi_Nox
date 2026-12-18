/* ============================================================
   暗影行动：肃清协议 — 核心规则层 v0.4
   墙 / 门 / 房间 / 家具 / 视线遮挡 / 寻路 / 视野 / 战斗数值
   ============================================================ */
var SOP = (function () {

  var W = 45, H = 31, CELL = 40;     // 大图：45 x 31 格，跑图靠镜头跟着走

  /* ---------------- 地块 ---------------- */
  var T = {
    CONCRETE: 0,   // 水泥走廊
    CARPET: 1,     // 办公室地毯
    MACHINE: 2,    // 机房防静电地板
    WALL: 3,       // 墙
    DOOR: 4        // 门洞
  };

  var FLOOR_INFO = {};
  FLOOR_INFO[T.CONCRETE] = { name: '走廊' };
  FLOOR_INFO[T.CARPET] = { name: '办公室' };
  FLOOR_INFO[T.MACHINE] = { name: '机房' };
  FLOOR_INFO[T.DOOR] = { name: '门' };

  /* ---------------- 家具 ----------------
     block: 不能站上去
     vault: 可以翻越，代价 = 该格的移动花费（默认 2 AP / 格）
     tall : 挡视线（文件柜 / 机柜）
     low  : 低矮，不挡视线、可以翻越
  ---------------------------------------- */
  var VAULT_COST = 2;

  var PROPS = {
    desk:    { name: '办公桌', w: 2, h: 1, block: true,  tall: false, vault: true, low: true },
    chair:   { name: '椅子',   w: 1, h: 1, block: false, tall: false },
    cabinet: { name: '文件柜', w: 1, h: 2, block: true,  tall: true  },
    rack:    { name: '机柜',   w: 1, h: 1, block: true,  tall: true  },
    crate:   { name: '木箱',   w: 1, h: 1, block: true,  tall: false, vault: true, low: true },
    table:   { name: '会议桌', w: 3, h: 1, block: true,  tall: false, vault: true, low: true },
    server:  { name: '服务器', w: 2, h: 1, block: true,  tall: true  },
    plant:   { name: '绿植',   w: 1, h: 1, block: false, tall: false }
  };

  /* ---------------- 特工 ---------------- */
  var CLASSES = {
    ghost: { name: '幽灵', color: '#4ee1a0', hp: 5, primary: 'mp5',    secondary: 'silenced', desc: '潜行暗杀',
             items: ['flash', 'adren'] },
    anvil: { name: '铁砧', color: '#5aa9ff', hp: 6, primary: 'm1014',  secondary: 'revolver', desc: '正面突破',
             items: ['stun', 'medkit'] },
    seer:  { name: '先知', color: '#ffb347', hp: 4, primary: 'm4',     secondary: 'm1911',    desc: '侦察支援',
             items: ['keycard', 'flash'] }
  };
  var CLASS_ORDER = ['ghost', 'anvil', 'seer'];

  /* ---------------- 武器 ---------------- */
  var WEAPONS = {
    knife:    { name: '匕首',       slot: 'melee', range: 1,  dmg: 2, mag: 0,  reserve: 0,  reload: 0, silent: true },
    m1911:    { name: 'M1911',      slot: 'gun',   range: 4,  dmg: 2, mag: 12, reserve: 24, reload: 1, ammo: '45' },
    silenced: { name: '消音手枪',   slot: 'gun',   range: 4,  dmg: 2, mag: 7,  reserve: 14, reload: 1, silent: true, ammo: '45' },
    revolver: { name: '大口径左轮', slot: 'gun',   range: 5,  dmg: 3, mag: 6,  reserve: 12, reload: 2, ammo: '357' },
    mp5:      { name: 'MP5 冲锋枪', slot: 'gun',   range: 5,  dmg: 1, mag: 30, reserve: 60, reload: 1,
               burst: [1, 2, 3], burstOdds: [25, 45, 30], ammo: '9mm' },
    m4:       { name: 'M4 卡宾枪',  slot: 'gun',   range: 8,  dmg: 2, mag: 30, reserve: 90, reload: 1, ammo: '556' },
    ak47:     { name: 'AK-47',      slot: 'gun',   range: 7,  dmg: 3, mag: 30, reserve: 60, reload: 1, pierce: 1, ammo: '762' },
    m1014:    { name: 'M1014 霰弹', slot: 'gun',   range: 2,  dmg: 4, mag: 5,  reserve: 15, reload: 1, ammo: '12g' },
    awm:      { name: 'AWM 狙击枪', slot: 'gun',   range: 12, dmg: 5, mag: 5,  reserve: 10, reload: 1, ammo: '338' }
  };

  /* ---------------- 弹药口径 ----------------
     掉落的子弹按口径归类：同口径的枪都吃同一批弹。
     一时用不上的（比如打步枪兵捡到 5.56），先记在"弹袋"里，
     等缴获了同口径的枪、换弹时自动顶上——不是白捡。
     ---------------------------------------- */
  var AMMO = {
    '9mm': { name: '9mm 弹',    color: '#7fb2ff' },
    '45':  { name: '.45 弹',    color: '#a6d18a' },
    '357': { name: '.357 弹',   color: '#c9a0ff' },
    '556': { name: '5.56 弹',   color: '#ffd666' },
    '762': { name: '7.62 弹',   color: '#ff9a5d' },
    '12g': { name: '12 号霰弹', color: '#ff6b6b' },
    '338': { name: '.338 弹',   color: '#4ee1a0' }
  };
  var AMMO_ORDER = ['9mm', '45', '357', '556', '762', '12g', '338'];

  /* ---------------- 搜刮表 ----------------
     哪些家具能翻、翻一次给几份东西、各有多大机会出货。
     rolls = 这件家具一共能翻几次（翻完就空）。
     nothing 是"翻了半天什么都没有"的权重——搜刮得有扑空的可能，不然就没意思了。
     ---------------------------------------- */
  var LOOT_PROPS = {
    crate: { label: '撬木箱',
             rolls: 2, pool: [
               { k: 'ammo',    w: 52 },
               { k: 'item',    w: 24 },
               { k: 'keycard', w: 3  },
               { k: 'nothing', w: 21 } ] },
    desk:  { label: '翻抽屉',
             rolls: 1, pool: [
               { k: 'ammo',    w: 34 },
               { k: 'item',    w: 46 },
               { k: 'keycard', w: 4  },
               { k: 'nothing', w: 16 } ] },
    table: { label: '翻桌面',
             rolls: 1, pool: [
               { k: 'item',    w: 52 },
               { k: 'ammo',    w: 26 },
               { k: 'nothing', w: 22 } ] },
    cabinet: { label: '翻文件柜',
             rolls: 2, pool: [
               { k: 'item',    w: 38 },
               { k: 'ammo',    w: 38 },
               { k: 'keycard', w: 8  },
               { k: 'nothing', w: 16 } ] }
  };

  /* 敌人倒下时身上能摸出多少发同口径的子弹；gun = 掉枪概率（精英才有） */
  var ENEMY_DROPS = {
    grunt:  { ammoMin: 3, ammoMax: 5,  gun: 0 },
    rifle:  { ammoMin: 6, ammoMax: 10, gun: 0 },
    heavy:  { ammoMin: 6, ammoMax: 12, gun: 0.35 },
    sniper: { ammoMin: 4, ammoMax: 8,  gun: 0.50 }
  };
  /* 精英身上可能挂着的枪：捡起来弹匣是满的，备弹 0（要吃自己捡的弹） */
  var LOOT_GUNS = ['ak47', 'm4', 'm1014', 'mp5', 'awm'];

  /* ---------------- 战术道具 ----------------
     kind: throw = 要选落点；self = 直接生效
     r    = 作用半径（格）；range = 最远投掷距离
     carry= 一个槽最多带几份（同种可以占两个槽）
     ---------------------------------------- */
  var ITEMS = {
    flash:   { name: '闪光弹',   kind: 'throw', ap: 1, range: 3, r: 2, carry: 2, color: '#ffffff',
               desc: '砸下去半径 2 格全白屏：两回合看不见、开不了枪，还会乱走' },
    stun:    { name: '震爆手雷', kind: 'throw', ap: 1, range: 3, r: 1, carry: 1, color: '#ffb347',
               desc: '半径 1 格震晕一回合、击退一格，但动静很大（警戒 +2）' },
    smoke:   { name: '烟雾弹',   kind: 'throw', ap: 1, range: 3, r: 2, carry: 1, color: '#c8d2dc',
               desc: '两回合的烟墙：里外都看不穿，敌人没法开枪；你自己也看不清，别一头扎进去' },
    adren:   { name: '肾上腺素', kind: 'self',  ap: 0, carry: 1, color: '#ff5c8a',
               desc: '免费，立刻 +2 AP，但这回合结束掉 1 血' },
    medkit:  { name: '急救包',   kind: 'self',  ap: 2, carry: 2, color: '#4ee1a0',
               desc: '回 3 血，包扎完这一回合就动不了了' },
    keycard: { name: '万能磁卡', kind: 'self',  ap: 1, carry: 1, color: '#5aa9ff',
               desc: '开掉身边最近的电子锁/终端，不触发警报，用一次就没' }
  };
  var ITEM_ORDER = ['flash', 'stun', 'smoke', 'adren', 'medkit', 'keycard'];
  var ITEM_SLOTS = 2;             // 出门只能带两样

  /* ---------------- 敌人 ---------------- */
  var ENEMIES = {
    grunt: { name: '杂兵',   hp: 2, range: 3, dmg: 1, view: 3, armor: 0, color: '#ff6b6b', cal: '9mm' },
    rifle: { name: '步枪兵', hp: 3, range: 5, dmg: 2, view: 4, armor: 0, color: '#ff9a5d', cal: '556' },
    heavy: { name: '重装兵', hp: 5, range: 2, dmg: 3, view: 2, armor: 2, color: '#ff3b3b', cal: '12g' },
    sniper:{ name: '狙击手', hp: 3, range: 10, dmg: 3, view: 6, armor: 0, color: '#b06bff', cal: '338',
             aim: true, desc: '远距离架枪，先瞄一回合再开火；瞄的是格子，走开就躲掉' }
  };

  /* ---------------- 工具 ---------------- */
  function idx(x, y) { return y * W + x; }
  function inb(x, y) { return x >= 0 && x < W && y >= 0 && y < H; }
  function dist(a, b) { return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)); }

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  /* ---------------- 地图生成 ---------------- */
  function createMap(seed) {
    var rng = mulberry32(seed >>> 0);
    function ri(n) { return Math.floor(rng() * n); }
    function chance(p) { return rng() < p; }

    var map = new Array(W * H);
    var block = new Array(W * H);      // 阻挡移动（墙 + 家具）
    var sight = new Array(W * H);      // 阻挡视线（墙 + 高家具）
    var cost = new Array(W * H);       // 进入该格的移动花费；Infinity = 进不去
    var propOf = new Array(W * H);     // 该格所属家具下标，-1 = 空地
    var roomOf = new Array(W * H);
    var i;
    for (i = 0; i < W * H; i++) {
      map[i] = T.WALL; block[i] = true; sight[i] = true; roomOf[i] = -1;
      cost[i] = Infinity; propOf[i] = -1;
    }

    /* --- 0. 布局常量：2 格宽走廊，房间和走廊之间留一格墙 --- */
    var ENTRY_Y = H - 2;                 // 底部主通道的最后一行
    var CORR = 2;                        // 走廊宽度
    var RX0 = 2 + CORR + 1;              // 房间内部最左列
    var RX1 = W - 3 - CORR - 1;          // 房间内部最右列
    var RY0 = 2;
    var RY1 = ENTRY_Y - CORR - 1;        // 房间内部最下行

    /* --- 1. 房间 --- */
    var rooms = [];
    var tries = 0;
    var ROOM_WANT = 10;
    while (rooms.length < ROOM_WANT && tries++ < 4000) {
      var rw = 5 + ri(4);       // 5~8：够放一整排工位
      var rh = 3 + ri(3);       // 3~5
      if (RX1 - RX0 + 1 < rw || RY1 - RY0 + 1 < rh) break;
      var rx = RX0 + ri(RX1 - rw - RX0 + 2);
      var ry = RY0 + ri(RY1 - rh - RY0 + 2);
      var ok = true;
      for (var k = 0; k < rooms.length; k++) {
        var o = rooms[k];
        // 允许两间房共用一面墙，这样房间之间也能互相开门
        if (rx < o.x + o.w + 1 && rx + rw + 1 > o.x &&
            ry < o.y + o.h + 1 && ry + rh + 1 > o.y) { ok = false; break; }
      }
      if (!ok) continue;
      rooms.push({ x: rx, y: ry, w: rw, h: rh, kind: (rooms.length % 3 === 1 ? 'machine' : 'office') });
    }

    for (var r = 0; r < rooms.length; r++) {
      var rm = rooms[r];
      var floorType = rm.kind === 'machine' ? T.MACHINE : T.CARPET;
      for (var yy = rm.y; yy < rm.y + rm.h; yy++) {
        for (var xx = rm.x; xx < rm.x + rm.w; xx++) {
          if (!inb(xx, yy)) continue;
          var ii = idx(xx, yy);
          map[ii] = floorType; block[ii] = false; sight[ii] = false; cost[ii] = 1; roomOf[ii] = r;
        }
      }
    }

    /* --- 2. 先修走廊骨架（保证一定连通）--- */
    var carved = [];
    var keepClear = new Array(W * H);     // 关键通道：不许摆家具，否则房间会被堵死
    for (i = 0; i < W * H; i++) keepClear[i] = false;
    function carve(x, y) {
      if (!inb(x, y)) return;
      var ii = idx(x, y);
      if (map[ii] === T.WALL) {
        map[ii] = T.CONCRETE; block[ii] = false; sight[ii] = false; cost[ii] = 1;
        carved.push({ x: x, y: y });
      }
      keepClear[ii] = true;
    }

    // 底部主通道（特工从这里进场），2 格宽
    for (var cx = 1; cx < W - 1; cx++) {
      for (var t1 = 0; t1 < CORR; t1++) carve(cx, ENTRY_Y - t1);
    }
    // 左右两条纵向回廊，同样 2 格宽
    for (var cy = 1; cy <= ENTRY_Y; cy++) {
      for (var t2 = 0; t2 < CORR; t2++) {
        carve(2 + t2, cy);
        carve(W - 2 - CORR + t2, cy);
      }
    }

    /* --- 3. 每个房间打一条 2 格宽的竖井，接到主通道 ---- */
    for (var r2 = 0; r2 < rooms.length; r2++) {
      var rm2 = rooms[r2];
      var shx = rm2.x + ((rm2.w - CORR) >> 1);
      if (shx < rm2.x + 1) shx = rm2.x + 1;
      if (shx + CORR > rm2.x + rm2.w - 1) shx = rm2.x + rm2.w - 1 - CORR;
      for (var yv = rm2.y + rm2.h; yv <= ENTRY_Y; yv++) {
        for (var t3 = 0; t3 < CORR; t3++) {
          var sx3 = shx + t3, sy3 = yv;
          if (!inb(sx3, sy3)) continue;
          var si3 = idx(sx3, sy3);
          if (map[si3] === T.WALL) {
            map[si3] = (yv === rm2.y + rm2.h) ? T.DOOR : T.CONCRETE;
            block[si3] = false; sight[si3] = false; cost[si3] = 1;
            carved.push({ x: sx3, y: sy3 });
          }
          keepClear[si3] = true;      // 通道里不许摆家具
        }
      }
    }

    /* --- 4. 门：主动在房间边上开口，接隔壁房间或走廊 --- */
    var DOOR_SIDES = [[0, -1], [0, 1], [-1, 0], [1, 0]];   // 上 / 下 / 左 / 右

    function tryDoor(rm, side) {
      var dx = DOOR_SIDES[side][0], dy = DOOR_SIDES[side][1];
      var along = (side <= 1) ? rm.w : rm.h;     // 这条边有多长
      if (along < 3) return false;
      var MAXW = 4;      // 门口到走廊/隔壁房间最多隔 4 格，再远就不开（免得挖出羊肠小道）
      for (var t = 0; t < 16; t++) {
        var pos = 1 + ri(along - 2);
        var bx, by;
        if (side === 0) { bx = rm.x + pos; by = rm.y - 1; }
        else if (side === 1) { bx = rm.x + pos; by = rm.y + rm.h; }
        else if (side === 2) { bx = rm.x - 1; by = rm.y + pos; }
        else { bx = rm.x + rm.w; by = rm.y + pos; }
        if (!inb(bx, by)) continue;
        var bi = idx(bx, by);
        if (map[bi] !== T.WALL) continue;

        // 同一条边上紧挨着已经有门了就别再开，免得排成一排门
        var ux = (side <= 1) ? 1 : 0, uy = (side <= 1) ? 0 : 1;
        var na = inb(bx + ux, by + uy) ? idx(bx + ux, by + uy) : -1;
        var nb = inb(bx - ux, by - uy) ? idx(bx - ux, by - uy) : -1;
        if ((na >= 0 && map[na] === T.DOOR) || (nb >= 0 && map[nb] === T.DOOR)) continue;

        // 朝外挖，直到撞见能走的格子（走廊或者隔壁房间）
        var path = [], cx2 = bx, cy2 = by, hit = false;
        for (var s = 0; s < MAXW; s++) {
          if (!inb(cx2, cy2)) break;
          var ci = idx(cx2, cy2);
          if (map[ci] !== T.WALL) { hit = true; break; }
          path.push(ci);
          cx2 += dx; cy2 += dy;
        }
        if (!hit || !path.length) continue;

        for (var p = 0; p < path.length; p++) {
          map[path[p]] = T.CONCRETE;
          block[path[p]] = false; sight[path[p]] = false; cost[path[p]] = 1;
          keepClear[path[p]] = true;
        }
        map[path[0]] = T.DOOR;                  // 贴着房间的那格 = 门
        var inx = bx - dx, iny = by - dy;       // 房间内侧那格
        if (inb(inx, iny)) keepClear[idx(inx, iny)] = true;
        return true;
      }
      return false;
    }

    for (var r5 = 0; r5 < rooms.length; r5++) {
      var wantDoors = 1 + ri(2);                // 每间房额外开 1~2 个门
      var order = [0, 1, 2, 3];
      for (var s2 = order.length - 1; s2 > 0; s2--) {
        var j2 = ri(s2 + 1), tmp2 = order[s2]; order[s2] = order[j2]; order[j2] = tmp2;
      }
      var got = 0;
      for (var o2 = 0; o2 < order.length && got < wantDoors; o2++) {
        if (tryDoor(rooms[r5], order[o2])) got++;
      }
    }

    /* 兜底：只有一口门的房间再补一个，保证至少两个方向能进出 */
    function countRoomDoors(rm) {
      var n = 0, q;
      for (q = 1; q < rm.w - 1; q++) {
        if (map[idx(rm.x + q, rm.y - 1)] === T.DOOR) n++;
        if (map[idx(rm.x + q, rm.y + rm.h)] === T.DOOR) n++;
      }
      for (q = 1; q < rm.h - 1; q++) {
        if (map[idx(rm.x - 1, rm.y + q)] === T.DOOR) n++;
        if (map[idx(rm.x + rm.w, rm.y + q)] === T.DOOR) n++;
      }
      return n;
    }

    for (var r9 = 0; r9 < rooms.length; r9++) {
      var guard = 0;
      while (countRoomDoors(rooms[r9]) < 2 && guard++ < 6) {
        if (!tryDoor(rooms[r9], [0, 1, 2, 3][ri(4)])) continue;
      }
    }

    /* --- 5. 家具 --- */
    var props = [];
    var propAt = new Array(W * H);
    for (i = 0; i < W * H; i++) propAt[i] = false;

    function areaFree(px, py, pw, ph) {
      for (var ay = py; ay < py + ph; ay++) {
        for (var ax = px; ax < px + pw; ax++) {
          if (!inb(ax, ay)) return false;
          var ai = idx(ax, ay);
          if (map[ai] === T.WALL || map[ai] === T.DOOR) return false;
          if (block[ai]) return false;
          if (propAt[ai]) return false;
          if (keepClear[ai]) return false;
          if (roomOf[ai] < 0) return false;
        }
      }
      return true;
    }
    function placeProp(type, px, py, rot) {
      var def = PROPS[type];
      var pw = rot ? def.h : def.w;
      var ph = rot ? def.w : def.h;
      if (!areaFree(px, py, pw, ph)) return false;
      props.push({ type: type, x: px, y: py, w: pw, h: ph, rot: rot ? 1 : 0 });
      var pi = props.length - 1;
      for (var ay = py; ay < py + ph; ay++) {
        for (var ax = px; ax < px + pw; ax++) {
          var ai = idx(ax, ay);
          propAt[ai] = true;
          propOf[ai] = pi;
          if (def.block) block[ai] = true;
          if (def.tall) sight[ai] = true;
          // 低矮家具可以翻越（花更多行动点钻过去），高家具彻底堵死
          // 不挡路的（椅子、绿植）就是普通平地，别顺手标成进不去
          cost[ai] = !def.block ? 1 : (def.vault ? VAULT_COST : Infinity);
        }
      }
      return true;
    }
    function placeDecor(type, px, py) {
      if (!inb(px, py)) return false;
      var ai = idx(px, py);
      if (propAt[ai] || block[ai]) return false;
      if (map[ai] !== T.CONCRETE) return false;
      props.push({ type: type, x: px, y: py, w: 1, h: 1, rot: 0 });
      propAt[ai] = true;
      propOf[ai] = props.length - 1;
      return true;
    }

    function freeSpot(x, y) {
      if (!inb(x, y)) return false;
      var ai2 = idx(x, y);
      return roomOf[ai2] >= 0 && !block[ai2] && !propAt[ai2] && cost[ai2] === 1;
    }

    /* 办公桌：只摆在房间内圈，两侧都留得下站人的位置——这样"翻桌子"才有意义 */
    function tryDesk(rm3) {
      var iw = rm3.w - 2, ih = rm3.h - 2;
      if (iw < 1 || ih < 1) return false;
      var wantV = ih >= 5 && chance(0.5);
      var type = (!wantV && iw >= 3 && chance(0.22)) ? 'table' : 'desk';

      for (var t = 0; t < 26; t++) {
        var def = PROPS[type];
        var vertical = wantV;
        var pw = vertical ? def.h : def.w;
        var ph = vertical ? def.w : def.h;
        if (pw > iw || ph > ih) {
          vertical = !vertical;
          pw = vertical ? def.h : def.w;
          ph = vertical ? def.w : def.h;
          if (pw > iw || ph > ih) return false;
        }
        var px = rm3.x + 1 + ri(iw - pw + 1);
        var py = rm3.y + 1 + ri(ih - ph + 1);
        if (!areaFree(px, py, pw, ph)) continue;

        // 两条长边都得能站人，否则就成了"靠墙桌子"
        var sideA = [], sideB = [], q;
        if (!vertical) {
          for (q = 0; q < pw; q++) { sideA.push([px + q, py - 1]); sideB.push([px + q, py + ph]); }
        } else {
          for (q = 0; q < ph; q++) { sideA.push([px - 1, py + q]); sideB.push([px + pw, py + q]); }
        }
        var okA = true, okB = true;
        for (q = 0; q < sideA.length; q++) {
          if (!freeSpot(sideA[q][0], sideA[q][1])) okA = false;
          if (!freeSpot(sideB[q][0], sideB[q][1])) okB = false;
        }
        if (!okA || !okB) continue;
        if (!placeProp(type, px, py, vertical ? 1 : 0)) continue;

        // 配一把椅子，贴着桌子长边
        if (chance(0.8)) {
          var side = chance(0.5) ? sideA : sideB;
          var pick = side[ri(side.length)];
          placeProp('chair', pick[0], pick[1]);
        }
        return true;
      }
      return false;
    }

    /* 机房：机柜/服务器贴边摆，中间留过道 */
    function tryMachine(rm3) {
      var placed = 0;
      var wantR = 2 + ri(3);
      for (var t = 0; t < 60 && placed < wantR; t++) {
        var px = rm3.x + ri(rm3.w);
        var py = rm3.y + ri(rm3.h);
        var edgeX = (px === rm3.x || px === rm3.x + rm3.w - 1);
        var edgeY = (py === rm3.y || py === rm3.y + rm3.h - 1);
        if (!edgeX && !edgeY) continue;
        var type = chance(0.22) ? 'server' : 'rack';
        var rot = edgeY && !chance(0.3) ? 0 : 1;
        if (placeProp(type, px, py, rot)) placed++;
      }
      return placed;
    }

    /* 工位排：一整排桌子横/纵贯房间，只留一个过道口
       —— 翻桌子抄近路的场景就是靠它撑起来的 */
    function tryDeskRow(rm3) {
      var iw = rm3.w - 2, ih = rm3.h - 2;
      if (iw < 3 || ih < 1) return false;
      // 房间扁就横排，房间竖就纵排
      var horiz = (iw >= ih);
      var span = horiz ? iw : ih;
      if (span < 3) return false;

      for (var t = 0; t < 8; t++) {
        var placed = 0, gapCell, i;
        if (horiz) {
          var py = rm3.y + 1 + ri(ih);
          var x0 = rm3.x + 1;
          gapCell = chance(0.5) ? x0 : x0 + iw - 1;   // 过道只留在最左或最右
          // 排的两侧都要能站人
          var okH = true;
          for (i = x0; i < x0 + iw; i++) {
            if (!freeSpot(i, py - 1) || !freeSpot(i, py + 1)) { okH = false; break; }
          }
          if (!okH) continue;
          for (var x = x0; x + 1 < x0 + iw; x += 2) {
            if (gapCell === x || gapCell === x + 1) continue;
            if (placeProp('desk', x, py, 0)) placed++;
          }
          if (placed >= 2) {
            for (var c1 = 0; c1 < 2; c1++) {
              if (!chance(0.6)) continue;
              var cx1 = x0 + ri(iw);
              placeProp('chair', cx1, chance(0.5) ? py - 1 : py + 1);
            }
            return true;
          }
        } else {
          var px = rm3.x + 1 + ri(iw);
          var y0 = rm3.y + 1;
          gapCell = chance(0.5) ? y0 : y0 + ih - 1;
          var okV = true;
          for (i = y0; i < y0 + ih; i++) {
            if (!freeSpot(px - 1, i) || !freeSpot(px + 1, i)) { okV = false; break; }
          }
          if (!okV) continue;
          for (var y = y0; y + 1 < y0 + ih; y += 2) {
            if (gapCell === y || gapCell === y + 1) continue;
            if (placeProp('desk', px, y, 1)) placed++;
          }
          if (placed >= 2) {
            for (var c2 = 0; c2 < 2; c2++) {
              if (!chance(0.6)) continue;
              var cy2 = y0 + ri(ih);
              placeProp('chair', chance(0.5) ? px - 1 : px + 1, cy2);
            }
            return true;
          }
        }
      }
      return false;
    }

    for (var r3 = 0; r3 < rooms.length; r3++) {
      var rm3 = rooms[r3];
      var cells3 = rm3.w * rm3.h;
      if (rm3.kind === 'machine') {
        tryMachine(rm3);
        if (chance(0.6)) placeProp('crate', rm3.x + ri(rm3.w), rm3.y + ri(rm3.h));
      } else {
        var made = 0;
        var wantRows = cells3 >= 24 ? 2 : 1;
        for (var rr = 0; rr < wantRows; rr++) {
          if (tryDeskRow(rm3)) made++;
        }
        if (made === 0) {
          var wantDesk = cells3 >= 20 ? 2 : 1;
          for (var wd = 0; wd < wantDesk; wd++) {
            if (!tryDesk(rm3)) break;
          }
        } else if (chance(0.5)) {
          tryDesk(rm3);
        }
        if (chance(0.45)) placeProp('crate', rm3.x + ri(rm3.w), rm3.y + 1 + ri(Math.max(1, rm3.h - 2)));
        if (chance(0.4) && rm3.w >= 4) {
          placeProp('cabinet', rm3.x, rm3.y + ri(rm3.h), 1);
        }
      }
      if (chance(0.35)) placeProp('plant', rm3.x + rm3.w - 1, rm3.y + rm3.h - 1);
    }

    /* --- 5.5 走廊点缀（绿植，不挡路，不占行动）--- */
    for (var dy2 = 2; dy2 < ENTRY_Y - 1; dy2++) {
      for (var dx2 = 2; dx2 < W - 2; dx2++) {
        if (!chance(0.03)) continue;
        placeDecor('plant', dx2, dy2);
      }
    }

    /* --- 6. 出生点：底部主通道，绝对可站 --- */
    var spawns = [[3, ENTRY_Y], [4, ENTRY_Y], [5, ENTRY_Y]];

    /* --- 6.5 窄道：宽走廊里挑几段砌掉一行，收成 1 格宽的狭路 ---
       只堵"同一条通道里的一侧"，另一端永远留活口，
       所以地图连通性不受影响，只是走到那儿就无处可躲了。 */
    var choked = new Array(W * H);
    var chokedList = [];
    for (i = 0; i < W * H; i++) choked[i] = false;

    function chokeCell(gx, gy) {
      var gi = idx(gx, gy);
      map[gi] = T.WALL; block[gi] = true; sight[gi] = true; cost[gi] = Infinity;
      propOf[gi] = -1; choked[gi] = true;
      chokedList.push({ x: gx, y: gy });
    }
    function unchokeCell(gx, gy) {
      var gi = idx(gx, gy);
      map[gi] = T.CONCRETE; block[gi] = false; sight[gi] = false; cost[gi] = 1;
      choked[gi] = false;
    }

    function narrowStretch(horiz, lineA, lineB, from, to, len) {
      var span = to - from + 1;
      if (span < len + 2) return 0;
      var start = from + ri(span - len);
      var kill = chance(0.5) ? lineA : lineB;       // 这次堵哪一侧
      var live = (kill === lineA) ? lineB : lineA;  // 另一侧留着走人
      var made = 0;
      for (var s = 0; s < len; s++) {
        var gx = horiz ? start + s : kill;
        var gy = horiz ? kill : start + s;
        if (!inb(gx, gy)) continue;
        var gi = idx(gx, gy);
        if (map[gi] !== T.CONCRETE) continue;        // 只动走廊，别碰房间/门口
        if (roomOf[gi] >= 0) continue;
        // 出生点周围留一条活路，免得开局就被夹住
        if (Math.abs(gx - spawns[0][0]) + Math.abs(gy - spawns[0][1]) < 7) continue;
        // 对侧也已经被堵的话，这一格再堵就把走廊截断了
        var px2 = horiz ? gx : live, py2 = horiz ? live : gy;
        if (choked[idx(px2, py2)]) continue;

        chokeCell(gx, gy);
        made++;
      }
      return made;
    }

    // 主通道抽三段，左右纵廊各两段 —— 一趟任务里大概会撞上 4~6 处狭路
    for (var nz = 0; nz < 3; nz++) {
      narrowStretch(true, ENTRY_Y - 1, ENTRY_Y, 3, W - 4, 3 + ri(3));
    }
    for (var nz2 = 0; nz2 < 2; nz2++) {
      narrowStretch(false, 2, 3, 4, ENTRY_Y - 3, 3 + ri(3));
      narrowStretch(false, W - 4, W - 3, 4, ENTRY_Y - 3, 3 + ri(3));
    }

    /* 连通性守卫：万一某间房被夹断，把它竖井口的砌块拆回去 */
    function roomUnreachable(dmap) {
      var bad = [];
      for (var k = 0; k < rooms.length; k++) {
        var rmk = rooms[k], okk = false;
        for (var yy2 = rmk.y; yy2 < rmk.y + rmk.h && !okk; yy2++) {
          for (var xx2 = rmk.x; xx2 < rmk.x + rmk.w; xx2++) {
            if (dmap[idx(xx2, yy2)] >= 0) { okk = true; break; }
          }
        }
        if (!okk) bad.push(k);
      }
      return bad;
    }

    function settleReach() {
      var dm = bfs(spawns[0][0], spawns[0][1]);
      var bad = roomUnreachable(dm);
      if (bad.length && chokedList.length) {
        // 先只拆这些房间竖井范围的砌块
        for (var b1 = 0; b1 < bad.length; b1++) {
          var rmb = rooms[bad[b1]];
          for (var c1 = 0; c1 < chokedList.length; c1++) {
            var cg = chokedList[c1];
            if (!choked[idx(cg.x, cg.y)]) continue;
            if (cg.y >= rmb.y + rmb.h - 1 &&
                cg.x >= rmb.x - 2 && cg.x <= rmb.x + rmb.w + 1) {
              unchokeCell(cg.x, cg.y);
            }
          }
        }
        // 还不行就把窄道全撤了（宁可宽走廊，也不能把人关死）
        dm = bfs(spawns[0][0], spawns[0][1]);
        bad = roomUnreachable(dm);
        if (bad.length) {
          for (var c2 = 0; c2 < chokedList.length; c2++) {
            var cg2 = chokedList[c2];
            if (choked[idx(cg2.x, cg2.y)]) unchokeCell(cg2.x, cg2.y);
          }
          dm = bfs(spawns[0][0], spawns[0][1]);
          bad = roomUnreachable(dm);
        }
      }
      return bad;
    }

    /* --- 6.6 死巷：从走廊边上往里掏一个 1 格宽的 L 型口袋，尽头是墙 ---
       被追着跑的时候一头钻进去，就是"完了"的经典现场。
       挖完统一校验：整条岔路只能有一个口子通向外面，否则原地填回去。 */
    var ALCOVE_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    function carveAlcoves(want) {
      var made = 0, guard = 0;
      while (made < want && guard++ < 600) {
        var ax = 1 + ri(W - 2), ay = 1 + ri(H - 2);
        var ai = idx(ax, ay);
        if (map[ai] !== T.CONCRETE || roomOf[ai] >= 0 || choked[ai]) continue;
        if (Math.abs(ax - spawns[0][0]) + Math.abs(ay - spawns[0][1]) < 10) continue;

        var cells = [], cx = ax, cy = ay;
        var dir1 = ALCOVE_DIRS[ri(4)];

        // 第一段：垂直钻进墙里 1~2 格
        var seg1 = 1 + ri(2);
        for (var s1 = 0; s1 < seg1; s1++) {
          var nx = cx + dir1[0], ny = cy + dir1[1];
          if (!inb(nx, ny)) break;
          var ni = idx(nx, ny);
          if (map[ni] !== T.WALL || choked[ni]) break;
          cells.push({ x: nx, y: ny }); cx = nx; cy = ny;
        }
        if (!cells.length) continue;

        // 第二段：拐个弯再掏 1~3 格，让口袋不那么直白
        var dir2 = dir1[1] !== 0 ? ALCOVE_DIRS[ri(2)] : ALCOVE_DIRS[2 + ri(2)];
        var seg2 = 1 + ri(3);
        for (var s2 = 0; s2 < seg2; s2++) {
          var nx2 = cx + dir2[0], ny2 = cy + dir2[1];
          if (!inb(nx2, ny2)) break;
          var ni2 = idx(nx2, ny2);
          if (map[ni2] !== T.WALL || choked[ni2]) break;
          cells.push({ x: nx2, y: ny2 }); cx = nx2; cy = ny2;
        }
        if (cells.length < 2) continue;

        var set = {};
        for (var c1 = 0; c1 < cells.length; c1++) {
          var ci = idx(cells[c1].x, cells[c1].y);
          set[ci] = true;
          map[ci] = T.CONCRETE; block[ci] = false; sight[ci] = false; cost[ci] = 1;
        }

        // 校验：只留一个口子，不然就是个普通凹槽，填回去
        var exits = 0, NB = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (var c2 = 0; c2 < cells.length; c2++) {
          for (var n2 = 0; n2 < 4; n2++) {
            var qx = cells[c2].x + NB[n2][0], qy = cells[c2].y + NB[n2][1];
            if (!inb(qx, qy)) continue;
            var qi = idx(qx, qy);
            if (set[qi]) continue;
            if (map[qi] !== T.WALL) exits++;
          }
        }
        if (exits !== 1) {
          for (var c3 = 0; c3 < cells.length; c3++) {
            var bi = idx(cells[c3].x, cells[c3].y);
            map[bi] = T.WALL; block[bi] = true; sight[bi] = true; cost[bi] = 1;
          }
          continue;
        }

        // 尽头偶尔塞个木箱：看着像物资点，其实是把自己堵在里面的
        if (chance(0.5)) {
          var endc = cells[cells.length - 1];
          var ei = idx(endc.x, endc.y);
          props.push({ type: 'crate', x: endc.x, y: endc.y, w: 1, h: 1, rot: 0 });
          propAt[ei] = true; propOf[ei] = props.length - 1;
          block[ei] = true; sight[ei] = false; cost[ei] = VAULT_COST;
        }
        made++;
      }
      return made;
    }
    carveAlcoves(4 + ri(3));

    /* 拆完窄道还是连不上的房间，就当地图上的"封死区域"：不刷人、不刷撤离点 */
    var sealedRooms = settleReach();

    /* 封死房间的门就地钉死：门框留着（看得见里面，进不去），但谁也站不上去，
       免得哪天翻墙或者传送之类的把人塞进去卡死。 */
    for (var sri = 0; sri < sealedRooms.length; sri++) {
      var srm = rooms[sealedRooms[sri]];
      for (var sqx = srm.x - 1; sqx <= srm.x + srm.w; sqx++) {
        for (var sqy = srm.y - 1; sqy <= srm.y + srm.h; sqy++) {
          if (!inb(sqx, sqy)) continue;
          var sqi = idx(sqx, sqy);
          if (map[sqi] === T.DOOR) { block[sqi] = true; sight[sqi] = true; }
        }
      }
    }

    /* --- 7. 目标：从出生点 BFS 距离最远的房间中心 --- */
    function bfs(sx, sy) {
      var dmap = new Array(W * H);
      for (var i2 = 0; i2 < W * H; i2++) dmap[i2] = -1;
      if (!walkable({ map: map, block: block }, sx, sy)) return dmap;
      dmap[idx(sx, sy)] = 0;
      var q = [idx(sx, sy)];
      var head = 0;
      var DS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      while (head < q.length) {
        var cur = q[head++];
        var cxx = cur % W, cyy = (cur - cxx) / W;
        for (var dd = 0; dd < 4; dd++) {
          var ax2 = cxx + DS[dd][0], ay2 = cyy + DS[dd][1];
          if (!walkable({ map: map, block: block }, ax2, ay2)) continue;
          var ni = idx(ax2, ay2);
          if (dmap[ni] !== -1) continue;
          dmap[ni] = dmap[cur] + 1;
          q.push(ni);
        }
      }
      return dmap;
    }

    var distMap = bfs(spawns[0][0], spawns[0][1]);

    // 先看全图能走多远，用来定"不许离出生点太近"的门槛
    var maxD = 0;
    for (var i4 = 0; i4 < W * H; i4++) if (distMap[i4] > maxD) maxD = distMap[i4];
    var minD = Math.max(12, Math.round(maxD * 0.55));

    // 候选：够远的房间内部空格，随机挑一个 —— 每局位置都不一样
    var cands = [];
    for (var r4 = 0; r4 < rooms.length; r4++) {
      var rm4 = rooms[r4];
      for (var cy4 = rm4.y; cy4 < rm4.y + rm4.h; cy4++) {
        for (var cx4 = rm4.x; cx4 < rm4.x + rm4.w; cx4++) {
          var oi = idx(cx4, cy4);
          if (distMap[oi] < minD) continue;
          if (map[oi] === T.WALL || block[oi]) continue;
          if (cost[oi] !== 1) continue;        // 撤离点得站得住，别落在翻不过去的东西上
          cands.push({ x: cx4, y: cy4, room: r4 });
        }
      }
    }

    var best = null, bestD = -1;
    if (cands.length) {
      best = cands[ri(cands.length)];
      bestD = distMap[idx(best.x, best.y)];
    }

    if (!best) {
      // 兜底一：门槛太苛刻，退回"最远的房间中心"
      for (var r8 = 0; r8 < rooms.length; r8++) {
        var rm8 = rooms[r8];
        var ox = rm8.x + (rm8.w >> 1), oy = rm8.y + (rm8.h >> 1);
        var oi8 = idx(ox, oy);
        if (!walkable({ map: map, block: block }, ox, oy)) continue;
        if (cost[oi8] !== 1) continue;
        if (distMap[oi8] < 0) continue;
        if (distMap[oi8] > bestD) { bestD = distMap[oi8]; best = { x: ox, y: oy, room: r8 }; }
      }
    }
    if (!best) {
      // 兜底：整个地图离出生点最远的一格
      for (var bi = 0; bi < W * H; bi++) {
        if (distMap[bi] > bestD) {
          bestD = distMap[bi];
          best = { x: bi % W, y: Math.floor(bi / W), room: 0 };
        }
      }
    }
    if (!best) best = { x: W - 4, y: 2, room: 0 };

    /* --- 8. 门：一部分门出厂就是关着的 ---
       关着的门挡脚步也挡视线：站在走廊这侧，屋里是黑的，得推开才看得见。
       门不锁，走到旁边就能推/带，不花行动点，所以不用担心把谁关死。 */
    var doors = {};                 // 格下标 -> 1 = 关着
    var doorCells = [];             // 可以被开关的门（不含封死房间的钉死门框）
    var N4D = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    for (var dci = 0; dci < W * H; dci++) {
      if (map[dci] !== T.DOOR) continue;
      if (block[dci]) continue;     // 钉死的门框：永久封着
      doorCells.push(dci);
    }

    // 2 格宽的竖井口是"双开门"：一次开关算一扇，相邻门格跟着一起动
    function shutDoor(cell) {
      doors[cell] = 1;
      var cx9 = cell % W, cy9 = (cell - cx9) / W;
      for (var q9 = 0; q9 < 4; q9++) {
        var qx9 = cx9 + N4D[q9][0], qy9 = cy9 + N4D[q9][1];
        if (!inb(qx9, qy9)) continue;
        var qi9 = idx(qx9, qy9);
        if (map[qi9] !== T.DOOR || block[qi9]) continue;
        doors[qi9] = 1;
      }
    }

    // 每间能进的房间至少带上一扇门 —— 走廊里看不到屋里，得自己开
    for (var rD = 0; rD < rooms.length; rD++) {
      if (sealedRooms.indexOf(rD) >= 0) continue;
      var rmD = rooms[rD], dlist = [];
      for (var qx8 = rmD.x - 1; qx8 <= rmD.x + rmD.w; qx8++) {
        for (var qy8 = rmD.y - 1; qy8 <= rmD.y + rmD.h; qy8++) {
          if (!inb(qx8, qy8)) continue;
          var qi8 = idx(qx8, qy8);
          if (map[qi8] === T.DOOR && !block[qi8]) dlist.push(qi8);
        }
      }
      if (dlist.length) shutDoor(dlist[ri(dlist.length)]);
    }

    // 剩下的门按概率带上：走廊里那些"得推一下"的门
    for (var dc2 = 0; dc2 < doorCells.length; dc2++) {
      var ci9 = doorCells[dc2];
      if (doors[ci9]) continue;
      if (!chance(0.5)) continue;
      shutDoor(ci9);
    }

    return {
      map: map, block: block, sight: sight, roomOf: roomOf,
      cost: cost, propOf: propOf, props: props, rooms: rooms, spawns: spawns,
      objective: { x: best.x, y: best.y },
      sealedRooms: sealedRooms,
      doors: doors, doorCells: doorCells,
      entryY: ENTRY_Y
    };
  }

  /* ---------------- 门 ----------------
     门洞（T.DOOR）有两种状态：
       开着 = 普通的过道；带着 = 挡脚步、也挡视线，房间里面就成了黑的。
     状态存在 m.doors 里（格下标 -> 1 表示关着），跟着对局状态一起同步。
     门不锁，玩家走到旁边就能推，不花行动点。
     ------------------------------------ */
  function doorClosed(m, x, y) {
    if (!m || !m.doors || !inb(x, y)) return false;
    return !!m.doors[idx(x, y)];
  }

  function setDoor(m, x, y, closed) {
    if (!m || !inb(x, y)) return false;
    var i = idx(x, y);
    if (m.map[i] !== T.DOOR) return false;
    if (closed) m.doors[i] = 1;
    else delete m.doors[i];
    return true;
  }

  /* 把对局状态里的门状态挂到当前地图上（客端重建地图后要重新挂一次） */
  function syncDoors(m, doors) {
    if (!m) return;
    m.doors = doors || {};
  }

  /* ---------------- 可走性 / 视线 ---------------- */
  function walkable(m, x, y) {
    if (!m || !inb(x, y)) return false;
    var i = idx(x, y);
    if (m.map[i] === T.WALL) return false;
    if (doorClosed(m, x, y)) return false;
    if (m.block[i]) return false;
    return true;
  }

  /* 进入这一格要花几点行动：1 = 平地，2 = 翻越矮家具，Infinity = 进不去 */
  function moveCost(m, x, y) {
    if (!m || !inb(x, y)) return Infinity;
    var i = idx(x, y);
    if (m.map[i] === T.WALL) return Infinity;
    if (doorClosed(m, x, y)) return Infinity;
    if (m.cost && m.cost[i] !== undefined) return m.cost[i];
    return m.block[i] ? Infinity : 1;
  }

  /* 桌上/柜子上不能停下来（必须落到平地） */
  function standable(m, x, y) {
    return walkable(m, x, y);
  }

  /* 这一格是不是可以翻越的矮家具 */
  function vaultable(m, x, y) {
    if (!m || !inb(x, y)) return false;
    var c = moveCost(m, x, y);
    return isFinite(c) && c > 1;
  }

  function blockedSight(m, x, y) {
    if (!m || !inb(x, y)) return true;
    var i = idx(x, y);
    if (m.map[i] === T.WALL) return true;
    if (doorClosed(m, x, y)) return true;
    if (m.sight[i]) return true;
    return false;
  }

  function hasLOS(m, x0, y0, x1, y1) {
    var dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
    var sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    var err = dx - dy;
    var x = x0, y = y0, guard = 0;
    while (guard++ < 200) {
      if (x === x1 && y === y1) return true;
      var px = x, py = y;
      var e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x += sx; }
      if (e2 < dx) { err += dx; y += sy; }
      // 斜着穿墙角：只要有一侧被墙/高柜堵着，这条视线就断了
      // （否则两个人站在墙角对角，能互相"隔墙"看见）
      if (x !== px && y !== py) {
        if (!inb(x, py) || !inb(px, y)) return false;
        if (blockedSight(m, x, py) || blockedSight(m, px, y)) return false;
      }
      if (x === x1 && y === y1) return true;
      if (!inb(x, y)) return false;
      if (blockedSight(m, x, y)) return false;
    }
    return false;
  }

  /* 两格连线经过的格子（含起点终点），只给烟雾挡视线用，不改地图本身 */
  function lineCells(x0, y0, x1, y1) {
    var out = [];
    var dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
    var sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    var err = dx - dy, x = x0, y = y0, guard = 0;
    while (guard++ < 200) {
      out.push([x, y]);
      if (x === x1 && y === y1) break;
      var e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x += sx; }
      if (e2 < dx) { err += dx; y += sy; }
    }
    return out;
  }

  /* ---------------- 视野（圆形 + 遮挡）---------------- */
  function visionSet(m, x, y, r) {
    var set = {};
    var rr = r * r + r * 0.7;
    for (var dy = -r; dy <= r; dy++) {
      for (var dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > rr) continue;
        var nx = x + dx, ny = y + dy;
        if (!inb(nx, ny)) continue;
        if (!hasLOS(m, x, y, nx, ny)) continue;
        set[idx(nx, ny)] = true;
      }
    }
    set[idx(x, y)] = true;
    return set;
  }

  /* ---------------- 朝向视野（锥形） ----------------
     保安没长后脑勺上的眼睛：正面 ±60° 才看得见
     例外：贴身一格（上下左右）会被察觉，背后两步开外才安全
  -------------------------------------------- */
  var DIRS = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };
  var DIR_NAME = { n: '北', e: '东', s: '南', w: '西' };

  function dirOf(dx, dy) {
    if (!dx && !dy) return null;
    if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'e' : 'w';
    return dy > 0 ? 's' : 'n';
  }

  function visionCone(m, x, y, dir, r) {
    var set = {};
    var vec = DIRS[dir] || DIRS.s;
    var rr = r * r + r * 0.7;
    for (var dy = -r; dy <= r; dy++) {
      for (var dx = -r; dx <= r; dx++) {
        var d2 = dx * dx + dy * dy;
        if (d2 > rr) continue;
        var nx = x + dx, ny = y + dy;
        if (!inb(nx, ny)) continue;
        if (d2 > 1) {
          var len = Math.sqrt(d2);
          if ((dx * vec[0] + dy * vec[1]) / len < 0.5) continue;   // 正面 120°
        }
        if (!hasLOS(m, x, y, nx, ny)) continue;
        set[idx(nx, ny)] = true;
      }
    }
    set[idx(x, y)] = true;
    return set;
  }

  /* ---------------- 探头 ----------------
     贴在墙角/门框上，把头伸出去看一眼。
     返回"探出点"（视点），供上层做视野并集。
  ------------------------------------ */
  var NEI8 = [[0,-1],[1,-1],[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1]];

  function peekSpots(m, x, y) {
    var out = [];
    for (var i = 0; i < NEI8.length; i++) {
      var dx = NEI8[i][0], dy = NEI8[i][1];
      var wx = x + dx, wy = y + dy;
      if (!inb(wx, wy) || !blockedSight(m, wx, wy)) continue;   // 身边得有墙/高柜
      var ox = x + dx * 2, oy = y + dy * 2;
      if (!inb(ox, oy) || !walkable(m, ox, oy)) continue;       // 墙外那一格得站得下人
      out.push({ x: ox, y: oy, dir: dirOf(dx, dy), kind: 'corner' });
    }
    return out;
  }

  function peekDoorSpots(m, x, y, r) {
    var out = [];
    for (var dy = -r; dy <= r; dy++) {
      for (var dx = -r; dx <= r; dx++) {
        if (!dx && !dy) continue;
        var nx = x + dx, ny = y + dy;
        if (!inb(nx, ny)) continue;
        if (m.map[idx(nx, ny)] !== T.DOOR) continue;
        if (!hasLOS(m, x, y, nx, ny)) continue;
        out.push({ x: nx, y: ny, dir: dirOf(dx, dy), kind: 'door' });
      }
    }
    return out;
  }

  /* ---------------- 寻路 ----------------
     平地每格 1 点，翻桌子每格 VAULT_COST 点，墙/高家具直接不通
     ------------------------------------ */
  function findPath(m, sx, sy, tx, ty) {
    if (!walkable(m, sx, sy) || !walkable(m, tx, ty)) return null;
    var costArr = new Array(W * H);
    var prev = new Array(W * H);
    for (var i = 0; i < W * H; i++) { costArr[i] = Infinity; prev[i] = -1; }

    var s = idx(sx, sy), t = idx(tx, ty);
    costArr[s] = 0;
    var frontier = [s];
    var DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    while (frontier.length) {
      frontier.sort(function (a, b) { return costArr[b] - costArr[a]; });
      var cur = frontier.pop();
      if (cur === t) break;
      var cx = cur % W, cy = (cur - cx) / W;
      for (var d = 0; d < 4; d++) {
        var nx = cx + DIRS[d][0], ny = cy + DIRS[d][1];
        var step = moveCost(m, nx, ny);
        if (!isFinite(step)) continue;
        var ni = idx(nx, ny);
        var nd = costArr[cur] + step;
        if (nd < costArr[ni]) {
          costArr[ni] = nd; prev[ni] = cur; frontier.push(ni);
        }
      }
    }

    if (!isFinite(costArr[t])) return null;
    var path = [], c2 = t, vaults = 0;
    while (c2 !== -1 && c2 !== s) {
      var px2 = c2 % W, py2 = Math.floor(c2 / W);
      if (moveCost(m, px2, py2) > 1) vaults++;
      path.push([px2, py2]);
      c2 = prev[c2];
    }
    return { path: path.reverse(), cost: costArr[t], vaults: vaults };
  }

  /* ---------------- 命中率 ----------------
     射程不变，只在射程内部划两段：
       [1, sure]    必中射程 —— 不看脸，100%
       (sure, range] 偏移射程 —— 越远越飘，贴边最低 60
     掩体（低矮家具）每层 -15，叠到 -30 封顶
  ---------------------------------------- */
  /* ---------------- 开火消耗 ----------------
     大部分枪一枪 1 AP。AWM 打完要拉栓、重新架枪、找身位，
     所以每开一枪再多吃 1 AP —— 一枪 = 2 AP，别当连发步枪用。
  ---------------------------------------- */
  function shotApCost(weaponKey) {
    var w = WEAPONS[weaponKey];
    if (!w) return 1;
    if (weaponKey === 'awm') return 2;
    return 1;
  }

  function sureRange(weaponKey) {
    var w = WEAPONS[weaponKey];
    if (!w) return 0;
    if (w.slot === 'melee') return 1;
    if (weaponKey === 'm1014') return 2;
    if (weaponKey === 'awm') return 1;
    return Math.max(1, Math.min(3, Math.floor(w.range / 2)));
  }

  function coverBetween(m, x1, y1, x2, y2) {
    if (!m || !m.props) return 0;
    var steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
    if (steps <= 1) return 0;
    var seen = {}, hits = 0;
    for (var i = 1; i < steps; i++) {
      var t = i / steps;
      var cx = Math.round(x1 + (x2 - x1) * t);
      var cy = Math.round(y1 + (y2 - y1) * t);
      for (var p = 0; p < m.props.length; p++) {
        if (seen[p]) continue;
        var pr = m.props[p], def = PROPS[pr.type];
        if (!def || !def.low) continue;      // 只算低矮掩体，高的本来挡视线
        var pw = pr.w || def.w || 1, ph = pr.h || def.h || 1;
        if (cx >= pr.x && cx < pr.x + pw && cy >= pr.y && cy < pr.y + ph) {
          seen[p] = 1;
          hits++;
        }
      }
    }
    return hits;
  }

  function hitChance(weaponKey, d, cover) {
    var w = WEAPONS[weaponKey];
    if (!w) return 0;
    if (w.slot === 'melee') return d <= 1 ? 100 : 0;
    if (d > w.range) return 0;

    var sure = sureRange(weaponKey), base;
    if (d <= sure) {
      base = 100;
    } else {
      var span = Math.max(1, w.range - sure);
      var t2 = Math.min(1, (d - sure) / span);
      base = 100 - t2 * 40;
      if (weaponKey === 'ak47') base -= 6;
    }
    base -= (cover || 0) * 15;
    return Math.max(30, Math.min(100, Math.round(base)));
  }

  /* 敌人开枪：近的准、远的飘，隔着桌子一样打折 */
  function enemyHitChance(e, d, cover) {
    if (!e) return 0;
    if (d > (e.range || 0)) return 0;
    var base = d <= 1 ? 88 : (d <= 2 ? 76 : 62);
    base -= (cover || 0) * 15;
    return Math.max(25, Math.min(92, Math.round(base)));
  }

  /* ---------------- 伤害 ---------------- */
  function applyDamage(target, dmg, pierce) {
    var armor = target.armorLeft || 0;
    var real = dmg;
    if (armor > 0) {
      if (!pierce) real = Math.max(1, dmg - 1);
      target.armorLeft = armor - 1;
    }
    target.hp -= real;
    return real;
  }

  /* ---------------- 武器状态 ---------------- */
  /* pick 可以只给一部分（战前准备里没选的槽用职业默认值） */
  function makeLoadout(cls, pick) {
    var c = CLASSES[cls] || CLASSES.ghost;
    pick = pick || {};
    var pk = WEAPONS[pick.primary] ? pick.primary : c.primary;
    var sk = WEAPONS[pick.secondary] ? pick.secondary : c.secondary;
    var p = WEAPONS[pk], s = WEAPONS[sk];

    var bag = [];
    var want = (pick.items && pick.items.length) ? pick.items : (c.items || []);
    for (var i = 0; i < want.length && bag.length < ITEM_SLOTS; i++) {
      var k = want[i];
      if (!ITEMS[k]) continue;
      bag.push({ key: k, left: ITEMS[k].carry });
    }

    return {
      wslot: 'primary',
      primary:   { key: pk, mag: p.mag, reserve: p.reserve },
      secondary: { key: sk, mag: s.mag, reserve: s.reserve },
      items: bag
    };
  }

  /* 主武器/副武器可选清单（战前准备面板用） */
  function primaryList() {
    return ['mp5', 'm4', 'ak47', 'm1014', 'awm'];
  }
  function secondaryList() {
    return ['m1911', 'silenced', 'revolver'];
  }

  function currentWeapon(agent) {
    if (!agent) return null;
    if (agent.wslot === 'knife') return 'knife';
    var slot = agent[agent.wslot];
    return slot ? slot.key : 'knife';
  }

  return {
    W: W, H: H, CELL: CELL,
    T: T, FLOOR_INFO: FLOOR_INFO, PROPS: PROPS,
    CLASSES: CLASSES, CLASS_ORDER: CLASS_ORDER,
    WEAPONS: WEAPONS, ENEMIES: ENEMIES,
    AMMO: AMMO, AMMO_ORDER: AMMO_ORDER,
    LOOT_PROPS: LOOT_PROPS, ENEMY_DROPS: ENEMY_DROPS, LOOT_GUNS: LOOT_GUNS,
    ITEMS: ITEMS, ITEM_ORDER: ITEM_ORDER, ITEM_SLOTS: ITEM_SLOTS,
    primaryList: primaryList, secondaryList: secondaryList,
    idx: idx, inb: inb, dist: dist, lineCells: lineCells,
    createMap: createMap,
    walkable: walkable, standable: standable, vaultable: vaultable, moveCost: moveCost,
    blockedSight: blockedSight, hasLOS: hasLOS,
    doorClosed: doorClosed, setDoor: setDoor, syncDoors: syncDoors,
    VAULT_COST: VAULT_COST,
    visionSet: visionSet, visionCone: visionCone, peekSpots: peekSpots, peekDoorSpots: peekDoorSpots, DIRS: DIRS, DIR_NAME: DIR_NAME, dirOf: dirOf,
    findPath: findPath,
    hitChance: hitChance, sureRange: sureRange, shotApCost: shotApCost, coverBetween: coverBetween,
    enemyHitChance: enemyHitChance, applyDamage: applyDamage,
    makeLoadout: makeLoadout, currentWeapon: currentWeapon
  };
})();
