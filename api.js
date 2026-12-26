/* 全球网络电台 - Radio Browser API 封装（普通浏览器脚本，暴露全局 RadioAPI） */
(() => {
  'use strict';

  const MIRRORS = [
    'https://de1.api.radio-browser.info',
    'https://nl1.api.radio-browser.info',
    'https://fi1.api.radio-browser.info',
    'https://fr1.api.radio-browser.info',
    'https://uk1.api.radio-browser.info',
  ];
  const TIMEOUT_MS = 10000;
  const VALID_ORDERS = ['clickcount', 'votes', 'name', 'random'];

  let hlsInstance = null;
  let hlsAudioEl = null;

  function isHttps(url) {
    return typeof url === 'string' && /^https:\/\//i.test(url.trim());
  }

  // 优先使用 url_resolved（实际播放地址），其次回退到 url
  function effectiveUrl(station) {
    return station && (station.url_resolved || station.url || '');
  }

  // 始终排除 H.264 / h264 编解码及视频流
  function isVideoStream(station) {
    const codec = String(station.codec || '').toLowerCase();
    const normCodec = codec.replace(/[\s._-]/g, '');
    if (normCodec.includes('h264') || codec.includes('video')) return true;
    if (/(avc1|hevc|h265|h263|vp8|vp9|av1|mp4v|theora|flv)/.test(normCodec)) return true;

    const url = effectiveUrl(station).toLowerCase();
    if (/\.(mp4|m4v|webm|mkv|avi|mov|flv|mpg|mpeg|ogv)(?:[?#]|$)/.test(url)) return true;
    if (/(^|[/?&_=.-])video([/?&_=.-]|$)/.test(url)) return true;

    const tags = String(station.tags || '').toLowerCase();
    if (/(^|[,;\s])h\.?264([,;\s]|$)/.test(tags)) return true;
    return false;
  }

  function toStation(raw) {
    const num = (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    };
    return {
      stationuuid: raw.stationuuid || '',
      name: raw.name || '',
      url: raw.url || '',
      url_resolved: raw.url_resolved || '',
      homepage: raw.homepage || '',
      favicon: raw.favicon || '',
      tags: raw.tags || '',
      country: raw.country || '',
      countrycode: raw.countrycode || '',
      state: raw.state || '',
      language: raw.language || '',
      codec: raw.codec || '',
      bitrate: num(raw.bitrate),
      votes: num(raw.votes),
      clickcount: num(raw.clickcount),
    };
  }

  // 镜像轮换：从上次成功的镜像开始，失败则依次尝试其余镜像
  async function fetchWithFailover(path) {
    const list = RadioAPI.MIRRORS;
    const start = Math.max(0, list.indexOf(RadioAPI.lastMirror));
    let lastError = null;

    for (let i = 0; i < list.length; i++) {
      const mirror = list[(start + i) % list.length];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const res = await fetch(mirror + path, { mode: 'cors', signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText || ''} (${mirror})`.trim());
        let data;
        try {
          data = await res.json();
        } catch (parseErr) {
          throw new Error(`Invalid JSON from ${mirror}: ${parseErr.message}`);
        }
        RadioAPI.lastMirror = mirror;
        return data;
      } catch (err) {
        lastError = err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(`所有电台镜像请求失败：${lastError ? lastError.message : '未知错误'}`);
  }

  async function loadCountries() {
    const data = await fetchWithFailover('/json/countries');
    if (!Array.isArray(data)) throw new Error('国家列表响应格式错误');
    return data
      .map((c) => ({
        name: c.name || '',
        iso_3166_1: c.iso_3166_1 || '',
        stationcount: Number(c.stationcount) || 0,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async function search(options = {}) {
    const requestedLimit = Number(options.limit);
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(300, Math.floor(requestedLimit))
      : 60;
    const httpsOnly = Boolean(options.httpsOnly);
    const order = VALID_ORDERS.includes(options.sort) ? options.sort : 'clickcount';

    const params = new URLSearchParams();
    if (options.name && String(options.name).trim()) params.set('name', String(options.name).trim());
    if (options.countrycode && String(options.countrycode).trim()) params.set('countrycode', String(options.countrycode).trim());
    if (options.tag && String(options.tag).trim()) params.set('tag', String(options.tag).trim());
    params.set('hidebroken', 'true');
    params.set('order', order);
    if (order !== 'name') params.set('reverse', 'true');
    params.set('limit', String(httpsOnly ? Math.min(300, limit * 3) : limit));

    const data = await fetchWithFailover(`/json/stations/search?${params.toString()}`);
    if (!Array.isArray(data)) throw new Error('电台搜索响应格式错误');

    const results = [];
    for (const raw of data) {
      const station = toStation(raw || {});
      if (isVideoStream(station)) continue;
      if (httpsOnly && !isHttps(effectiveUrl(station))) continue;
      results.push(station);
      if (results.length >= limit) break;
    }
    return results;
  }

  function destroyHls() {
    if (hlsInstance) {
      hlsInstance.destroy();
      hlsInstance = null;
    }
  }

  function attachHls(audioEl, url) {
    destroyHls();
    hlsAudioEl = audioEl || null;
    if (String(url || '').toLowerCase().includes('.m3u8') && window.Hls && window.Hls.isSupported()) {
      hlsInstance = new window.Hls();
      hlsInstance.loadSource(url);
      hlsInstance.attachMedia(audioEl);
      return;
    }
    audioEl.src = url;
    audioEl.load();
  }

  function detachHls() {
    destroyHls();
    const el = hlsAudioEl || (typeof document !== 'undefined' ? document.getElementById('audioEl') : null);
    hlsAudioEl = null;
    if (el) {
      el.removeAttribute('src');
      el.load();
    }
  }

  const RadioAPI = {
    MIRRORS,
    lastMirror: '',
    isHttps,
    fetchWithFailover,
    loadCountries,
    search,
    attachHls,
    detachHls,
  };

  window.RadioAPI = RadioAPI;
})();
