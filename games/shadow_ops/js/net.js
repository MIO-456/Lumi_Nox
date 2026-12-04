/* ============================================================
   同步层：房间消息通道
   - 填了 Supabase 配置 → 走 Supabase Realtime（跨网络，服务器转发）
   - 没填               → 走 BroadcastChannel（同一浏览器多标签测试）
   上层只认 join / send / leave，换传输方式不用改游戏代码
   ============================================================ */
var Net = (function () {

  var handler = null;
  var room = null;
  var bc = null;
  var ch = null;
  var mode = 'local';

  function cfgUsable() {
    var c = window.SO_CONFIG || {};
    return !!(c.SUPABASE_URL &&
              c.SUPABASE_ANON_KEY &&
              window.supabase &&
              window.supabase.createClient);
  }

  function join(roomCode, onMessage) {
    room = roomCode;
    handler = onMessage;
    mode = cfgUsable() ? 'supa' : 'local';

    /* ---------- 本地模式 ---------- */
    if (mode === 'local') {
      try {
        bc = new BroadcastChannel('shadow-ops-' + roomCode);
      } catch (e) {
        return Promise.reject(new Error('浏览器不支持 BroadcastChannel，请用 Chrome/Edge'));
      }
      bc.onmessage = function (ev) {
        if (handler) handler(ev.data);
      };
      return Promise.resolve('local');
    }

    /* ---------- Supabase 模式 ---------- */
    try {
      var c = window.SO_CONFIG;
      var client = window.supabase.createClient(c.SUPABASE_URL, c.SUPABASE_ANON_KEY);
      ch = client.channel('shadow-ops-' + roomCode, {
        config: { broadcast: { self: false } }
      });
      ch.on('broadcast', { event: 'msg' }, function (payload) {
        if (handler) handler(payload.payload);
      });

      return new Promise(function (resolve, reject) {
        var settled = false;
        var timer = setTimeout(function () {
          if (!settled) { settled = true; reject(new Error('连接超时，检查网络或 Supabase 配置')); }
        }, 10000);

        ch.subscribe(function (status) {
          if (settled) return;
          if (status === 'SUBSCRIBED') {
            settled = true;
            clearTimeout(timer);
            resolve('supa');
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            settled = true;
            clearTimeout(timer);
            reject(new Error('同步通道连接失败：' + status));
          }
        });
      });
    } catch (e) {
      return Promise.reject(e);
    }
  }

  function send(msg) {
    if (mode === 'local') {
      if (bc) bc.postMessage(msg);
      return;
    }
    if (ch) {
      ch.send({ type: 'broadcast', event: 'msg', payload: msg });
    }
  }

  function leave() {
    if (bc) { try { bc.close(); } catch (e) {} bc = null; }
    if (ch) { try { ch.unsubscribe(); } catch (e) {} ch = null; }
    handler = null;
  }

  function modeName() {
    return mode === 'supa' ? 'Supabase 在线' : '本地测试（同浏览器）';
  }

  return { join: join, send: send, leave: leave, modeName: modeName };
})();
