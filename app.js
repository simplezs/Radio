/* 全球网络电台 - 主应用逻辑 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const audio = $('audioEl');

  const state = {
    view: 'favorites',
    stations: [],
    searchStatus: '',
    current: null,
    playing: false,
    recording: false,
    recSeconds: 0,
    loading: false,
    loadToken: 0,
    streamUrl: '',
    theme: localStorage.getItem('radio-web-theme') || 'light',
  };
  const probeInfo = new Map(); // url -> { latencyMs, cors, ok }

  // ---------- Toast ----------
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------- 主题 ----------
  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
    $('themeToggle').textContent = state.theme === 'dark' ? '☀️' : '🌙';
    document.querySelector('meta[name="theme-color"]').content =
      state.theme === 'dark' ? '#141821' : '#f9f3e8';
  }
  $('themeToggle').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('radio-web-theme', state.theme);
    applyTheme();
  });

  // ---------- 视图 ----------
  function switchView(view) {
    state.view = view;
    document.querySelectorAll('.tab').forEach((b) =>
      b.classList.toggle('active', b.dataset.view === view));
    document.querySelectorAll('.view').forEach((v) => {
      v.hidden = v.id !== `view-${view}`;
    });
    render();
  }
  document.querySelectorAll('.tab').forEach((b) =>
    b.addEventListener('click', () => switchView(b.dataset.view)));

  // ---------- 渲染电台列表 ----------
  function stationCard(s, isFav) {
    const url = s.url_resolved || s.url || '';
    const https = RadioAPI.isHttps(url);
    const active = state.current && (state.current.url === url || state.current.stationuuid && state.current.stationuuid === s.stationuuid);
    const p = probeInfo.get(url);
    const bits = [s.country || '', s.codec || '', s.bitrate ? s.bitrate + ' kbps' : ''];
    if (p && p.ok) {
      bits.push(`${p.latencyMs}ms`);
      if (p.cors) bits.push('可录');
    } else if (p && !p.ok) {
      bits.push('⚠ ' + (p.error || '连接失败'));
    }
    return `
      <div class="station-item${active ? ' playing' : ''}" data-url="${escapeHtml(url)}">
        <button class="station-main play-station" type="button" title="播放">
          <span class="station-name">${escapeHtml(s.name || '未知电台')}</span>
          <span class="station-meta">${escapeHtml(bits.filter(Boolean).join(' · ') || '网络电台')}</span>
        </button>
        <span class="badge ${https ? 'badge-https' : 'badge-http'}">${https ? 'HTTPS' : 'HTTP'}</span>
        <div class="station-actions">
          <button class="star-btn${isFav ? ' active' : ''}" type="button" data-act="fav" title="${isFav ? '取消收藏' : '收藏'}">${isFav ? '⭐' : '☆'}</button>
          ${isFav ? '<button class="btn btn-sm" type="button" data-act="edit" title="编辑">✏️</button>' : ''}
          ${isFav ? '<button class="btn btn-sm" type="button" data-act="del" title="删除">🗑</button>' : ''}
        </div>
      </div>`;
  }

  function renderStations() {
    const favs = FavoritesStore.getAll();
    $('favCount').textContent = `${favs.length} 个收藏`;

    if (state.view === 'favorites') {
      $('favList').innerHTML = favs.length
        ? favs.map((s) => stationCard(s, true)).join('')
        : '<div class="empty-state">📭 暂无收藏，去「搜索电台」找喜欢的台，点 ☆ 收藏</div>';
    } else if (state.view === 'search') {
      $('searchStatus').textContent = state.searchStatus;
      $('stationResults').innerHTML = state.stations.length
        ? state.stations.map((s) => stationCard(s, isFavorited(s))).join('')
        : (state.searchStatus ? '<div class="empty-state">未找到符合条件的电台，试试放宽 HTTPS 或标签条件</div>' : '');
    }
  }

  async function renderRecordings() {
    const list = await RecordingStore.getAll();
    $('recordingList').innerHTML = list.length
      ? list.map((r) => `
        <div class="station-item recording-item" data-id="${escapeHtml(r.id)}">
          <div class="station-main">
            <span class="station-name">⏺️ ${escapeHtml(r.stationName || '未知电台')}</span>
            <span class="station-meta">${new Date(r.createdAt).toLocaleString('zh-CN')} · <span class="rec-duration">${fmtTime(r.duration || 0)}</span> · ${fmtSize(r.size || r.blob?.size || 0)}</span>
          </div>
          <div class="station-actions">
            <button class="btn btn-sm" type="button" data-act="playrec" title="回放">▶ 回放</button>
            <button class="btn btn-sm" type="button" data-act="dlrec" title="下载">⬇️</button>
            <button class="btn btn-sm" type="button" data-act="delrec" title="删除">🗑</button>
          </div>
        </div>`).join('')
      : '<div class="empty-state">🎙️ 还没有录音。播放电台后点击「⏺ 录音」即可录制（需电台允许跨域）</div>';
    const u = await RecordingStore.usage();
    $('storageInfo').textContent = `本地录音存储：${fmtSize(u.usage)} / ${u.quota ? fmtSize(u.quota) : '未知'}`;
  }

  function render() {
    renderStations();
    if (state.view === 'recordings') renderRecordings();
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  }
  function fmtSize(n) {
    if (!n) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }

  function isFavorited(s) {
    const url = s.url_resolved || s.url;
    return FavoritesStore.getAll().some((f) => (f.url_resolved || f.url) === url);
  }

  // ---------- 列表点击 ----------
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act], .play-station');
    if (!btn) return;
    const item = btn.closest('.station-item');
    if (!item) return;

    const act = btn.dataset.act;
    if (btn.classList.contains('play-station')) {
      const url = item.dataset.url;
      const list = state.view === 'favorites' ? FavoritesStore.getAll() : state.stations;
      const station = list.find((s) => (s.url_resolved || s.url) === url || s.stationuuid && s.stationuuid === item.dataset.uuid);
      if (station) playStation(station);
      return;
    }

    const url = item.dataset.url;
    if (act === 'fav') {
      const favs = FavoritesStore.getAll();
      if (isFavorited({ url })) { FavoritesStore.remove(url); toast('已取消收藏'); }
      else {
        const station = (state.view === 'favorites' ? favs : state.stations).find((s) => (s.url_resolved || s.url) === url);
        if (station && FavoritesStore.add(station)) toast('已加入收藏 ⭐');
        else toast('已在收藏中');
      }
      renderStations();
    } else if (act === 'del') {
      FavoritesStore.remove(url);
      toast('已删除收藏');
      renderStations();
    } else if (act === 'edit') {
      const s = FavoritesStore.getAll().find((x) => (x.url_resolved || x.url) === url);
      if (s) openStationModal(s);
    } else if (act === 'playrec') {
      const rec = await RecordingStore.get(item.dataset.id);
      if (rec?.blob) {
        stopStation();
        audio.src = URL.createObjectURL(rec.blob);
        audio.play().then(() => {
          state.current = { name: '回放：' + rec.stationName, url: '', isRecording: true };
          updatePlayer();
          toast('正在回放录音');
        }).catch(() => toast('回放失败'));
      }
    } else if (act === 'dlrec') {
      const rec = await RecordingStore.get(item.dataset.id);
      if (rec?.blob) downloadBlob(rec.blob, `${safeName(rec.stationName)}_${fmtDate(rec.createdAt)}.webm`);
    } else if (act === 'delrec') {
      await RecordingStore.remove(item.dataset.id);
      toast('已删除录音');
      renderRecordings();
    }
  });

  function safeName(s) { return String(s || 'radio').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40); }
  function fmtDate(ts) { const d = new Date(ts); return `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}_${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}`; }
  function downloadBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  // ---------- 播放 ----------
  let playTimeout;
  function setLoading(on, text) {
    state.loading = on;
    $('loadingBar').hidden = !on;
    if (text) $('loadingText').textContent = text;
    updatePlayer();
  }

  function playStation(station) {
    const url = station.url_resolved || station.url;
    if (!url) { toast('该电台没有播放地址'); return; }
    if (!RadioAPI.isHttps(url) && location.protocol === 'https:') {
      toast('该电台是 HTTP 流，在 HTTPS 页面会被拦截，请勾选其他 HTTPS 电台');
      return;
    }
    stopRecordingIfAny();
    const token = ++state.loadToken;
    state.current = { ...station, url, isRecording: false };
    state.streamUrl = url;
    state.playing = false;
    $('playerError').hidden = true;
    setLoading(true, '正在连接 ' + (station.name || '电台') + '…');
    audio.volume = parseFloat($('volumeSlider').value);
    // 若已探测为失败，直接跳过长时间等待并提示
    const known = probeInfo.get(url);
    if (known && !known.ok) {
      setLoading(false);
      showPlayerError('该电台已探测为不可用（' + (known.error || '连接失败') + '），点 ⏭ 换一个');
      return;
    }
    RadioAPI.attachHls(audio, url, (detail) => {
      if (token !== state.loadToken) return;
      setLoading(false);
      showPlayerError('HLS 流失败（' + detail + '），点 ⏭ 换一个台');
    });
    audio.play().catch((err) => {
      if (token !== state.loadToken) return;
      setLoading(false);
      state.playing = false;
      showPlayerError('播放失败：' + (err?.message || '电台可能已离线或格式不支持') + '，点 ⏭ 换一个');
    });
    clearTimeout(playTimeout);
    playTimeout = setTimeout(() => {
      if (token !== state.loadToken || !state.loading) return;
      setLoading(false);
      showPlayerError('连接超时（8 秒无声音），该电台可能已离线或拥堵，点 ⏭ 换一个');
    }, 8000);
    updatePlayer();
    renderStations();
    updateMediaSession();
  }

  function showPlayerError(msg) {
    $('playerError').textContent = msg;
    $('playerError').hidden = false;
    toast(msg);
  }

  function stopStation() {
    state.loadToken++;
    stopRecordingIfAny();
    RadioAPI.detachHls();
    setLoading(false);
    state.current = null;
    state.streamUrl = '';
    state.playing = false;
    $('playerError').hidden = true;
    updatePlayer();
    renderStations();
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
  }

  // 换下一个可用电台：优先从当前列表里挑已探测为最快且可用的
  function playNextStation() {
    const list = state.view === 'favorites' ? FavoritesStore.getAll() : state.stations;
    if (!list.length) { toast('当前列表没有电台'); return; }
    const candidates = list.map((s) => ({ s, url: s.url_resolved || s.url }))
      .filter((x) => x.url && RadioAPI.isHttps(x.url) && x.url !== state.streamUrl);
    if (!candidates.length) { toast('没有可切换的 HTTPS 电台'); return; }
    const ranked = candidates.sort((a, b) => {
      const pa = probeInfo.get(a.url), pb = probeInfo.get(b.url);
      const sa = pa && pa.ok ? 0 : 1, sb = pb && pb.ok ? 0 : 1;
      if (sa !== sb) return sa - sb;
      if (pa && pb && pa.ok && pb.ok) return pa.latencyMs - pb.latencyMs;
      return 0;
    });
    playStation(ranked[0].s);
    // 后台并发探测下一批，持续挑出最快的台
    triggerProbe(ranked.slice(0, 12).map((x) => x.s));
  }

  function updatePlayer() {
    const c = state.current;
    $('nowTitle').textContent = c ? (c.name || '未知电台') : '未选择电台';
    $('nowMeta').textContent = c
      ? (c.isRecording ? '本地录音回放' : [c.country, c.codec, c.bitrate ? c.bitrate + 'kbps' : ''].filter(Boolean).join(' · ') || '正在播放')
      : '点击任意电台开始播放';
    $('playPauseBtn').textContent = state.playing ? '⏸' : '▶';
    $('playPauseBtn').disabled = state.loading;
    $('recordBtn').disabled = !c || c.isRecording || !RadioRecorder.isSupported() || state.loading;
    $('recordBtn').textContent = state.recording ? '⏹ 停止录音' : '⏺ 录音';
    $('recIndicator').hidden = !state.recording;
    $('recTimer').textContent = fmtTime(state.recSeconds);
  }

  function updateMediaSession() {
    if (!('mediaSession' in navigator) || !state.current) return;
    const c = state.current;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: c.name || '网络电台',
      artist: c.country || '全球网络电台',
      album: c.tags || 'Radio Browser',
    });
    navigator.mediaSession.setActionHandler('play', () => audio.play().catch(() => {}));
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('stop', stopStation);
  }

  audio.addEventListener('playing', () => { state.playing = true; setLoading(false); clearTimeout(playTimeout); $('playerError').hidden = true; });
  audio.addEventListener('pause', () => { state.playing = false; updatePlayer(); });
  audio.addEventListener('ended', () => { state.playing = false; updatePlayer(); });
  audio.addEventListener('waiting', () => { if (state.loading) $('loadingText').textContent = '缓冲中，请稍候…'; });
  audio.addEventListener('error', () => {
    if (!state.current) return;
    setLoading(false);
    state.playing = false;
    showPlayerError('音频流错误：电台已停用、跨域受限或格式不支持，点 ⏭ 换一个');
  });

  $('playPauseBtn').addEventListener('click', () => {
    if (!state.current) { toast('请先选择一个电台'); return; }
    if (audio.paused) audio.play().catch(() => toast('播放失败'));
    else audio.pause();
  });
  $('stopBtn').addEventListener('click', stopStation);
  $('nextBtn').addEventListener('click', playNextStation);
  $('volumeSlider').addEventListener('input', (e) => { audio.volume = parseFloat(e.target.value); });

  // ---------- 录音 ----------
  function stopRecordingIfAny() {
    if (RadioRecorder.isRecording()) RadioRecorder.cancel();
    state.recording = false;
    state.recSeconds = 0;
    updatePlayer();
  }

  RadioRecorder.onTick = (sec) => {
    state.recSeconds = sec;
    $('recTimer').textContent = fmtTime(sec);
  };

  $('recordBtn').addEventListener('click', async () => {
    if (RadioRecorder.isRecording()) {
      $('recordBtn').disabled = true;
      $('recordBtn').textContent = '保存中…';
      try {
        const rec = await RadioRecorder.stop();
        state.recording = false;
        state.recSeconds = 0;
        toast(rec ? `录音已保存（${fmtTime(rec.duration)}）` : '录音已停止');
        if (state.view === 'recordings') renderRecordings();
      } catch (err) {
        toast('保存录音失败：' + err.message);
      }
      updatePlayer();
      return;
    }
    if (!state.current || state.current.isRecording) { toast('请先播放一个电台再录音'); return; }
    if (state.loading) { toast('电台尚未连接成功，请稍候'); updatePlayer(); return; }
    try {
      $('recordBtn').disabled = true;
      $('recordBtn').textContent = '检测中…';
      await RadioRecorder.start(audio, {
        name: state.current.name,
        url: state.current.url,
        streamUrl: state.streamUrl,
      });
      state.recording = true;
      state.recSeconds = 0;
      $('recStatus').textContent = '正在录制：' + state.current.name;
      toast('开始录音 ⏺');
      updatePlayer();
    } catch (err) {
      toast(err.message || '无法录音');
      $('recStatus').textContent = '录音不可用：' + (err.message || '未知原因');
      updatePlayer();
    }
  });

  // ---------- 后台速度 / 可录性探测 ----------
  function triggerProbe(stations) {
    if (!RadioAPI.probeBatch) return;
    RadioAPI.probeBatch(stations, (s, r) => {
      const url = s.url_resolved || s.url;
      probeInfo.set(url, r);
      if (state.view === 'search' || (state.view === 'favorites' && isFavorited(s))) {
        renderStations();
      }
    }, 12, 4).then(() => {
      if (state.view === 'search' && state.stations.length) {
        state.searchStatus = `找到 ${state.stations.length} 个电台 · 探测完成（显示首包延迟与可录标记）`;
        renderStations();
      }
    });
  }

  // ---------- 搜索 ----------
  async function loadCountries() {
    try {
      const countries = await RadioAPI.loadCountries();
      const sel = $('countrySelect');
      const cur = sel.value;
      sel.innerHTML = '<option value="">🌍 全部国家</option>' +
        countries.map((c) => `<option value="${escapeHtml(c.iso_3166_1)}">${escapeHtml(c.name)} (${c.stationcount})</option>`).join('');
      sel.value = cur;
    } catch (err) {
      $('countrySelect').innerHTML = '<option value="">🌍 国家列表加载失败</option>';
    }
  }

  $('searchForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('searchBtn');
    btn.disabled = true;
    btn.textContent = '搜索中…';
    state.searchStatus = '正在搜索…';
    renderStations();
    try {
      const stations = await RadioAPI.search({
        name: $('searchInput').value.trim(),
        countrycode: $('countrySelect').value,
        tag: $('tagInput').value.trim(),
        sort: $('sortSelect').value,
        httpsOnly: $('httpsOnly').checked,
        limit: 60,
      });
      state.stations = stations;
      state.searchStatus = `找到 ${stations.length} 个电台${$('httpsOnly').checked ? '（仅 HTTPS）' : ''} · 正在检测速度与可录性…`;
      if (state.view !== 'search') switchView('search');
      else renderStations();
      toast(state.searchStatus);
      triggerProbe(stations);
    } catch (err) {
      state.searchStatus = '搜索失败：' + err.message;
      state.stations = [];
      renderStations();
      toast(state.searchStatus);
    } finally {
      btn.disabled = false;
      btn.textContent = '搜索';
    }
  });

  // ---------- 收藏增强 ----------
  $('exportFavBtn').addEventListener('click', () => {
    const json = FavoritesStore.exportJSON();
    downloadBlob(new Blob([json], { type: 'application/json' }), `radio_favorites_${fmtDate(Date.now())}.json`);
    toast('收藏已导出');
  });
  $('importFavBtn').addEventListener('click', () => $('importFileInput').click());
  $('importFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = FavoritesStore.importJSON(await file.text());
      toast(`导入完成：新增 ${res.added}，跳过 ${res.skipped}`);
      renderStations();
    } catch (err) { toast('导入失败：' + err.message); }
    e.target.value = '';
  });
  $('addCustomBtn').addEventListener('click', () => openStationModal(null));

  // ---------- 弹窗 ----------
  let modalOnSave = null;
  function openModal(title, bodyHtml, onSave) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = bodyHtml;
    modalOnSave = onSave;
    $('modal').hidden = false;
  }
  function closeModal() { $('modal').hidden = true; modalOnSave = null; }
  $('modalClose').addEventListener('click', closeModal);
  $('modalCancel').addEventListener('click', closeModal);
  document.querySelector('.modal-backdrop').addEventListener('click', closeModal);
  $('modalSave').addEventListener('click', () => modalOnSave && modalOnSave());

  function openStationModal(existing) {
    openModal(existing ? '编辑收藏电台' : '手动添加电台', `
      <label class="field">电台名称 <input id="f_name" class="input" type="text" value="${escapeHtml(existing?.name || '')}" placeholder="如 BBC Radio 1" /></label>
      <label class="field">播放地址 <input id="f_url" class="input" type="url" value="${escapeHtml(existing?.url || '')}" placeholder="https://example.com/stream.mp3" /></label>
      <label class="field">国家 <input id="f_country" class="input" type="text" value="${escapeHtml(existing?.country || '')}" placeholder="如 United Kingdom" /></label>
      <label class="field">标签 <input id="f_tags" class="input" type="text" value="${escapeHtml(existing?.tags || '')}" placeholder="如 news, pop" /></label>
    `, () => {
      const name = $('f_name').value.trim();
      const url = $('f_url').value.trim();
      if (!name || !url) { toast('名称和播放地址必填'); return; }
      if (!/^https?:\/\//i.test(url)) { toast('播放地址须以 http:// 或 https:// 开头'); return; }
      const station = {
        stationuuid: existing?.stationuuid || '',
        name, url, url_resolved: url,
        country: $('f_country').value.trim(),
        tags: $('f_tags').value.trim(),
        codec: existing?.codec || '', bitrate: existing?.bitrate || 0,
        votes: existing?.votes || 0, clickcount: existing?.clickcount || 0,
      };
      if (existing) FavoritesStore.update(existing.url, station);
      else if (!FavoritesStore.add(station)) { toast('该地址已在收藏中'); return; }
      closeModal();
      renderStations();
      toast(existing ? '已更新' : '已添加收藏');
    });
  }

  // ---------- 启动 ----------
  applyTheme();
  render();
  loadCountries();
})();
