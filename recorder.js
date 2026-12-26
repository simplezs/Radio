/* 全球网络电台 - 录音模块（依赖 RecordingStore，见 storage.js） */
(() => {
  'use strict';

  const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
  const CORS_MESSAGE = '该电台未提供跨域权限（CORS），浏览器无法录制此电台';

  let session = null;
  let lastError = null;

  function noop() {}

  function stopTracks(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    stream.getTracks().forEach((track) => {
      try { track.stop(); } catch (_) {}
    });
  }

  function isSupported() {
    const proto = typeof HTMLAudioElement !== 'undefined' ? HTMLAudioElement.prototype : null;
    return !!(proto && (proto.captureStream || proto.mozCaptureStream) &&
      typeof window !== 'undefined' && window.MediaRecorder);
  }

  // 探测真实流地址是否允许跨域读取；HLS 时由调用方传入真实 m3u8 地址
  async function checkCors(url) {
    if (!url) return false;
    if (window.RadioAPI && typeof window.RadioAPI.probeStream === 'function') {
      const r = await window.RadioAPI.probeStream(url, 5000);
      return r.ok && r.cors;
    }
    try {
      const response = await fetch(url, {
        mode: 'cors',
        signal: AbortSignal.timeout(6000),
      });
      if (response.body && typeof response.body.cancel === 'function') {
        response.body.cancel().catch(() => {});
      }
      return !!response.ok;
    } catch (_) {
      return false;
    }
  }

  function pickMimeType() {
    if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
    return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type)) || '';
  }

  function finish(s) {
    if (s.finished) return;
    s.finished = true;
    if (session === s) session = null;
    clearInterval(s.timer);
    s.timer = null;
    stopTracks(s.stream);

    const err = s.recordError || lastError;
    if (!s.save || err || !s.chunks.length) {
      s.resolveStop(null);
      return;
    }

    const blob = new Blob(s.chunks, { type: s.mimeType || 'audio/webm' });
    const record = {
      stationName: s.meta && s.meta.name,
      stationUrl: s.streamUrl,
      blob,
      duration: s.duration,
      createdAt: Date.now(),
      size: blob.size,
    };

    Promise.resolve()
      .then(() => RecordingStore.add(record))
      .then((saved) => {
        s.resolveStop(saved && typeof saved === 'object' ? saved : record);
      })
      .catch((e) => {
        lastError = e && e.message ? e.message : String(e);
        s.rejectStop(e);
      });
  }

  function finalize(s) {
    if (s.finalizing) return s.done;
    s.finalizing = true;
    clearInterval(s.timer);
    s.timer = null;
    s.duration = Math.floor((Date.now() - s.startedAt) / 1000);
    s.done = new Promise((resolve, reject) => {
      s.resolveStop = resolve;
      s.rejectStop = reject;
    });
    try {
      if (s.recorder.state === 'inactive') finish(s);
      else s.recorder.stop();
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
      finish(s);
    }
    return s.done;
  }

  // meta: { name, url, streamUrl } — streamUrl 为真实音频流地址（HLS 时为 m3u8）
  async function start(audioEl, meta) {
    lastError = null;
    const streamUrl = (meta && meta.streamUrl) || audioEl.currentSrc || audioEl.src;
    const corsOk = await checkCors(streamUrl);
    if (!corsOk) {
      lastError = CORS_MESSAGE;
      throw new Error(CORS_MESSAGE);
    }

    if (session) await cancel();

    let stream;
    try {
      stream = audioEl.captureStream ? audioEl.captureStream() : audioEl.mozCaptureStream();
    } catch (err) {
      lastError = '无法捕获音频轨道：' + (err && err.message ? err.message : String(err));
      throw new Error(lastError);
    }
    if (!stream || typeof stream.getAudioTracks !== 'function' || stream.getAudioTracks().length === 0) {
      stopTracks(stream);
      lastError = '无法捕获音频轨道（浏览器不支持或媒体未加载）';
      throw new Error(lastError);
    }
    // 被污染的音轨 mute 属性可能为 true，或 readyState 为 ended
    if (stream.getAudioTracks().some((t) => t.muted || t.readyState === 'ended')) {
      stopTracks(stream);
      lastError = '音频轨道受跨域保护，无法录制（需电台支持 CORS 或使用代理）';
      throw new Error(lastError);
    }

    const mimeType = pickMimeType();
    let recorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch (err) {
      stopTracks(stream);
      lastError = '录音器初始化失败：' + (err && err.message ? err.message : String(err));
      throw new Error(lastError);
    }

    const chunks = [];
    const startedAt = Date.now();
    const s = {
      recorder,
      stream,
      streamUrl,
      chunks,
      mimeType,
      meta,
      startedAt,
      duration: 0,
      timer: null,
      save: false,
      recordError: null,
      finalizing: false,
      finished: false,
      done: null,
      resolveStop: null,
      rejectStop: null,
    };

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    recorder.onerror = (e) => {
      s.recordError = (e && e.error && e.error.message) || '录音过程中出错';
      lastError = s.recordError;
      finalize(s);
    };
    recorder.onstop = () => finish(s);

    s.timer = setInterval(() => {
      s.duration = Math.floor((Date.now() - startedAt) / 1000);
      if (typeof RadioRecorder.onTick === 'function') RadioRecorder.onTick(s.duration);
    }, 1000);

    session = s;
    try {
      recorder.start(1000);
    } catch (err) {
      session = null;
      clearInterval(s.timer);
      s.timer = null;
      stopTracks(stream);
      lastError = err && err.message ? err.message : String(err);
      throw new Error(lastError);
    }
    if (typeof RadioRecorder.onTick === 'function') RadioRecorder.onTick(0);
  }

  function stop() {
    if (!session || session.recordError) {
      const e = session && session.recordError;
      const s = session;
      if (s) { s.save = false; return finalize(s).then(() => { throw new Error(e || '录音失败'); }); }
      return Promise.resolve(null);
    }
    const s = session;
    s.save = true;
    return finalize(s);
  }

  function cancel() {
    if (!session) return Promise.resolve();
    const s = session;
    s.save = false;
    return finalize(s).catch(() => {});
  }

  function isRecording() {
    return !!session;
  }

  window.RadioRecorder = {
    onTick: noop,
    get lastError() { return lastError; },
    isSupported,
    checkCors,
    start,
    stop,
    cancel,
    isRecording,
  };
})();
