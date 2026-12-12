/* ============================================================
   同步层：房间消息通道
   - 填了 Supabase 配置 → 按需加载 SDK，走 Supabase Realtime（跨网络，服务器转发）
   - 没填               → 走 BroadcastChannel（同一浏览器多标签测试）
   上层只认 join / send / leave，换传输方式不用改游戏代码
   注意：Supabase SDK 是"要用才拉"，空配置或断网时不会去碰 CDN。
   ============================================================ */
var Net = (function () {

  var handler = null;
  var room = null;
  var bc = null;
  var ch = null;
  var mode = 'local';
  var sdkLoading = null;

  var SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';

  function cfgFilled() {
    var c = window.SO_CONFIG || {};
    return !!(c.SUPABASE_URL && c.SUPABASE_ANON_KEY);
  }

  function cfgUsable() {
    return !!(cfgFilled() &&
              window.supabase &&
              window.supabase.createClient);
  }

  /* 只有真的填了配置才去拉 CDN 上的 SDK —— 这样屏蔽外网 / 离线也能玩同机局 */
  function loadSdk() {
    if (!cfgFilled()) return Promise.resolve(false);
    if (window.supabase && window.supabase.createClient) return Promise.resolve(true);
    if (sdkLoading) return sdkLoading;

    sdkLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = SDK_URL;
      s.async = true;
      s.onload = function () {
        if (window.supabase && window.supabase.createClient) resolve(true);
        else reject(new Error('Supabase SDK 加载完成但没有 createClient，检查 CDN 版本'));
      };
      s.onerror = function () {
        reject(new Error('Supabase SDK 拉取失败：检查网络，或者把 js/config.js 里的配置清空改用同机联机'));
      };
      document.head.appendChild(s);
    });
    sdkLoading.catch(function () { sdkLoading = null; });   // 失败后允许重试
    return sdkLoading;
  }

  function join(roomCode, onMessage) {
    room = roomCode;
    handler = onMessage;

    return loadSdk().then(function (hasSdk) {
      mode = (hasSdk && cfgUsable()) ? 'supa' : 'local';

      /* ---------- 本地模式 ---------- */
      if (mode === 'local') {
        try {
          bc = new BroadcastChannel('shadow-ops-' + roomCode);
        } catch (e) {
          /* 单人房也走这条通道，所以这里不能建议「就在 online.html 建单人房」——
             建了也照样报错。没有这项能力就只剩两个选择：换浏览器，或者去单机实验版。 */
          return Promise.reject(new Error(
            '这个浏览器不支持同机联机（缺 BroadcastChannel），单人房也一样要它。' +
            '请换 Chrome / Edge / Firefox 打开 online.html；只想看地形和视线的话，可以打开 index.html 的单机实验版'));
        }
        bc.onmessage = function (ev) {
          if (handler) handler(ev.data);
        };
        return 'local';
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
    });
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
