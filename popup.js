/** 自动翻译界面 · popup 逻辑 */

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

const $ = (id) => document.getElementById(id);

let settings = { ...DEFAULTS };
let currentTab = null;
let saveTimer = null;

/* ---------------------------------------------------------------- 初始化 */

async function init() {
  const res = await chrome.storage.local.get(SETTINGS_KEY);
  settings = { ...DEFAULTS, ...((res && res[SETTINGS_KEY]) || {}) };

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || null;
  $('host').textContent = currentTab && currentTab.url ? safeHost(currentTab.url) : '当前页面不可用';

  render();

  const autoSite = $('autoSite');
  autoSite.checked = (settings.autoSites || []).includes(hostOf(currentTab));
  autoSite.addEventListener('change', () => {
    const host = hostOf(currentTab);
    if (!host) return;
    const list = new Set(settings.autoSites || []);
    if (autoSite.checked) list.add(host);
    else list.delete(host);
    settings.autoSites = [...list];
    persist();
  });

  $('translate').addEventListener('click', onTranslate);
  $('restore').addEventListener('click', onRestore);

  ['engine', 'targetLang', 'deeplKey', 'openaiBase', 'openaiModel', 'openaiKey'].forEach((id) => {
    const el = $(id);
    el.addEventListener('input', onFieldChange);
    el.addEventListener('change', onFieldChange);
  });

  ['autoAll', 'translateAttrs'].forEach((id) => {
    $(id).addEventListener('change', onFieldChange);
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'ATT_PROGRESS' && msg.stats) {
      const s = msg.stats;
      setStatus(`翻译中… 已处理 ${s.text + s.attr} 处${s.failed ? `，${s.failed} 处失败` : ''}`);
    }
  });

  refreshStatus();
}

function safeHost(url) {
  try {
    return new URL(url).hostname || url;
  } catch (e) {
    return url;
  }
}

function hostOf(tab) {
  if (!tab || !/^https?:|^file:/.test(tab.url || '')) return '';
  return safeHost(tab.url);
}

/* ------------------------------------------------------------------ 渲染 */

function render() {
  $('engine').value = settings.engine || 'auto';
  $('targetLang').value = settings.targetLang || 'zh-CN';
  $('deeplKey').value = settings.deeplKey || '';
  $('openaiBase').value = settings.openaiBase || DEFAULTS.openaiBase;
  $('openaiModel').value = settings.openaiModel || DEFAULTS.openaiModel;
  $('openaiKey').value = settings.openaiKey || '';
  $('autoAll').checked = !!settings.autoAll;
  $('translateAttrs').checked = settings.translateAttrs !== false;
  togglePanels();
}

function togglePanels() {
  const engine = $('engine').value;
  $('deeplBox').classList.toggle('hidden', engine !== 'deepl');
  $('openaiBox').classList.toggle('hidden', engine !== 'openai');
}

/* ------------------------------------------------------------------ 保存 */

function onFieldChange() {
  settings.engine = $('engine').value;
  settings.targetLang = $('targetLang').value;
  settings.deeplKey = $('deeplKey').value.trim();
  settings.openaiBase = $('openaiBase').value.trim() || DEFAULTS.openaiBase;
  settings.openaiModel = $('openaiModel').value.trim() || DEFAULTS.openaiModel;
  settings.openaiKey = $('openaiKey').value.trim();
  settings.autoAll = $('autoAll').checked;
  settings.translateAttrs = $('translateAttrs').checked;
  togglePanels();
  persist();
}

function persist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  }, 200);
}

/* ------------------------------------------------------------ 页面操作 */

function sendToTab(message) {
  return new Promise((resolve) => {
    if (!currentTab || !currentTab.id) return resolve(null);
    chrome.tabs.sendMessage(currentTab.id, message, (resp) => {
      if (chrome.runtime.lastError) return resolve(null);
      resolve(resp);
    });
  });
}

async function onTranslate() {
  $('translate').disabled = true;
  setStatus('正在翻译…页面量大时要等一会儿');
  const resp = await sendToTab({ type: 'ATT_TRANSLATE_PAGE' });
  $('translate').disabled = false;
  if (!resp) return setStatus('这个页面不支持翻译（浏览器内置页 / 扩展商店页）', 'err');
  if (!resp.ok) return setStatus('翻译失败：' + (resp.error || '未知错误'), 'err');
  const total = resp.count || 0;
  setStatus(`完成，共翻译 ${total} 处${resp.failed ? `，${resp.failed} 处失败可重试` : ''}`, 'ok');
}

async function onRestore() {
  const resp = await sendToTab({ type: 'ATT_RESTORE_PAGE' });
  if (!resp) return setStatus('当前页面没有可还原的内容');
  setStatus('已还原原文', 'ok');
}

async function refreshStatus() {
  const resp = await sendToTab({ type: 'ATT_STATUS' });
  if (!resp) {
    setStatus('这个页面不支持翻译（浏览器内置页 / 扩展商店页）');
    return;
  }
  if (resp.translated) {
    const s = resp.stats || { text: 0, attr: 0, failed: 0 };
    setStatus(`本页已翻译 ${s.text + s.attr} 处${s.failed ? `，${s.failed} 处失败` : ''}`, 'ok');
  } else {
    setStatus('按「翻译此页面」或 Alt+T 开始');
  }
}

function setStatus(text, kind) {
  const el = $('status');
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

init();
