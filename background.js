/**
 * 自动翻译界面 · background service worker
 * 职责：统一发起翻译请求（避开页面 CORS 限制）、引擎调度、右键菜单、快捷键。
 */

const SETTINGS_KEY = 'att_settings';
const SEP = '\n@@ATTSEP@@\n';

const DEFAULTS = {
  engine: 'auto',                 // auto | google | mymemory | deepl | openai
  targetLang: 'zh-CN',            // zh-CN | zh-TW
  autoAll: false,                 // 所有英文页面自动翻译
  autoSites: [],                  // 自动翻译的站点白名单
  translateAttrs: true,           // 是否翻译 title / placeholder 等属性
  deeplKey: '',
  openaiBase: 'https://api.openai.com/v1',
  openaiKey: '',
  openaiModel: 'gpt-4o-mini'
};

/* ------------------------------------------------------------------ 设置 */

async function getSettings() {
  const res = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULTS, ...(res[SETTINGS_KEY] || {}) };
}

chrome.runtime.onInstalled.addListener(async () => {
  const res = await chrome.storage.local.get(SETTINGS_KEY);
  if (!res[SETTINGS_KEY]) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: DEFAULTS });
  }
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({ id: 'att-translate', title: '翻译此页面为中文', contexts: ['page', 'selection'] });
      chrome.contextMenus.create({ id: 'att-restore', title: '还原原文', contexts: ['page'] });
    });
  } catch (e) {
    console.warn('[自动翻译] 创建右键菜单失败', e);
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || !tab.id) return;
  if (info.menuItemId === 'att-restore') {
    sendToTab(tab.id, { type: 'ATT_RESTORE_PAGE' });
  } else if (info.menuItemId === 'att-translate') {
    sendToTab(tab.id, { type: 'ATT_TRANSLATE_PAGE' });
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-page-translate') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id) sendToTab(tab.id, { type: 'ATT_TOGGLE' });
});

/** 给页面发消息；页面还没挂上内容脚本时补注入一次 */
async function sendToTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (e) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (e2) {
      console.warn('[自动翻译] 无法与页面通信', e2 && e2.message);
      return null;
    }
  }
}

/* -------------------------------------------------------------- 消息入口 */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'ATT_TRANSLATE') {
    handleTranslate(msg)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: (e && e.message) || '翻译失败' }));
    return true;
  }
  if (msg && msg.type === 'ATT_TEST_ENGINE') {
    testEngine(msg)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: (e && e.message) || '测试失败' }));
    return true;
  }
  return false;
});

async function handleTranslate(msg) {
  const settings = await getSettings();
  const texts = (msg.texts || []).map((t) => String(t));
  if (!texts.length) return { ok: true, results: [] };

  const engine = msg.engine || settings.engine || 'auto';
  const target = msg.target || settings.targetLang || 'zh-CN';

  if (engine === 'deepl' && !String(settings.deeplKey || '').trim()) {
    return { ok: false, error: '还没填 DeepL API Key' };
  }
  if (engine === 'openai' && !String(settings.openaiKey || '').trim()) {
    return { ok: false, error: '还没填大模型 API Key' };
  }

  const chain = engine === 'auto' ? (googleRecentlyFailed() ? ['mymemory'] : ['google', 'mymemory']) : [engine];
  let lastError = null;
  for (const name of chain) {
    try {
      const results = await translateWith(name, texts, target, settings);
      if (Array.isArray(results) && results.length === texts.length) {
        return { ok: true, engine: name, results };
      }
      lastError = new Error(name + ' 返回条数不匹配');
    } catch (e) {
      lastError = e;
      if (name === 'google') markGoogleFailed();
      console.warn('[自动翻译] 引擎失败', name, e && e.message);
    }
  }
  return { ok: false, error: (lastError && lastError.message) || '没有可用的翻译引擎' };
}

/** 记住 Google 直连失败，10 分钟内不再重试，避免每批都等超时 */
let googleFailedAt = 0;

function markGoogleFailed() {
  googleFailedAt = Date.now();
}

function googleRecentlyFailed() {
  return googleFailedAt && Date.now() - googleFailedAt < 10 * 60 * 1000;
}

async function testEngine(msg) {
  const settings = await getSettings();
  const engine = msg.engine || settings.engine || 'auto';
  const chain = engine === 'auto' ? (googleRecentlyFailed() ? ['mymemory'] : ['google', 'mymemory']) : [engine];
  for (const name of chain) {
    try {
      const out = await translateWith(name, ['Settings saved successfully'], 'zh-CN', settings);
      if (out && out[0]) return { ok: true, engine: name, sample: out[0] };
    } catch (e) {
      /* 继续试下一个 */
    }
  }
  return { ok: false, error: '所选引擎不可用，检查网络或 Key' };
}

/* ---------------------------------------------------------------- 引擎层 */

