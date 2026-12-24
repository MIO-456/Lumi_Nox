"""Shadow Ops 插件：用无头 Edge 跑 online.html 的权威房主，把协议翻译成页面操作。

规则、地图、视线、回合结算都还是浏览器里那份 js/online.js，这里只做三件事：
起一个无头 Edge 把房间建好；按协议把席位看得到的局面和合法动作交出去；
把 act 翻译成页面上的走位 / 交互 / 开门 / 行动完毕。观众画面另起一个本机 HTTP 页。
"""

from __future__ import annotations

from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from queue import Empty, Queue
from threading import Event, RLock, Thread
from time import sleep

from minigames.plugins.sdk import serve


GAME_ROOT = Path(__file__).resolve().parents[2] / "shadow_ops"
# 代表关卡：固定种子，单任务「贴炸药」——走到设备旁边放炸药，再全员撤到撤离点。
# 选它是因为任务链短、终点明确，适合当插件验收用的那一关；不传 seed 时就用它。
DEFAULT_SEED = 31
SEATS = {"solo": ("lead",), "coop": ("lead", "partner")}

VIEW_HTML = """<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>暗影行动 · 观众画面</title>
<style>
 *{box-sizing:border-box}
 body{margin:0;background:#0b1118;color:#cfe0ee;font:13px/1.45 "Microsoft YaHei",system-ui,sans-serif}
 #app{max-width:1220px;margin:10px auto;padding:0 14px}
 header{display:flex;align-items:baseline;gap:14px;height:34px;margin-bottom:6px}
 h1{font-size:18px;margin:0;color:#ffd666;letter-spacing:2px}
 .meta{color:#8fa6ba}.meta b{color:#e8f2fb}
 #layout{display:grid;grid-template-columns:630px minmax(0,1fr);gap:14px;align-items:start}
 #mapWrap{position:relative}
 canvas{display:block;width:630px;height:434px;border:1px solid #22303f;border-radius:6px;background:#0b1118}
 #events{margin-top:8px;height:142px;background:#111a24;border:1px solid #22303f;border-radius:6px;padding:8px 10px;overflow:hidden}
 #events h2,.panel h2{font-size:13px;margin:0 0 6px;color:#8fa6ba;font-weight:normal;letter-spacing:1px}
 #events ul{list-style:none;margin:0;padding:0}
 #events li{height:20px;line-height:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
 #events li span.slot{color:#ffd666}
 .panel{background:#111a24;border:1px solid #22303f;border-radius:6px;padding:10px 12px;margin-bottom:10px}
 .mission-title{font-size:15px;color:#ffd666;margin-bottom:6px}
 .task{display:flex;justify-content:space-between;gap:8px;color:#bfd1e2;padding:2px 0}
 .task.done{color:#4ee1a0}
 .agent{display:flex;align-items:center;gap:8px;padding:4px 0}
 .dot{width:10px;height:10px;border-radius:50%;flex:none}
 .agent .name{min-width:96px;color:#e8f2fb}
 .agent .state{color:#8fa6ba}
 .bar{flex:1;height:6px;background:#1b2836;border-radius:3px;overflow:hidden}
 .bar i{display:block;height:100%;background:#4ee1a0}
 .result{background:#12251d;border-color:#2c6b52;color:#4ee1a0;font-size:15px}
 .result.loss{background:#2a1618;border-color:#6b2c33;color:#ff8080}
 .tip{color:#5b7085;font-size:12px;margin-top:6px}
</style></head><body><div id="app">
<header>
 <h1>暗影行动 · 观众画面</h1>
 <div class="meta">阶段 <b id="phase">连接中…</b></div>
 <div class="meta">回合 <b id="turn">-</b></div>
 <div class="meta">警戒 <b id="alert">-</b></div>
 <div class="tip" style="margin:0 0 0 auto">只显示公开局面，未揭晓的敌人隐藏</div>
</header>
<div id="layout">
 <section>
  <div id="mapWrap"><canvas id="map" width="630" height="434"></canvas></div>
  <div id="events"><h2>公开事件</h2><ul id="eventList"></ul></div>
 </section>
 <aside>
  <div class="panel" id="mission"></div>
  <div class="panel" id="agents"></div>
  <div class="panel" id="resultPanel" style="display:none"></div>
 </aside>
</div>
</div><script>
const C=14, FLOORS={0:'#242d38',1:'#2c2f3a',2:'#1f3238',3:'#0c121a',4:'#3a4654'};
const PROP_COLORS={desk:'#6b5b47',chair:'#55606b',cabinet:'#57606f',rack:'#3f6f7a',crate:'#7a5d3b',table:'#6b5b47',server:'#3b5f78',plant:'#3f6b4f'};
const SEAT_COLORS={lead:'#4ee1a0',partner:'#5aa9ff'};
const KIND={doc:'文件',hack:'终端',sabotage:'破坏设备',kill:'清除目标'};
function seatName(slot){return slot==='lead'?'特工1':slot==='partner'?'特工2':(slot||'');}
function el(id){return document.getElementById(id);}
function draw(d){
 const cv=el('map'), ctx=cv.getContext('2d'); ctx.clearRect(0,0,cv.width,cv.height);
 const m=d['地图']||{}, cells=m.cells||[], closed=new Set((m.closed||[]).map(Number));
 const W=m.w||45,H=m.h||31;
 for(let y=0;y<H;y++)for(let x=0;x<W;x++){
  const i=y*W+x; let col=FLOORS[cells[i]]||'#242d38';
  if(cells[i]===4) col=closed.has(i)?'#b86b2e':'#665a3c';
  ctx.fillStyle=col; ctx.fillRect(x*C,y*C,C,C);
  if(cells[i]===3){ctx.strokeStyle='#121c27';ctx.lineWidth=1;ctx.strokeRect(x*C+.5,y*C+.5,C-1,C-1);}
 }
 for(const p of (m.props||[])){
  ctx.fillStyle=PROP_COLORS[p.type]||'#495566';
  const px=(p.x||0)*C, py=(p.y||0)*C, pw=(p.w||1)*C, ph=(p.h||1)*C;
  ctx.fillRect(px+1,py+1,Math.max(2,pw-2),Math.max(2,ph-2));
 }
 const obj=d['目标']; if(obj){
  ctx.strokeStyle='#ffd666'; ctx.lineWidth=2; ctx.strokeRect(obj[0]*C+2,obj[1]*C+2,C-4,C-4);
  ctx.fillStyle='rgba(255,214,102,.25)'; ctx.fillRect(obj[0]*C+2,obj[1]*C+2,C-4,C-4);
 }
 const tasks=d['任务目标']||[];
 for(const t of tasks){ if(t['完成']||!t['位置']) continue;
  const [tx,ty]=t['位置']; ctx.strokeStyle='#ff9a5d'; ctx.lineWidth=1.5;
  ctx.beginPath(); ctx.moveTo(tx*C+C/2,ty*C+2); ctx.lineTo(tx*C+C-2,ty*C+C/2);
  ctx.lineTo(tx*C+C/2,ty*C+C-2); ctx.lineTo(tx*C+2,ty*C+C/2); ctx.closePath(); ctx.stroke();
 }
 for(const e of (d['已发现敌人']||[])){
  const ex=e.x*C+C/2, ey=e.y*C+C/2;
  ctx.fillStyle='#ff6b6b'; ctx.beginPath(); ctx.moveTo(ex,ey-6); ctx.lineTo(ex+6,ey+5); ctx.lineTo(ex-6,ey+5); ctx.closePath(); ctx.fill();
 }
 for(const a of (d['队员']||[])){
  if(typeof a.x!=='number') continue;
  const ax=a.x*C+C/2, ay=a.y*C+C/2;
  ctx.beginPath(); ctx.arc(ax,ay,5.5,0,Math.PI*2);
  ctx.fillStyle=a.alive?(SEAT_COLORS[a.id]||'#cfe0ee'):'#55606b'; ctx.fill();
  ctx.lineWidth=1.5; ctx.strokeStyle='#0b1118'; ctx.stroke();
  ctx.fillStyle=a.alive?'#0b1118':'#cfe0ee'; ctx.font='bold 9px system-ui'; ctx.textAlign='center'; ctx.textBaseline='middle';
  ctx.fillText(a.id==='partner'?'2':'1',ax,ay+0.5);
  if(!a.alive){ctx.strokeStyle='#ff8080';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(ax-4,ay-4);ctx.lineTo(ax+4,ay+4);ctx.moveTo(ax+4,ay-4);ctx.lineTo(ax-4,ay+4);ctx.stroke();}
 }
 const res=d['终局'];
 if(res&&res.summary){
  ctx.fillStyle='rgba(8,14,20,.78)'; ctx.fillRect(0,0,cv.width,34);
  ctx.fillStyle=res.outcome==='loss'?'#ff8080':res.outcome==='aborted'?'#ffd666':'#4ee1a0';
  ctx.font='bold 15px "Microsoft YaHei",system-ui'; ctx.textAlign='center'; ctx.textBaseline='middle';
  ctx.fillText(res.summary,cv.width/2,17);
 }
}
function render(d){
 el('phase').textContent=d['阶段']||'-';
 el('turn').textContent=d['回合']==null?'-':d['回合'];
 el('alert').textContent=(d['警戒']==null?'-':d['警戒'])+'/10';
 draw(d);
 const tasks=d['任务进度']||[];
 el('mission').innerHTML='<h2>任务</h2><div class="mission-title"></div><div id="taskList"></div>';
 el('mission').querySelector('.mission-title').textContent=d['任务']||'（无）';
 const tl=el('taskList');
 for(const t of tasks){
  const div=document.createElement('div'); div.className='task'+(t['完成']?' done':'');
  const name=document.createElement('span'); name.textContent=(KIND[t['类型']]||t['类型']||'任务')+(t['名称']?' · '+t['名称']:'');
  const pr=document.createElement('span'); pr.textContent=t['完成']?'完成':((t['进度']||0)+'/'+(t['需要']||1));
  div.append(name,pr); tl.appendChild(div);
 }
 const ap=el('agents'); ap.innerHTML='<h2>特工</h2>';
 for(const a of (d['队员']||[])){
  const row=document.createElement('div'); row.className='agent';
  const dot=document.createElement('span'); dot.className='dot'; dot.style.background=a.alive?(SEAT_COLORS[a.id]||'#cfe0ee'):'#55606b';
  const nm=document.createElement('span'); nm.className='name';
  nm.textContent=seatName(a.id)+(a.clsName?' · '+a.clsName:'');
  const bar=document.createElement('span'); bar.className='bar';
  const fill=document.createElement('i'); fill.style.width=Math.max(0,Math.min(100,Math.round((a.hp||0)/(a.maxHp||1)*100)))+'%';
  if(!a.alive){fill.style.background='#55606b';} else if((a.hp||0)/(a.maxHp||1)<=0.4){fill.style.background='#ff9a5d';}
  bar.appendChild(fill);
  const st=document.createElement('span'); st.className='state';
  st.textContent=(a.alive?('HP '+a.hp+'/'+a.maxHp+' · AP '+a.ap+(a.ready?' · 已完毕':'')):'阵亡')+' · ('+a.x+','+a.y+')';
  row.append(dot,nm,bar,st); ap.appendChild(row);
 }
 const rp=el('resultPanel'), res=d['终局'];
 if(res&&res.summary){rp.style.display='';rp.className='panel result'+(res.outcome==='loss'?' loss':'');rp.textContent=res.summary;}
 else{rp.style.display='none';}
 const ul=el('eventList'); ul.innerHTML='';
 for(const f of (d['事件']||[]).slice().reverse()){
  const li=document.createElement('li');
  if(f.slot){const s=document.createElement('span');s.className='slot';s.textContent='['+seatName(f.slot)+'] ';li.appendChild(s);}
  li.appendChild(document.createTextNode(f.text||''));
  ul.appendChild(li);
 }
}
async function tick(){try{
 const r=await fetch('/state',{cache:'no-store'}); render(await r.json());
}catch(e){el('phase').textContent='连接断开';}}
tick();setInterval(tick,800);
</script></body></html>
"""

