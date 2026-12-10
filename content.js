/**
 * 自动翻译界面 · content script
 * 扫描页面文本节点与常用属性，分批送翻译，原地替换；支持动态内容、一键还原。
 */

(() => {
  'use strict';

  if (window.__attInjected) return;
  window.__attInjected = true;

  const SETTINGS_KEY = 'att_settings';
  const DEFAULTS = {
    engine: 'auto',
    targetLang: 'zh-CN',
    autoAll: false,
    autoSites: [],
    translateAttrs: true,
    deeplKey: '',
    openaiBase: 'https://api.openai.com/v1',
    openaiKey: '',
    openaiModel: 'gpt-4o-mini'
  };

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'CODE', 'PRE', 'KBD', 'SAMP', 'VAR',
    'SVG', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO', 'MATH',
    'HEAD', 'TITLE', 'LINK', 'META', 'INPUT'
  ]);
  const SKIP_SELECTOR =
    'code, pre, kbd, samp, var, textarea, [translate="no"], .notranslate, .no-translate, [contenteditable="true"], [data-att-skip]';
  const ATTR_NAMES = ['placeholder', 'title', 'alt', 'aria-label'];
  const ATTR_SELECTOR = ATTR_NAMES.map((a) => '[' + a + ']').join(',');

  let settings = { ...DEFAULTS };
  let running = false;
  let pageTranslated = false;
  let observer = null;
  let pending = new Set();
  let debounceTimer = null;

  const textOriginals = new WeakMap();
  const attrOriginals = new WeakMap();
  const cache = new Map();
  const stats = { text: 0, attr: 0, failed: 0 };

  /* ------------------------------------------------------------ 设置 */

  function loadSettings() {
    return new Promise((resolve) => {
      chrome.storage.local.get(SETTINGS_KEY, (res) => {
        settings = { ...DEFAULTS, ...((res && res[SETTINGS_KEY]) || {}) };
        resolve(settings);
      });
    });
  }

  function shouldAutoTranslate() {
    if (!settings.autoAll && !(settings.autoSites || []).includes(location.hostname)) return false;
    return looksEnglishPage();
  }

  /** 粗判页面是否以英文为主，避免中文站重复翻译 */
  function looksEnglishPage() {
    const lang = (document.documentElement.getAttribute('lang') || '').toLowerCase();
    if (lang.startsWith('zh')) return false;
    const sample = (document.body ? document.body.innerText : '').slice(0, 6000);
    const latin = (sample.match(/[A-Za-z]/g) || []).length;
    const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
    if (latin < 40) return false;
    return cjk <= latin * 0.3;
  }

  /* ------------------------------------------------------------ 判断 */

  function worthTranslating(text) {
    const t = text.trim();
    if (t.length < 2) return false;
    const letters = (t.match(/[A-Za-z]/g) || []).length;
    if (letters < 2) return false;
    const cjk = (t.match(/[\u4e00-\u9fff]/g) || []).length;
    if (cjk > letters) return false;
    if (/^[\d\s\p{P}\p{S}]+$/u.test(t)) return false;
    if (/^(https?:\/\/|mailto:|tel:)/i.test(t)) return false;
    return true;
  }

  /* ------------------------------------------------------------ 采集 */

  function collectJobs(root, jobs) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      pushTextJob(root, jobs);
      return;
    }
    if (
      root.nodeType !== Node.ELEMENT_NODE &&
      root.nodeType !== Node.DOCUMENT_NODE &&
      root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE
    ) {
      return;
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
        if (parent.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
        if (textOriginals.has(node)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let node;
    while ((node = walker.nextNode())) pushTextJob(node, jobs);

    if (settings.translateAttrs) collectAttrJobs(root, jobs);
  }

  function pushTextJob(node, jobs) {
    if (textOriginals.has(node)) return;
    const raw = node.nodeValue;
    if (!raw) return;
    const text = raw.trim();
    if (!worthTranslating(text)) return;

    const lead = raw.slice(0, raw.indexOf(text));
    const trail = raw.slice(raw.indexOf(text) + text.length);

    jobs.push({
      kind: 'text',
      text,
      apply(translated) {
        textOriginals.set(node, raw);
        node.nodeValue = lead + translated + trail;
      }
    });
  }

  function collectAttrJobs(root, jobs) {
    const elements = [];
    if (root.nodeType === Node.ELEMENT_NODE) {
      if (root.matches(ATTR_SELECTOR)) elements.push(root);
      if (root.querySelectorAll) elements.push(...root.querySelectorAll(ATTR_SELECTOR));
    } else if (root.querySelectorAll) {
      elements.push(...root.querySelectorAll(ATTR_SELECTOR));
    }

    for (const el of elements) {
      const scope = el.closest(SKIP_SELECTOR);
      if (scope && scope !== el) continue;
      const stored = attrOriginals.get(el) || {};
      for (const name of ATTR_NAMES) {
        if (stored[name] !== undefined) continue;
        const value = el.getAttribute(name);
        if (!value) continue;
        const text = value.trim();
        if (!worthTranslating(text)) continue;
        jobs.push({
          kind: 'attr',
          text,
          apply(translated) {
            const map = attrOriginals.get(el) || {};
            if (map[name] === undefined) map[name] = value;
            attrOriginals.set(el, map);
            el.setAttribute(name, value.trim() === value ? translated : value.replace(text, translated));
          }
        });
      }
    }
  }

  /* ------------------------------------------------------------ 执行 */

  function requestTranslate(texts) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        { type: 'ATT_TRANSLATE', texts, target: settings.targetLang, engine: settings.engine },
        (resp) => {
          const err = chrome.runtime.lastError;
          if (err) return reject(new Error(err.message));
          if (!resp) return reject(new Error('后台无响应'));
          if (!resp.ok) return reject(new Error(resp.error || '翻译失败'));
          resolve(resp.results || []);
        }
      );
    });
  }

  async function runJobs(jobs) {
    if (!jobs.length) return;
    const chunks = [];
    let current = [];
    let length = 0;
    for (const job of jobs) {
      if (current.length && (current.length >= 12 || length + job.text.length > 1200)) {
        chunks.push(current);
        current = [];
        length = 0;
      }
      current.push(job);
      length += job.text.length;
    }
    if (current.length) chunks.push(current);

    let cursor = 0;
    const worker = async () => {
      while (cursor < chunks.length) {
        const chunk = chunks[cursor++];
        await translateChunk(chunk);
      }
    };
    await Promise.all([worker(), worker()]);
    reportProgress();
  }

  async function translateChunk(chunk) {
    const texts = chunk.map((job) => job.text);
    const results = new Array(texts.length).fill(null);
    const missing = [];

    texts.forEach((text, i) => {
      if (cache.has(text)) results[i] = cache.get(text);
      else missing.push(i);
    });

    if (missing.length) {
      try {
        const out = await requestTranslate(missing.map((i) => texts[i]));
        missing.forEach((index, k) => {
          const value = out[k];
          if (typeof value === 'string' && value.trim()) {
            cache.set(texts[index], value);
            results[index] = value;
          } else {
            stats.failed++;
          }
        });
      } catch (e) {
        stats.failed += missing.length;
        console.warn('[自动翻译] 翻译失败：', e.message);
        return;
      }
    }

    chunk.forEach((job, i) => {
      const value = results[i];
      if (!value) return;
      try {
        job.apply(value);
        if (job.kind === 'text') stats.text++;
        else stats.attr++;
      } catch (e) {
        stats.failed++;
      }
    });

    if (cache.size > 3000) cache.clear();
  }

  async function translatePage() {
    if (running) return { ok: false, error: '正在翻译中，请稍候' };
    running = true;
    const jobs = [];
    try {
      collectJobs(document.body, jobs);
      await runJobs(jobs);
      pageTranslated = true;
      startObserver();
      return { ok: true, count: stats.text + stats.attr, failed: stats.failed };
    } finally {
      running = false;
    }
  }

  function restorePage() {
    let count = 0;
    if (document.body) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (textOriginals.has(node)) {
          node.nodeValue = textOriginals.get(node);
          textOriginals.delete(node);
          count++;
        }
      }
    }

    if (settings.translateAttrs) {
      for (const el of document.querySelectorAll(ATTR_SELECTOR)) {
        const map = attrOriginals.get(el);
        if (!map) continue;
        for (const [name, value] of Object.entries(map)) {
          el.setAttribute(name, value);
          count++;
        }
        attrOriginals.delete(el);
      }
    }

    stopObserver();
    pending.clear();
    pageTranslated = false;
    return count;
  }

  /* ------------------------------------------------------ 动态内容监听 */

  function startObserver() {
    if (observer || !document.body) return;
    observer = new MutationObserver((records) => {
      let dirty = false;
      for (const record of records) {
        if (record.type === 'characterData') {
          const parent = record.target.parentElement;
          if (!textOriginals.has(record.target) && parent && !parent.closest(SKIP_SELECTOR)) {
            pending.add(record.target);
            dirty = true;
          }
        } else {
          for (const node of record.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.TEXT_NODE) {
              pending.add(node);
              dirty = true;
            }
          }
        }
      }
      if (dirty) schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function stopObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  function schedule() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(drain, 600);
  }

  async function drain() {
    debounceTimer = null;
    const roots = [...pending];
    pending.clear();
    if (!roots.length) return;
    if (running) {
      roots.forEach((r) => pending.add(r));
      schedule();
      return;
    }
    const jobs = [];
    for (const root of roots) {
      if (root && root.isConnected) collectJobs(root, jobs);
    }
    if (!jobs.length) return;
    running = true;
    try {
      await runJobs(jobs);
    } finally {
      running = false;
      reportProgress();
    }
  }

  function reportProgress() {
    try {
      chrome.runtime.sendMessage(
        { type: 'ATT_PROGRESS', stats: { ...stats }, translated: pageTranslated },
        () => void chrome.runtime.lastError
      );
    } catch (e) {
      /* popup 未打开时忽略 */
    }
  }

  /* ------------------------------------------------------------ 通信 */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === 'ATT_STATUS') {
      sendResponse({ ok: true, translated: pageTranslated, stats: { ...stats }, busy: running });
      return false;
    }
    if (msg.type === 'ATT_TRANSLATE_PAGE') {
      translatePage()
        .then(sendResponse)
        .catch((e) => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (msg.type === 'ATT_RESTORE_PAGE') {
      sendResponse({ ok: true, count: restorePage() });
      return false;
    }
    if (msg.type === 'ATT_TOGGLE') {
      if (pageTranslated) {
        sendResponse({ ok: true, count: restorePage(), action: 'restore' });
      } else {
        translatePage()
          .then((r) => sendResponse({ ...r, action: 'translate' }))
          .catch((e) => sendResponse({ ok: false, error: e.message }));
      }
      return true;
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[SETTINGS_KEY]) return;
    const next = { ...DEFAULTS, ...(changes[SETTINGS_KEY].newValue || {}) };
    const engineChanged = next.engine !== settings.engine || next.targetLang !== settings.targetLang;
    settings = next;
    if (engineChanged && pageTranslated) cache.clear();
  });

  /* ------------------------------------------------------------ 启动 */

  (async () => {
    await loadSettings();
    if (shouldAutoTranslate()) {
      setTimeout(() => translatePage().catch(() => {}), 400);
    }
  })();
})();
