/* 全球网络电台 - 录音模块（依赖 RecordingStore，见 storage.js） */
(() => {
  'use strict';

  const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
  const CORS_MESSAGE = '该电台流不允许跨域录制（CORS 限制），无法录音';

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

  // 用带 Range 的 CORS 请求探测该流是否允许跨域读取；忽略 Range 的服务只要响应 ok 也算可录
  async function checkCors(url) {
    if (!url) return false;
    try {
      const response = await fetch(url, {
        mode: 'cors',
        headers: { Range: 'bytes=0-0' },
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

    if (!s.save || !s.chunks.length) {
      s.resolveStop(null);
      return;
    }

    const blob = new Blob(s.chunks, { type: s.mimeType || 'audio/webm' });
    const record = {
      stationName: s.meta && s.meta.name,
      stationUrl: s.meta && s.meta.url,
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
      .catch((err) => {
        lastError = err && err.message ? err.message : String(err);
        s.rejectStop(err);
      });
  }

  // 统一收尾：停止计时器与轨道，等 MediaRecorder 的 onstop 完成后再结算 Promise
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

  async function start(audioEl, meta) {
    lastError = null;
    const url = audioEl.currentSrc || audioEl.src;
    const corsOk = await checkCors(url);
    if (!corsOk) {
      lastError = CORS_MESSAGE;
      throw new Error(CORS_MESSAGE);
    }

    // 同一元素的 captureStream 会复用原流，先等上一次会话彻底结束再捕获
    if (session) await cancel();

    let stream;
    try {
      stream = audioEl.captureStream ? audioEl.captureStream() : audioEl.mozCaptureStream();
    } catch (err) {
      lastError = err && err.message ? err.message : '无法捕获音频轨道';
      throw new Error(lastError);
    }
    if (!stream || typeof stream.getAudioTracks !== 'function' || stream.getAudioTracks().length === 0) {
      stopTracks(stream);
      lastError = '无法捕获音频轨道';
      throw new Error(lastError);
    }

    const mimeType = pickMimeType();
    let recorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch (err) {
      stopTracks(stream);
      lastError = err && err.message ? err.message : String(err);
      throw new Error(lastError);
    }

    const chunks = [];
    const startedAt = Date.now();
    const s = {
      recorder,
      stream,
      chunks,
      mimeType,
      meta,
      startedAt,
      duration: 0,
      timer: null,
      save: false,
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
      lastError = (e && e.error && e.error.message) || '录音出错';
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
    if (!session) return Promise.resolve(null);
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