SETUP_JS = """
({seed, names}) => {
  const d = window.__SOP_DEBUG;
  /* buildWorld 的地图由 seed 决定，任务类型每次随机抽；挑一个带导航目标的关卡，自动跑才不会卡死 */
  const navigable = (st) => {
    const tasks = (st.mission && st.mission.tasks) || [];
    return tasks.length > 0 && tasks.every(t => t.from || (t.cells && t.cells.length));
  };
  let st = null;
  for (let k = 0; k < 200; k++) {
    const cand = d.buildWorld(seed);
    st = cand;
    /* 固定抽"破坏关键设备"：单目标、一个站位，自动跑验收最稳 */
    if (cand.mission && cand.mission.kind === 'sabotage' && navigable(cand)) break;
  }
  for (const n of names) d.addAgent(st, n);
  d.setState(st);
  d.setHost(true);
  d.setMe(names[0]);
  window.__game.ui();
  return {seed: st.seed, agents: st.agents.map(a => a.id),
          mission: st.mission.kind, nav: navigable(st)};
}
"""

STATUS_JS = """
() => {
  const g = window.__game, s = g.state, m = g.map, SOP = window.SOP, d = window.__SOP_DEBUG;
  if (!s) return null;
  const tasks = (s.mission && s.mission.tasks) || [];
  /* 观众页只拿公开信息：地图/家具/任务/两人状态，以及已经揭晓或正被任意存活特工看见的敌人 */
  const revealed = [];
  const prevMe = s.agents.length ? s.agents[0].id : '';
  for (const e of s.enemies) {
    if (e.hp <= 0) continue;
    let seen = e.revealUntil && e.revealUntil >= s.turn;
    if (!seen) {
      for (const a of s.agents) {
        if (!a.alive) continue;
        d.setMe(a.id);
        if (g.sees(e.x, e.y)) { seen = true; break; }
      }
    }
    if (seen) revealed.push({name: e.name, x: e.x, y: e.y, hp: e.hp});
  }
  if (prevMe) d.setMe(prevMe);
  return {
    over: s.over || null, turn: s.turn, alert: s.alert,
    title: (s.mission && s.mission.title) || '',
    tasks: tasks.map(t => ({kind: t.kind, done: !!t.done, prog: t.prog || 0, need: t.need || 1,
                            name: t.name || '', from: t.from ? [t.from.x, t.from.y] : null})),
    agents: s.agents.map(a => ({id: a.id, alive: !!a.alive, hp: a.hp, maxHp: a.maxHp, ap: a.ap,
                                ready: !!a.ready, x: a.x, y: a.y, cls: a.cls,
                                clsName: (SOP.CLASSES[a.cls] && SOP.CLASSES[a.cls].name) || ''})),
    objective: s.objective ? [s.objective.x, s.objective.y] : null,
    map: m ? {
      w: SOP.W, h: SOP.H,
      cells: Array.prototype.slice.call(m.map),
      closed: Object.keys(s.doors || {}).map(k => Number(k)),
      props: (m.props || []).map(p => ({type: p.type, x: p.x, y: p.y, w: p.w || 1, h: p.h || 1})),
      objective: s.objective ? [s.objective.x, s.objective.y] : null,
      tasks: tasks.map(t => ({kind: t.kind, done: !!t.done, prog: t.prog || 0, need: t.need || 1,
                              from: t.from ? [t.from.x, t.from.y] : null}))
    } : null,
    enemies: revealed
  };
}
"""

