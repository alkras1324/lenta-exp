// Torr Download v8.2. Load instead of save7.js. No external dependencies.
(function () {
  'use strict';
  if (window.__LAMPA_TORR_DOWNLOAD_V8__) return;
  window.__LAMPA_TORR_DOWNLOAD_V8__ = true;
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let busy = false;

  function source(file) {
    const u = new URL(file.url);
    const ts = /\.tsarea\.tv$/i.test(u.hostname);
    if (!/^https?:$/.test(u.protocol)) throw Error('Неверная ссылка');
    if (ts && u.port === '8880') {
      u.protocol = 'https:';
      u.port = '8443';
    }
    if (!ios && (!ts || u.protocol !== 'https:' || u.username || u.password ||
      !/^\/stream\//.test(u.pathname))) throw Error('Проверьте адрес TSArea и ссылку /stream/');
    return u.href.replace(/([?&])preload(?:=[^&#]*)?(?=&|#|$)/, '$1play');
  }

  function nameOf(file) {
    let n = new URL(file.url).pathname.split('/').pop();
    try { n = decodeURIComponent(n); } catch (_) {}
    if (!/\.[a-z0-9]{2,5}$/i.test(n)) n = file.path || file.path_human || file.title || 'video.mkv';
    n = n.split(/[\\/]/).pop().replace(/[\x00-\x1f<>:"|?*\u202a-\u202e]/g, '_').replace(/[ .]+$/,'');
    if (!n) n = 'video.mkv';
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n;
    return n.length > 180 ? n.slice(0,155) + n.slice(-24) : n;
  }

  function numbered(name, i) {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0,dot)+' ('+i+')'+name.slice(dot) : name+' ('+i+')';
  }

  function queue(files) {
    const names = new Set();
    return files.map(file => {
      const url = source(file);
      const base = nameOf(file);
      if (!/\.(mkv|mp4|m4v|avi|mov|ts|m2ts|mts|webm|mpg|mpeg|wmv|flv|vob|ogv|m2v|asf|divx|3gp)$/i.test(base))
        throw Error('Неизвестный формат видео: '+base);
      let name = base, i = 1;
      while (names.has(name.toLowerCase())) name = numbered(base, ++i);
      names.add(name.toLowerCase());
      return {url, name, base, size: Number(file.length) || 0};
    });
  }

  async function vacant(dir, name) {
    for (let i=1; i<=999; i++) {
      const n = i === 1 ? name : numbered(name, i);
      try { await dir.getFileHandle(n); }
      catch (e) {
        if (e.name === 'NotFoundError') return dir.getFileHandle(n,{create:true});
        if (e.name !== 'TypeMismatchError') throw e;
      }
    }
    throw Error('Заняты имена файлов');
  }

  async function save(dir, job, signal, progress) {
    const res = await fetch(job.url,{signal, referrerPolicy:'no-referrer',cache:'no-store'});
    const type = res.headers.get('content-type') || '';
    const len = Number(res.headers.get('content-length'));
    if (res.status !== 200 || !res.body || /text\/|html|json|xml|mpegurl/i.test(type) ||
        (job.size && len && len !== job.size)) {
      if (res.body) await res.body.cancel();
      throw Error('Ответ TSArea не соответствует файлу (HTTP '+res.status+')');
    }
    if (!dir) {
      // Chrome can spool the Blob to temporary storage. Never accumulate an array of chunks.
      let received = 0;
      const measured = res.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          received += chunk.byteLength;
          progress(received,job.size || len);
          controller.enqueue(chunk);
        }
      }), {signal});
      const blob = await new Response(measured).blob();
      if (signal.aborted) throw Error('Стоп');
      if (!received || blob.size !== received || ((job.size || len) && received !== (job.size || len)))
        throw Error('Неполный файл');
      const link = document.createElement('a');
      link.download = job.name;
      link.href = URL.createObjectURL(blob);
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
      return;
    }
    const reader = res.body.getReader();
    let handle, out, bytes = 0;
    try {
      handle = await vacant(dir,job.base);
      out = await handle.createWritable();
      for (;;) {
        const part = await reader.read();
        if (signal.aborted) throw Error('Стоп');
        if (part.done) break;
        await out.write(part.value);
        bytes += part.value.byteLength;
        progress(bytes,job.size || len);
      }
      if (!bytes || ((job.size || len) && bytes !== (job.size || len))) throw Error('Неполный файл');
      await out.close();
    } catch (e) {
      await reader.cancel().catch(()=>{});
      if (out) await out.abort().catch(()=>{});
      if (handle && (await handle.getFile().catch(()=>null))?.size === 0)
        await dir.removeEntry(handle.name).catch(()=>{});
      throw e;
    }
  }

  function curlList(jobs) {
    const lines = ['location','proto "=https"','globoff','fail','show-error','no-clobber','remove-on-error','retry = 2'];
    for (const j of jobs) {
      lines.push('url = "'+j.url+'"','output = "'+j.name+'"');
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')+'\n'],{type:'text/plain'}));
    a.download = 'tsarea.txt';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  }

  function button(label, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'background:#225b76;color:white;border:0;border-radius:6px;padding:.5em .8em;margin:.3em;cursor:pointer;font:inherit;white-space:nowrap;flex-shrink:0';
    b.onclick = e=>{ e.stopPropagation(); e.preventDefault(); fn(); };
    return b;
  }

  function panel(jobs) {
    if (busy) return Lampa.Noty.show('Уже идёт загрузка');
    busy = true;
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;z-index:2147483647;bottom:4%;right:3%;max-width:90vw;width:460px;background:#17242d;color:white;padding:18px;border-radius:14px;font:16px/1.5 system-ui;box-shadow:0 6px 40px #0008;overflow-wrap:anywhere';
    document.body.appendChild(box);
    const state = document.createElement('div');
    const bar = document.createElement('progress');
    bar.style.cssText = 'width:100%;margin:12px 0';
    const controls = document.createElement('div');

    let at = 0;
    const hint = document.createElement('div');
    hint.style.cssText = 'font-size:14px;color:#bfdfec;margin:8px 0';
    // Lampa overrides Element.append and only accepts a single argument.
    box.appendChild(state);
    box.appendChild(bar);
    box.appendChild(hint);
    box.appendChild(controls);
    function close() { box.remove(); busy = false; }
    function offer(msg) {
      controls.textContent = '';
      state.textContent = msg;
      bar.hidden = true;
      if (at < jobs.length) {
        if (window.showDirectoryPicker) controls.appendChild(button('Выбрать папку',()=>run(true)));
        controls.appendChild(button('В загрузки браузера',()=>run(false)));
        controls.appendChild(button('Список для curl',()=>{
          curlList(jobs.slice(at));
          state.textContent = 'Сохраните tsarea.txt в папку для серий. В этой папке откройте PowerShell и выполните curl.exe -q -K tsarea.txt . Файл содержит личные ссылки TSArea, удалите его после загрузки.';
        }));
      }
      controls.appendChild(button('Закрыть',close));
    }
    async function run(pick) {
      const ctl = new AbortController();
      controls.textContent = '';
      controls.appendChild(button('Стоп',()=>ctl.abort()));
      try {
        hint.textContent = pick ? '' : 'Не закрывайте вкладку. Разрешите скачивание нескольких файлов. Проверяйте загрузки по Ctrl+J.';
        const dir = pick ? await window.showDirectoryPicker({mode:'readwrite'}) : null;
        for (; at<jobs.length; at++) {
          if (ctl.signal.aborted) break;
          const job = jobs[at];
          const title = (at+1)+' / '+jobs.length+' · '+job.name;
          state.textContent = title;
          bar.hidden = false;
          bar.removeAttribute('value');
          let last = 0;
          await save(dir,job,ctl.signal,(n,total)=>{
            if (Date.now()-last<250 && n!==total) return;
            last = Date.now();
            if (total) { bar.max = total; bar.value = n; }
            state.textContent = title+' · '+(n/1048576).toFixed(1)+' МБ'+(total?' · '+Math.floor(100*n/total)+'%':'');
          });
        }
        offer((at===jobs.length ? (pick ? 'Готово' : 'Передано браузеру') : 'Остановлено')+' · '+at+' из '+jobs.length);
      } catch (e) {
        const message = ctl.signal.aborted || e.name==='AbortError' ? 'Остановлено' :
          e instanceof TypeError ? 'Браузер не смог получить файл. Попробуйте список для curl.' : e.message;
        offer(message+(pick?' Сохранено ':' Передано браузеру ')+at+' из '+jobs.length);
      }
    }
    run(typeof window.showDirectoryPicker === 'function');
  }

  function render(e) {
    if (!e || e.type !== 'render' || !e.element?.url || !e.item) return;
    const node = e.item[0] || e.item.get?.(0);
    if (!node || node.querySelector('.tsarea-v8')) return;
    const one = button('↓ Скачать',()=>{
      try {
        if (ios) window.location.href = 'vlc-x-callback://x-callback-url/download?url='+
          encodeURIComponent(source(e.element))+'&filename='+encodeURIComponent(nameOf(e.element));
        else panel(queue([e.element]));
      } catch (err) { Lampa.Noty.show(err.message); }
    });
    one.className = 'tsarea-v8';
    node.appendChild(one);
    const files = e.items || e.element.playlist;
    if (!ios && files && (files[0]===e.element || (!e.items && files.length===1))) {
      const all = button('↓ Скачать всё',()=>{
        try { panel(queue(files)); } catch (err) { Lampa.Noty.show(err.message); }
      });
      node.appendChild(all);
      setTimeout(()=>{
        if (files.length<2) all.remove();
        else all.textContent = '↓ Скачать всё ('+files.length+')';
      },0);
    }
  }
  function init() {
    if (!window.Lampa?.Listener) return false;
    Lampa.Listener.follow('torrent_file',render);
    Lampa.Noty.show('Torr Download v8.2 загружен');
    return true;
  }
  if (!init()) {
    const timer = setInterval(()=>{ if (init()) clearInterval(timer); },250);
    setTimeout(()=>clearInterval(timer),15000);
  }
})();
