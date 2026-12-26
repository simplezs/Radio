/* 本地收藏与录音存储（无模块，直接暴露 FavoritesStore / RecordingStore 全局对象） */
(() => {
  'use strict';

  // ---------- 收藏：localStorage ----------
  const FAV_KEY = 'my_radio_favorites';

  function urlKey(value) {
    return String(value == null ? '' : value).trim().toLowerCase();
  }

  function keysOf(station) {
    return [urlKey(station.url), urlKey(station.url_resolved)].filter(Boolean);
  }

  function normalizeStation(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const name = String(raw.name == null ? '' : raw.name).trim();
    const url = String(raw.url == null ? '' : raw.url).trim();
    if (!name || !url) return null;
    return {
      ...raw,
      stationuuid: raw.stationuuid == null ? '' : String(raw.stationuuid),
      name,
      url,
      url_resolved: String(raw.url_resolved == null || raw.url_resolved === '' ? url : raw.url_resolved).trim(),
      country: raw.country == null ? '' : String(raw.country),
      tags: raw.tags == null ? '' : String(raw.tags),
      codec: raw.codec == null ? '' : String(raw.codec),
      bitrate: Number(raw.bitrate) || 0,
      votes: Number(raw.votes) || 0,
      clickcount: Number(raw.clickcount) || 0,
    };
  }

  function isLegacyEntry(raw) {
    return !raw || typeof raw !== 'object' || Array.isArray(raw) ||
      !('stationuuid' in raw) || !('url_resolved' in raw);
  }

  function readFavorites() {
    try {
      const text = localStorage.getItem(FAV_KEY);
      if (!text) return [];
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      return [];
    }
  }

  function saveFavorites(list) {
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify(list));
    } catch (err) {
      // 隐私模式或配额不足时忽略写入失败，仍返回内存中的结果
    }
  }

  function conflicts(list, station, ignoreIndex) {
    const target = keysOf(station);
    if (!target.length) return false;
    return list.some((item, i) =>
      i !== ignoreIndex && keysOf(item).some((k) => target.includes(k)));
  }

  const FavoritesStore = {
    getAll() {
      const raw = readFavorites();
      const result = [];
      let migrated = false;
      for (const item of raw) {
        const station = normalizeStation(item);
        if (!station || isLegacyEntry(item) || conflicts(result, station, -1)) {
          migrated = true;
          if (!station) continue;
        }
        result.push(station);
      }
      if (migrated) saveFavorites(result);
      return result;
    },

    add(station) {
      const normalized = normalizeStation(station);
      if (!normalized) return false;
      const list = FavoritesStore.getAll();
      if (conflicts(list, normalized, -1)) return false;
      list.push(normalized);
      saveFavorites(list);
      return true;
    },

    remove(url) {
      const key = urlKey(url);
      if (!key) return;
      const list = FavoritesStore.getAll().filter((s) => !keysOf(s).includes(key));
      saveFavorites(list);
    },

    update(url, station) {
      const key = urlKey(url);
      const normalized = normalizeStation(station);
      if (!key || !normalized) return;
      const list = FavoritesStore.getAll();
      const index = list.findIndex((s) => keysOf(s).includes(key));
      if (index === -1) return;
      list[index] = normalized;
      saveFavorites(list);
    },

    exportJSON() {
      return JSON.stringify(FavoritesStore.getAll(), null, 2);
    },

    importJSON(text) {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) throw new Error('导入内容不是电台数组');
      const list = FavoritesStore.getAll();
      let added = 0;
      let skipped = 0;
      for (const item of parsed) {
        const station = normalizeStation(item);
        if (!station || conflicts(list, station, -1)) {
          skipped++;
          continue;
        }
        list.push(station);
        added++;
      }
      if (added) saveFavorites(list);
      return { added, skipped };
    },
  };

  // ---------- 录音：IndexedDB ----------
  const DB_NAME = 'radio-web-db';
  const DB_VERSION = 1;
  const STORE_NAME = 'recordings';
  let dbPromise = null;

  function openDB() {
    if (typeof indexedDB === 'undefined' || !indexedDB) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
      let request;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        dbPromise = null;
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        let store;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        } else {
          store = request.transaction.objectStore(STORE_NAME);
        }
        if (!store.indexNames.contains('createdAt')) {
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      request.onerror = () => { dbPromise = null; resolve(null); };
      request.onblocked = () => { dbPromise = null; resolve(null); };
    });
    return dbPromise;
  }

  function runTx(db, mode, action) {
    return new Promise((resolve, reject) => {
      let transaction;
      let request;
      try {
        transaction = db.transaction(STORE_NAME, mode);
        request = action(transaction.objectStore(STORE_NAME));
      } catch (err) {
        reject(err);
        return;
      }
      let result;
      if (request) {
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => reject(request.error || new Error('IndexedDB 请求失败'));
      }
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error || new Error('IndexedDB 事务失败'));
      transaction.onabort = () => reject(transaction.error || new Error('IndexedDB 事务中止'));
    });
  }

  function makeId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return 'rec_' + crypto.randomUUID();
    }
    return 'rec_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
  }

  function createdAtValue(record) {
    const v = record && record.createdAt;
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    if (typeof v === 'string') {
      const n = Date.parse(v);
      return Number.isNaN(n) ? 0 : n;
    }
    return 0;
  }

  const RecordingStore = {
    async add(record) {
      const db = await openDB();
      if (!db) return;
      if (!record || typeof record !== 'object') return;
      const rec = {
        ...record,
        id: record.id || makeId(),
        createdAt: record.createdAt != null ? record.createdAt : Date.now(),
        size: record.size != null ? record.size : (record.blob && record.blob.size) || 0,
      };
      // 调用方（recorder.js）会复用传入对象，回填生成的 id 便于后续按 id 回放/删除
      record.id = rec.id;
      record.createdAt = rec.createdAt;
      record.size = rec.size;
      await runTx(db, 'readwrite', (store) => store.put(rec));
    },

    async getAll() {
      const db = await openDB();
      if (!db) return [];
      const list = await runTx(db, 'readonly', (store) => store.getAll());
      return (Array.isArray(list) ? list : [])
        .sort((a, b) => createdAtValue(b) - createdAtValue(a));
    },

    async get(id) {
      const db = await openDB();
      if (!db) return undefined;
      return runTx(db, 'readonly', (store) => store.get(id));
    },

    async remove(id) {
      const db = await openDB();
      if (!db) return;
      await runTx(db, 'readwrite', (store) => store.delete(id));
    },

    async usage() {
      try {
        if (typeof navigator !== 'undefined' && navigator.storage &&
            typeof navigator.storage.estimate === 'function') {
          const est = await navigator.storage.estimate();
          return { usage: Number(est.usage) || 0, quota: Number(est.quota) || 0 };
        }
      } catch (err) {
        // 估算失败时返回零值
      }
      return { usage: 0, quota: 0 };
    },
  };

  const root = typeof window !== 'undefined' ? window : globalThis;
  root.FavoritesStore = FavoritesStore;
  root.RecordingStore = RecordingStore;
})();