OBSERVE_JS = """
(slot) => {
  const d = window.__SOP_DEBUG, g = window.__game, SOP = window.SOP;
  d.setMe(slot);
  const s = g.state, m = g.map;
  const me = s.agents.filter(a => a.id === slot)[0];
  if (!me) return {state: {错误: '没有这个席位'}, actions: []};
  const tasks = (s.mission && s.mission.tasks) || [];
  const left = tasks.filter(t => !t.done);
  const DIRS = [[0, -1, '北', 'move_n'], [0, 1, '南', 'move_s'], [-1, 0, '西', 'move_w'], [1, 0, '东', 'move_e']];
  /* 寻路、站位和动作排序只用本席位已经知道的信息：
     看不见、也没被标记的敌人不参与判断，实际碰撞由房主在行动时裁定。 */
  const knownEnemy = (e) => e.hp > 0 && (g.sees(e.x, e.y) || (e.revealUntil && e.revealUntil >= s.turn));
  const enemyAt = (x, y) => s.enemies.some(e => knownEnemy(e) && e.x === x && e.y === y);
  const touches = (a, t) => (t.cells || []).some(c => Math.abs(a.x - c[0]) + Math.abs(a.y - c[1]) === 1);
  const cost = (x, y, ex, ey) => { const p = SOP.findPath(m, x, y, ex, ey); return p ? p.cost : null; };

  const st = {
    回合: s.turn, 警戒: s.alert,
    我的角色: {代号: me.id, 位置: [me.x, me.y], 生命: me.hp + '/' + me.maxHp,
               行动点: me.ap, 已结束行动: !!me.ready},
    任务: (s.mission && s.mission.title) || '',
    目标清单: tasks.map(t => {
      const o = {类型: t.kind, 已完成: !!t.done, 进度: (t.prog || 0) + '/' + (t.need || 1)};
      if (t.name) o.名称 = t.name;
      if (t.from) { o.站位 = [t.from.x, t.from.y]; o.约步 = cost(me.x, me.y, t.from.x, t.from.y); }
      return o;
    }),
    撤离点: {位置: [s.objective.x, s.objective.y], 约步: cost(me.x, me.y, s.objective.x, s.objective.y)},
    队友: s.agents.filter(a => a.id !== slot).map(a => ({
      代号: a.id, 存活: !!a.alive, 已结束行动: !!a.ready,
      位置: (a.alive && g.sees(a.x, a.y)) ? [a.x, a.y] : null
    })),
    视野内敌人: []
  };
  for (const e of s.enemies) {
    if (e.hp <= 0) continue;
    const seen = g.sees(e.x, e.y) || (e.revealUntil && e.revealUntil >= s.turn);
    if (!seen) continue;
    st.视野内敌人.push({名称: e.name, 位置: [e.x, e.y],
      距离: Math.abs(e.x - me.x) + Math.abs(e.y - me.y), 生命: e.hp});
  }

  const acts = [];
  if (!me.alive || s.over) return {state: st, actions: acts};

  /* 当前该往哪走：最近的可达未完任务，否则撤离点 */
  let target = null;
  if (left.length) {
    let best = null;
    for (const t of left) {
      /* 走到任务物件旁边的任意可站格；t.from 可能正好是物件自己占的格子，不能只信它 */
      const spots = [];
      if (t.from && SOP.walkable(m, t.from.x, t.from.y) && !enemyAt(t.from.x, t.from.y)) spots.push([t.from.x, t.from.y]);
      for (const c of (t.cells || [])) {
        for (const dd of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
          const nx2 = c[0] + dd[0], ny2 = c[1] + dd[1];
          if (SOP.walkable(m, nx2, ny2) && !enemyAt(nx2, ny2)) spots.push([nx2, ny2]);
        }
      }
      for (const sp of spots) {
        const c = cost(me.x, me.y, sp[0], sp[1]);
        if (c !== null && (!best || c < best.c)) best = {c: c, x: sp[0], y: sp[1]};
      }
    }
    if (best) target = {x: best.x, y: best.y};
  } else {
    target = {x: s.objective.x, y: s.objective.y};
  }

  /* 脚边的任务物件 */
  let useAct = null;
  if (me.ap >= 1) {
    for (const t of left) {
      if (!t.cells || !touches(me, t)) continue;
      if ((s.objOp || {})[t.id] === s.turn) continue;
      const nm = (SOP.PROPS[t.type] && SOP.PROPS[t.type].name) || '目标物件';
      const what = t.kind === 'doc' ? '搜查' + nm
                 : t.kind === 'sabotage' ? '在' + nm + '上贴炸药'
                 : '接入终端' + nm;
      useAct = {id: 'use', description: what + '（-1 AP，进度 ' + (t.prog || 0) + '/' + (t.need || 1) + '）'};
      break;
    }
  }

  /* 身边的门 */
  let doorAct = null, doorCells = [];
  const T = SOP.T, adj = [[0, -1], [-1, -1], [1, -1], [-1, 0], [1, 0], [0, 1], [-1, 1], [1, 1]];
  for (const v of adj) {
    const nx = me.x + v[0], ny = me.y + v[1];
    if (!SOP.inb(nx, ny)) continue;
    const i = SOP.idx(nx, ny);
    if (m.map[i] !== T.DOOR || (m.block && m.block[i])) continue;
    if ((s.doorOp || {})[i] === s.turn) continue;
    doorCells.push([nx, ny]);
    if (!doorAct) {
      const closed = SOP.doorClosed(m, nx, ny);
      doorAct = {id: 'door', description: (closed ? '推开' : '带上') + '身边的门 (' + nx + ',' + ny + ')（不花 AP）'};
    }
  }

  const moves = [];
  for (const [dx, dy, txt, id] of DIRS) {
    const tx = me.x + dx, ty = me.y + dy;
    if (!SOP.inb(tx, ty) || !SOP.walkable(m, tx, ty) || enemyAt(tx, ty)) continue;
    const c = SOP.moveCost(m, tx, ty);
    if (!(c <= me.ap)) continue;
    moves.push({id: id, description: '向' + txt + '走一格到 (' + tx + ',' + ty + ')（-' + c + ' AP）', _to: [tx, ty]});
  }

  /* 引路用 BFS：把没锁死的门也当通，闭着的门先开再走 */
  let guide = null;
  if (target) {
    const W = SOP.W, H = SOP.H, N = W * H;
    const dist = new Array(N).fill(-1), prev = new Array(N).fill(-1);
    const start = SOP.idx(me.x, me.y), goal = SOP.idx(target.x, target.y);
    const queue = [start]; dist[start] = 0;
    for (let qi = 0; qi < queue.length; qi++) {
      const cur = queue[qi];
      if (cur === goal) break;
      const cx = cur % W, cy = (cur - cx) / W;
      for (const dd of DIRS) {
        const nx = cx + dd[0], ny = cy + dd[1];
        if (!SOP.inb(nx, ny)) continue;
        const ni = SOP.idx(nx, ny);
        if (dist[ni] !== -1) continue;
        const inEnemy = enemyAt(nx, ny);
        const cell = m.map[ni];
        const open = SOP.walkable(m, nx, ny) || (cell === T.DOOR && !(m.block && m.block[ni]));
        if (!open) continue;
        if (inEnemy && ni !== goal) continue;
        dist[ni] = dist[cur] + 1; prev[ni] = cur; queue.push(ni);
      }
    }
    if (dist[goal] !== -1) {
      let c = goal;
      while (prev[c] !== -1 && prev[c] !== start) c = prev[c];
      if (prev[c] === start) {
        const gx = c % W, gy = (c - gx) / W;
        guide = {x: gx, y: gy, cell: m.map[c]};
      }
    }
  }

  const readyAct = {id: 'ready', description: '行动完毕（结束本席位本回合行动）'};
  const onObjective = me.x === s.objective.x && me.y === s.objective.y;
  const allDone = left.length === 0;

  if (me.ap <= 0) {
    acts.push(readyAct);
  } else if (useAct) {
    acts.push(useAct);
    for (const mv of moves) acts.push(mv);
    if (doorAct) acts.push(doorAct);
    acts.push(readyAct);
  } else if (allDone && onObjective) {
    acts.push(readyAct);
  } else {
    /* 引路动作排最前：离线固定决策取第一个也能一路推到结算 */
    let lead = null;
    if (guide) {
      if (guide.cell === T.DOOR && SOP.doorClosed(m, guide.x, guide.y) && doorAct) {
        lead = doorAct;
        acts.push(doorAct);
      } else {
        lead = moves.find(mv => mv._to[0] === guide.x && mv._to[1] === guide.y) || null;
        if (lead) acts.push(lead);
      }
    }
    if (!lead && doorAct) acts.push(doorAct);
    for (const mv of moves) if (mv !== lead) acts.push(mv);
    acts.push(readyAct);
  }

  return {state: st, actions: acts.map(a => ({id: a.id, description: a.description}))};
}
"""