function translateWith(name, texts, target, settings) {
  switch (name) {
    case 'google':
      return googleTranslate(texts, target);
    case 'mymemory':
      return myMemoryTranslate(texts, target);
    case 'deepl':
      return deeplTranslate(texts, settings.deeplKey);
    case 'openai':
      return openaiTranslate(texts, target, settings);
    default:
      return Promise.reject(new Error('未知引擎：' + name));
  }
}

function langCode(target) {
  return target === 'zh-TW' ? 'zh-TW' : 'zh-CN';
}

/** Google 免费接口：无需 Key，支持批量（用分隔符拼接后拆回） */
async function googleTranslate(texts, target) {
  const out = [];
  for (let i = 0; i < texts.length; i += 6) {
    const batch = texts.slice(i, i + 6);
    const tooLong = batch.some((t) => t.length > 1200);
    if (tooLong) {
      for (const t of batch) out.push(await googleOne(t, target));
      continue;
    }
    const joined = batch.join(SEP);
    const url =
      'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=' +
      encodeURIComponent(langCode(target)) +
      '&dt=t&q=' +
      encodeURIComponent(joined);
    const data = await fetchJson(url, null, 4000);
    const full = (data && data[0] ? data[0] : []).map((seg) => (seg && seg[0]) || '').join('');
    const parts = full.split(/@@ATTSEP@@/);
    if (parts.length === batch.length) {
      out.push(...parts.map((p) => p.trim()));
    } else {
      // 分隔符被翻译打乱，退回单条请求
      for (const t of batch) out.push(await googleOne(t, target));
    }
  }
  return out;
}

async function googleOne(text, target) {
  const url =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=' +
    encodeURIComponent(langCode(target)) +
    '&dt=t&q=' +
    encodeURIComponent(text);
  const data = await fetchJson(url, null, 4000);
  const full = (data && data[0] ? data[0] : []).map((seg) => (seg && seg[0]) || '').join('');
  if (!full) throw new Error('Google 返回为空');
  return full;
}

/** MyMemory 免费接口：单条上限较短，只适合做兜底；小并发避免整页太慢 */
async function myMemoryTranslate(texts, target) {
  const out = new Array(texts.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < texts.length) {
      const index = cursor++;
      out[index] = await myMemoryOne(texts[index], target);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return out;
}

async function myMemoryOne(text, target) {
  const q = text.slice(0, 480);
  const url =
    'https://api.mymemory.translated.net/get?q=' +
    encodeURIComponent(q) +
    '&langpair=' +
    encodeURIComponent('en|' + langCode(target));
  const data = await fetchJson(url, null, 12000);
  const res = data && data.responseData && data.responseData.translatedText;
  if (!res) throw new Error('MyMemory 无返回');
  return String(res);
}

/** DeepL：Key 以 :fx 结尾的是免费版接口 */
async function deeplTranslate(texts, key) {
  const k = String(key || '').trim();
  const base = k.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
  const data = await fetchJson(
    base + '/v2/translate',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'DeepL-Auth-Key ' + k
      },
      body: JSON.stringify({ text: texts, target_lang: 'ZH' })
    },
    20000
  );
  const list = (data && data.translations) || [];
  if (list.length !== texts.length) throw new Error('DeepL 返回条数异常');
  return list.map((t) => t.text);
}

/** 任意 OpenAI 兼容接口（OpenAI / DeepSeek / 本地 vLLM 等） */
async function openaiTranslate(texts, target, settings) {
  const base = String(settings.openaiBase || DEFAULTS.openaiBase).replace(/\/+$/, '');
  const langName = target === 'zh-TW' ? '繁体中文' : '简体中文';
  const body = {
    model: settings.openaiModel || DEFAULTS.openaiModel,
    temperature: 0,
    messages: [
      {
        role: 'system',
        content:
          '你是网页界面翻译引擎。把用户给出的 JSON 字符串数组逐条翻译成' +
          langName +
          '；保持占位符（如 {0}、%s、$1、{{name}}）原样，不要翻译代码、URL、邮箱；只输出与输入等长的 JSON 字符串数组，不要解释、不要代码块。'
      },
      { role: 'user', content: JSON.stringify(texts) }
    ]
  };
  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + String(settings.openaiKey || '').trim()
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error('大模型接口 HTTP ' + res.status + ' ' + detail.slice(0, 120));
  }
  const data = await res.json();
  const content = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
  const match = content.match(/\[[\s\S]*\]/);
  let arr;
  try {
    arr = JSON.parse(match ? match[0] : content);
  } catch (e) {
    throw new Error('大模型返回不是合法 JSON');
  }
  if (!Array.isArray(arr)) throw new Error('大模型返回格式异常');
  return texts.map((t, i) => (typeof arr[i] === 'string' && arr[i].trim() ? arr[i] : t));
}

/* ---------------------------------------------------------------- 工具 */

async function fetchJson(url, options, timeout = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { ...(options || {}), signal: controller.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('请求超时');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