ACT_JS = """
([slot, action]) => {
  const d = window.__SOP_DEBUG, g = window.__game;
  d.setMe(slot);
  const s = g.state;
  const me = s.agents.filter(a => a.id === slot)[0];
  if (!me) return {ok: false};
  const snap = () => [
    s.turn, s.over || '', s.agents.map(a => [a.id, a.x, a.y, a.ap, a.hp, a.ready ? 1 : 0, a.alive ? 1 : 0].join(':')).join('|'),
    (s.mission.tasks || []).map(t => (t.done ? 1 : 0) + ':' + (t.prog || 0)).join(','),
    (s.doors ? Object.keys(s.doors).length : 0)
  ].join(';');
  const before = snap();
  if (action === 'ready') {
    if (!me.ready) {
      const btn = document.getElementById('btnReady');
      if (btn) btn.click();
    }
    const alive = s.agents.filter(a => a.alive);
    if (!s.over && alive.length && alive.every(a => a.ready)) {
      const end = document.getElementById('btnEnd');
      if (end) end.click();
    }
  } else if (action === 'use') {
    g.use();
  } else if (action === 'door') {
    g.doorAction();
  } else if (action.indexOf('move_') === 0) {
    const dirs = {move_n: [0, -1], move_s: [0, 1], move_w: [-1, 0], move_e: [1, 0]};
    const v = dirs[action];
    if (v) g.step(v[0], v[1]);
  } else {
    return {ok: false};
  }
  return {ok: snap() !== before, over: s.over || null, turn: s.turn};
}
"""


class ViewerHandler(SimpleHTTPRequestHandler):
    game = None

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(GAME_ROOT), **kwargs)

    def log_message(self, *_args):
        pass

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in ("/", "/index.html", "/view.html"):
            data = VIEW_HTML.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        elif path == "/state":
            data = json.dumps(self.game.public_view(), ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        else:
            super().do_GET()


class ViewerServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def _prepare_env():
    """宿主把子进程环境裁得很干净，Playwright 找 Edge 和临时目录要用到这些变量。"""
    env = os.environ
    drive = env.get("SystemDrive", "C:")
    env.setdefault("SystemDrive", drive)
    env.setdefault("ProgramData", drive + "\\ProgramData")
    env.setdefault("ProgramFiles", drive + "\\Program Files")
    env.setdefault("ProgramFiles(x86)", drive + "\\Program Files (x86)")
    env.setdefault("ProgramW6432", env["ProgramFiles"])
    temp = env.get("TEMP") or env.get("TMP") or ""
    if "LOCALAPPDATA" not in env and temp:
        # …\AppData\Local\Temp → …\AppData\Local
        parent = os.path.dirname(temp.rstrip("\\/"))
        if os.path.basename(parent).lower() == "local":
            env["LOCALAPPDATA"] = parent
            env.setdefault("APPDATA", os.path.dirname(parent))
            env.setdefault("USERPROFILE", os.path.dirname(os.path.dirname(parent)))
    return env


def _edge_path():
    env = _prepare_env()
    candidates = []
    for base in (env.get("ProgramFiles(x86)"), env.get("ProgramFiles"), env.get("LOCALAPPDATA")):
        if base:
            candidates += [os.path.join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
                           os.path.join(base, "Microsoft", "Edge", "Application", "msedge.exe")]
    seen = []
    for path in candidates:
        if path not in seen and os.path.isfile(path):
            return path
        seen.append(path)
    return None


class _Aborted(Exception):
    pass


class GameWorker(Thread):
    """独占 Playwright 的线程：浏览器启动要十几秒，不能卡住协议的 4 秒回执时限。"""

    def __init__(self, game, url, seed, names):
        super().__init__(name="shadow-ops-browser", daemon=True)
        self.game = game
        self.url = url
        self.seed = seed
        self.names = names
        self.inbox = Queue()
        self.failed = None
        self.cleanup_error = None
        self.page = None
        self.browser = None
        self._playwright = None
        self._abort = Event()

    def request_stop(self):
        self._abort.set()

    def submit(self, op, args=None, timeout=3.5):
        if not self.is_alive():
            raise RuntimeError("browser closed")
        done = Event()
        box = {}
        self.inbox.put((op, args, done, box))
        if not done.wait(timeout):
            raise TimeoutError("browser busy")
        if "error" in box:
            raise RuntimeError(box["error"])
        return box.get("data")

    def _check_abort(self):
        if self._abort.is_set():
            raise _Aborted()

    def _handle(self, op, args):
        page = self.page
        if op == "observe":
            return page.evaluate(OBSERVE_JS, args)
        if op == "act":
            slot, action = args
            out = page.evaluate(ACT_JS, [slot, action])
            self.game._ingest(page.evaluate(STATUS_JS), actor=slot)
            return out
        if op == "status":
            return self.game._ingest(page.evaluate(STATUS_JS))
        raise ValueError(op)

    def _cleanup_once(self):
        """只回收这个 GameWorker 自己创建的 page / browser / Playwright 驱动。"""
        errors = []
        page_error = None
        if self.page is not None:
            try:
                if not self.page.is_closed():
                    self.page.close()
                self.page = None
            except Exception as exc:
                page_error = "page: %s" % exc
                try:
                    if self.page.is_closed():
                        self.page = None
                        page_error = None
                except Exception:
                    pass
        if self.browser is not None:
            try:
                self.browser.close()
                self.browser = None
            except Exception as exc:
                try:
                    if not self.browser.is_connected():
                        self.browser = None
                    else:
                        errors.append("browser: %s" % exc)
                except Exception:
                    errors.append("browser: %s" % exc)
            else:
                # 浏览器正常关掉后 page 必然也不在了
                page_error = None
                self.page = None
        if page_error and self.page is not None:
            errors.append(page_error)
        if self._playwright is not None:
            try:
                self._playwright.stop()
                self._playwright = None
            except Exception as exc:
                errors.append("playwright: %s" % exc)
        if self.browser is not None:
            try:
                if not self.browser.is_connected():
                    self.browser = None
                else:
                    errors.append("browser still connected")
            except Exception:
                pass
        self.cleanup_error = "; ".join(errors) if errors else None
        return not errors

    def _cleanup_or_wait_for_retry(self):
        for _ in range(3):
            if self._cleanup_once():
                return
            sleep(0.15)
        while True:
            try:
                op, _args, done, box = self.inbox.get(timeout=0.25)
            except Empty:
                if self._cleanup_once():
                    return
                continue
            if op == "stop":
                ok = self._cleanup_once()
                box["data"] = ok
                done.set()
                if ok:
                    return
            else:
                box["error"] = "browser closed"
                done.set()

    def _boot(self):
        from playwright.sync_api import sync_playwright
        self._check_abort()
        self._playwright = sync_playwright().start()
        self._check_abort()
        edge = _edge_path()
        launch = {"headless": True, "args": ["--disable-gpu", "--mute-audio", "--no-first-run"]}
        if edge:
            launch["executable_path"] = edge
        else:
            launch["channel"] = "msedge"
        self.browser = self._playwright.chromium.launch(**launch)
        self._check_abort()
        self.page = self.browser.new_page()
        self.page.goto(self.url + "online.html?dbg=1&nointro&auto=1&name=" + self.names[0])
        # 等 auto 建房整个完成（房主先 join 再建世界加人），不然它的 then 会盖掉我们的世界
        self.page.wait_for_function(
            "() => window.__game && window.__game.state && window.__game.state.agents.length > 0",
            timeout=20000)
        self._check_abort()
        self.page.wait_for_timeout(150)
        info = None
        for _ in range(3):
            self._check_abort()
            info = self.page.evaluate(SETUP_JS, {"seed": self.seed, "names": self.names})
            self.page.wait_for_timeout(250)
            if (info and info.get("seed") == self.seed and info.get("nav") and
                    self.page.evaluate("() => window.__game.state.seed === %d && window.__game.state.agents.length === %d"
                                       % (self.seed, len(self.names)))):
                break
        else:
            raise RuntimeError("game setup failed")
        self.game._ingest(self.page.evaluate(STATUS_JS))
        if self._abort.is_set():
            raise _Aborted()

    def run(self):
        try:
            self._boot()
            self.game._booted.set()
        except _Aborted:
            self._cleanup_or_wait_for_retry()
            return
        except Exception as exc:
            self.failed = repr(exc)
            with self.game.lock:
                self.game._boot_failed = True
                self.game._boot_error = self.failed
            self.game._shutdown_http()
            self._cleanup_or_wait_for_retry()
            return
        while True:
            try:
                op, args, done, box = self.inbox.get(timeout=0.2)
            except Empty:
                continue
            if op == "stop":
                ok = self._cleanup_once()
                box["data"] = ok
                done.set()
                if ok:
                    return
                continue
            try:
                box["data"] = self._handle(op, args)
            except Exception as exc:
                box["error"] = repr(exc)
            done.set()


class ShadowOps:
    def __init__(self):
        self.seats = ()
        self.http = None
        self.worker = None
        self.lock = RLock()
        self._lifecycle = RLock()
        self.revision = 0
        self.fact_seq = 0
        self.facts = []
        self._last = {}
        self._result = None
        self._booted = Event()
        self._boot_failed = False
        self._boot_error = ""
        self._stopped = False

    # ---------- 观众画面 ----------
    def public_view(self):
        with self.lock:
            raw = self._last
            tasks = raw.get("tasks") or []
            stage = "启动失败" if self._boot_failed and not raw else ("运行中" if raw else "启动中")
            return {
                "game": "shadow_ops",
                "阶段": stage,
                "回合": raw.get("turn"),
                "警戒": raw.get("alert"),
                "任务": raw.get("title", ""),
                "任务进度": [{"类型": t.get("kind"), "进度": t.get("prog"), "需要": t.get("need"),
                          "完成": t.get("done"), "名称": t.get("name", "")} for t in tasks],
                "任务目标": [{"完成": t.get("done"), "位置": t.get("from")} for t in tasks],
                "队员": raw.get("agents", []),
                "地图": raw.get("map"),
                "目标": raw.get("objective"),
                "已发现敌人": raw.get("enemies", []),
                "终局": self._result,
                "事件": self.facts[-6:],
            }

    def _start_http(self):
        handler = type("BoundViewer", (ViewerHandler,), {"game": self})
        self.http = ViewerServer(("127.0.0.1", 0), handler)
        Thread(target=self.http.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
        return f"http://127.0.0.1:{self.http.server_port}/"

    def _shutdown_http(self):
        with self._lifecycle:
            if self.http is None:
                return True
            try:
                self.http.shutdown()
                self.http.server_close()
            except Exception:
                return False
            self.http = None
            return True

    # ---------- 生命周期 ----------
    def start(self, mode, seed):
        if mode not in SEATS:
            raise ValueError("unknown mode")
        self.seats = SEATS[mode]
        if seed is None or seed == "":
            seed = DEFAULT_SEED
        seed = int(seed)
        url = self._start_http()
        # 返回得很快：浏览器在后台线程里起，起好后 status 才会给出可行动席位
        self.worker = GameWorker(self, url, seed, list(self.seats))
        self.worker.start()
        return url

    def stop(self):
        with self._lifecycle:
            if self._stopped:
                return True
        worker = self.worker
        if worker is not None:
            if worker.is_alive():
                worker.request_stop()
                try:
                    worker.submit("stop", None, timeout=2.5)
                except Exception:
                    pass
                worker.join(timeout=1.0)
                if worker.is_alive():
                    return False
            if worker.cleanup_error:
                return False
        if not self._shutdown_http():
            return False
        with self._lifecycle:
            if worker is not None and worker.is_alive():
                return False
            self._stopped = True
            return True

    # ---------- 读状态 ----------
    def _snapshot(self):
        if self.worker is None:
            return None
        return self.worker.submit("status", None, timeout=3.0)

    def _ingest(self, raw, actor=None):
        if not raw:
            raise RuntimeError("no game state")
        with self.lock:
            tasks = raw.get("tasks") or []
            agents = raw.get("agents") or []
            prev = self._last
            # 事件：只写观众和玩家都知道的事；能确认操作者的带 slot，正文不再写席位代号
            if prev:
                old_tasks = prev.get("tasks") or []
                for i, t in enumerate(tasks):
                    old = old_tasks[i] if i < len(old_tasks) else {}
                    if t.get("done") and not old.get("done"):
                        kind = t.get("kind")
                        text = {"doc": "文件到手", "hack": "终端破译完成",
                                "sabotage": "炸药已贴好", "kill": "关键目标已清除"}.get(kind, "任务有进展")
                        self._fact(actor, text)
                    elif not t.get("done") and (t.get("prog") or 0) > (old.get("prog") or 0):
                        self._fact(actor, "任务进度 %s/%s" % (t.get("prog"), t.get("need")))
                old_agents = {a.get("id"): a for a in prev.get("agents") or []}
                for a in agents:
                    oa = old_agents.get(a.get("id"))
                    if oa and oa.get("alive") and not a.get("alive"):
                        self._fact(a.get("id"), "倒下了")
                if raw.get("turn") != prev.get("turn") and raw.get("turn"):
                    self._fact(None, "第 %s 回合开始" % raw.get("turn"))
            over = raw.get("over")
            if over and self._result is None:
                outcome = {"win": "win", "lose": "loss", "abort": "aborted"}.get(over, "loss")
                summary = self._summary(outcome, raw)
                self._result = {"outcome": outcome, "summary": summary}
                self._fact(None, summary)
            self._last = raw
        return raw

    def _summary(self, outcome, raw):
        if outcome == "win":
            dead = [a["id"] for a in raw.get("agents", []) if not a.get("alive")]
            return "幸存者撤离 · 任务完成" if dead else "全员撤离 · 任务完成"
        if outcome == "aborted":
            return "房主结束了本局"
        return "全员阵亡 · 行动失败"

    def _fact(self, slot, text):
        if slot is not None and slot not in self.seats:
            slot = None
        self.fact_seq += 1
        self.facts.append({"sequence": self.fact_seq, "slot": slot, "text": text})
        if len(self.facts) > 32:
            self.facts = self.facts[-32:]

    def status(self):
        with self.lock:
            raw = self._last
            if self._boot_failed and not raw:
                raise RuntimeError("browser_start_failed: %s" % self._boot_error)
            if not raw:
                return {"revision": self.revision, "active_slots": [],
                        "public_state": {"状态": "浏览器启动中"}, "facts": [], "result": None}
            agents = {a["id"]: a for a in raw["agents"]}
            if self._result:
                active = []
            else:
                active = [s for s in self.seats
                          if s in agents and agents[s].get("alive") and not agents[s].get("ready")]
            public_state = {
                "回合": raw["turn"],
                "警戒": raw["alert"],
                "任务": raw["title"],
                "任务进度": [{"类型": t["kind"], "进度": t["prog"], "需要": t["need"], "完成": t["done"]}
                         for t in raw["tasks"]],
                "队员": [{"代号": a["id"], "存活": a["alive"], "生命": a["hp"], "行动点": a["ap"],
                        "已结束行动": a["ready"]} for a in raw["agents"]],
            }
            return {
                "revision": self.revision,
                "active_slots": active,
                "public_state": public_state,
                "facts": list(self.facts[-6:]),
                "result": self._result,
            }

    def observe(self, slot):
        if slot not in self.seats:
            raise ValueError("unknown slot")
        out = self.worker.submit("observe", slot, timeout=3.5) or {}
        return {"revision": self.revision, "state": out.get("state") or {},
                "actions": out.get("actions") or []}

    def act(self, slot, action, action_id, revision):
        del action_id
        if slot not in self.seats:
            return {"status": "rejected", "revision": self.revision, "reason": "slot_unavailable"}
        with self.lock:
            raw = self._last
        if raw and self._result:
            return {"status": "rejected", "revision": self.revision, "reason": "action_unavailable"}
        out = self.worker.submit("act", (slot, action), timeout=3.5)
        if not out or not out.get("ok"):
            return {"status": "rejected", "revision": self.revision, "reason": "action_unavailable"}
        self.revision += 1
        return {"status": "applied", "revision": self.revision}

    def receipt(self, action_id):
        del action_id
        return {"status": "pending", "revision": self.revision}


if __name__ == "__main__":
    game = ShadowOps()
    serve(game)
    # 回执发完后父进程只等几秒，留点时间让后台线程把 Edge 关干净，别留孤儿进程
    if game.worker is not None:
        game.worker.join(timeout=0.8)
