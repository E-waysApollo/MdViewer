'use strict';

/* global toastui */

const $ = (sel) => document.querySelector(sel);

const els = {
  viewerWrap: $('#viewer-wrap'),
  viewer: $('#viewer'),
  editorWrap: $('#editor-wrap'),
  editor: $('#editor'),
  welcome: $('#welcome'),
  drop: $('#drop-overlay'),
  base: $('#doc-base'),
  statusPath: $('#status-path'),
  statusInfo: $('#status-info'),
  btnPreview: $('#btn-preview'),
  modeButtons: document.querySelectorAll('.segmented [data-mode]'),
};

const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
const theme = isDark ? 'dark' : 'light';
document.documentElement.dataset.theme = theme;

const state = {
  path: null, // абсолютный путь к файлу или null для нового документа
  name: 'Без названия.md',
  dirUrl: null,
  eol: '\r\n',
  baseline: '', // текст на момент последней загрузки/сохранения
  dirty: false,
  mode: 'view', // view | wysiwyg | markdown
  hasDoc: false,
  previewStyle: 'vertical',
};

// ---------- Редактор и просмотрщик ----------

const editor = new toastui.Editor({
  el: els.editor,
  height: '100%',
  initialEditType: 'markdown',
  previewStyle: state.previewStyle,
  hideModeSwitch: true,
  language: 'ru-RU',
  theme,
  usageStatistics: false,
  autofocus: false,
  events: {
    change: () => {
      updateDirty();
      scheduleOutlineRefresh();
    },
  },
});

const viewer = toastui.Editor.factory({
  el: els.viewer,
  viewer: true,
  initialValue: '',
  theme,
  usageStatistics: false,
});

function getMarkdown() {
  return editor.getMarkdown();
}

function updateDirty() {
  const dirty = state.hasDoc && getMarkdown() !== state.baseline;
  if (dirty !== state.dirty) {
    state.dirty = dirty;
    window.api.setDirty(dirty);
    updateTitle();
  }
  updateStatusInfo();
}

function setClean() {
  state.baseline = getMarkdown();
  state.dirty = false;
  window.api.setDirty(false);
  updateTitle();
  updateStatusInfo();
}

function updateTitle() {
  const title = state.hasDoc ? `${state.dirty ? '● ' : ''}${state.name} — MD Viewer` : 'MD Viewer';
  document.title = title;
  window.api.setTitle(title);
  els.statusPath.textContent = state.hasDoc ? state.path || 'Новый документ (не сохранён)' : '';
}

function updateStatusInfo() {
  if (!state.hasDoc) {
    els.statusInfo.textContent = '';
    return;
  }
  const text = getMarkdown();
  const words = (text.match(/[\p{L}\p{N}_'-]+/gu) || []).length;
  const modeName = { view: 'Просмотр', wysiwyg: 'Визуальный редактор', markdown: 'Markdown' }[state.mode];
  els.statusInfo.textContent = `${modeName} · слов: ${words} · символов: ${text.length}`;
}

function setDocBase(dirUrl) {
  state.dirUrl = dirUrl;
  // Относительные пути картинок и ссылок разрешаются от папки документа.
  els.base.href = dirUrl || new URL('./', location.href).href;
}

// ---------- Режимы ----------

function setMode(mode) {
  if (!state.hasDoc) return;
  const wasDirty = state.dirty;

  if (mode === 'view') {
    renderViewer();
    els.viewerWrap.classList.remove('hidden');
    els.editorWrap.classList.add('hidden');
  } else {
    els.viewerWrap.classList.add('hidden');
    els.editorWrap.classList.remove('hidden');
    if (editor.isWysiwygMode() !== (mode === 'wysiwyg')) {
      editor.changeMode(mode, true);
      // Переключение режима может нормализовать разметку — это не считается правкой.
      if (!wasDirty) state.baseline = getMarkdown();
    }
    editor.focus();
  }

  state.mode = mode;
  els.modeButtons.forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  els.btnPreview.classList.toggle('hidden', mode !== 'markdown');
  updateDirty();
  updateStatusInfo();
  setActiveHeading(-1);
  outline.lockUntil = 0;
  setTimeout(updateActiveHeading, 0);
}

function renderViewer() {
  viewer.setMarkdown(getMarkdown());
  addHeadingIds(els.viewer);
  buildOutline();
}

function slugify(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

function addHeadingIds(root) {
  const used = new Map();
  root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
    let slug = slugify(h.textContent);
    const n = used.get(slug) || 0;
    used.set(slug, n + 1);
    if (n) slug = `${slug}-${n}`;
    h.id = slug;
  });
}

// ---------- Навигация по заголовкам ----------

const HEADINGS = 'h1, h2, h3, h4, h5, h6';
const outline = {
  items: [], // { level, text, button }
  active: -1,
  lockUntil: 0, // пока идёт плавная прокрутка после клика, не трогаем подсветку
  timer: null,
};

const outlineEls = {
  list: $('#outline-list'),
  empty: $('#outline-empty'),
  toggle: $('#btn-outline'),
};

function headingText(el) {
  return el.textContent.replace(/\s+/g, ' ').trim();
}

// Список заголовков строим по отрисованному документу (просмотрщику) —
// так он совпадает с тем, как Markdown разбирает сам редактор.
function buildOutline() {
  const headings = [...els.viewer.querySelectorAll(HEADINGS)];
  const minLevel = Math.min(6, ...headings.map((h) => Number(h.tagName[1])));
  const frag = document.createDocumentFragment();

  outline.items = headings.map((h, i) => {
    const level = Number(h.tagName[1]);
    const text = headingText(h) || '(без названия)';
    const btn = document.createElement('button');
    btn.className = `outline-item level-${level}`;
    btn.style.paddingLeft = `${8 + (level - minLevel) * 14}px`;
    btn.textContent = text;
    btn.title = text;
    btn.addEventListener('click', () => goToHeading(i));
    frag.append(btn);
    return { level, text, button: btn };
  });

  outlineEls.list.replaceChildren(frag);
  outlineEls.empty.classList.toggle('hidden', !state.hasDoc || outline.items.length > 0);
  // Сохраняем подсветку при перестроении (например, во время правки текста).
  const prev = outline.active;
  outline.active = -1;
  if (prev >= 0 && prev < outline.items.length) setActiveHeading(prev);
  updateActiveHeading();
}

function scheduleOutlineRefresh() {
  clearTimeout(outline.timer);
  outline.timer = setTimeout(() => {
    if (!state.hasDoc) return;
    // В режиме редактирования просмотрщик скрыт, но обновляем его ради оглавления.
    viewer.setMarkdown(getMarkdown());
    addHeadingIds(els.viewer);
    buildOutline();
  }, 300);
}

// Элементы заголовков в активном режиме, в порядке документа.
function headingElementsForMode(mode) {
  if (mode === 'view') {
    return [...els.viewer.querySelectorAll(HEADINGS)].map((el) => ({ el, text: headingText(el) }));
  }
  if (mode === 'wysiwyg') {
    const pm = els.editor.querySelector('.toastui-editor-ww-container .ProseMirror');
    return pm ? [...pm.querySelectorAll(HEADINGS)].map((el) => ({ el, text: headingText(el) })) : [];
  }
  // Markdown: каждая строка — отдельный div внутри .ProseMirror.
  const pm = els.editor.querySelector('.toastui-editor-md-container .ProseMirror');
  if (!pm) return [];
  const lines = [...pm.children];
  const seen = new Set();
  const result = [];
  pm.querySelectorAll('.toastui-editor-md-heading').forEach((span) => {
    const line = span.closest('.ProseMirror > div');
    if (!line || seen.has(line)) return;
    seen.add(line);
    const raw = line.textContent;
    if (/^\s*(=+|-+)\s*$/.test(raw)) return; // подчёркивание setext-заголовка
    const text = raw.replace(/^\s*#{1,6}\s*/, '').replace(/\s+#+\s*$/, '').replace(/\s+/g, ' ').trim();
    result.push({ el: line, text, line: lines.indexOf(line) + 1 });
  });
  return result;
}

// Сопоставляем пункты оглавления с элементами: по тексту (с учётом повторов), иначе по порядку.
function mapHeadings(mode = state.mode) {
  const found = headingElementsForMode(mode);
  const used = new Set();
  return outline.items.map((item, i) => {
    const byText = found.find((f, j) => !used.has(j) && f.text === item.text);
    const match = byText || (!used.has(i) ? found[i] : null);
    if (match) used.add(found.indexOf(match));
    return match || null;
  });
}

function goToHeading(i) {
  const target = mapHeadings()[i];
  if (!target) return;

  outline.lockUntil = Date.now() + 800;
  setActiveHeading(i);

  if (state.mode === 'markdown' && target.line) {
    editor.setSelection([target.line, 1], [target.line, 1]);
    editor.focus();
  }
  target.el.scrollIntoView({ block: 'start', behavior: 'smooth' });

  if (state.mode === 'view') {
    target.el.classList.remove('heading-flash');
    void target.el.offsetWidth;
    target.el.classList.add('heading-flash');
  }
}

function setActiveHeading(i) {
  if (i === outline.active) return;
  outline.items[outline.active]?.button.classList.remove('active');
  outline.active = i;
  const btn = outline.items[i]?.button;
  if (btn) {
    btn.classList.add('active');
    btn.scrollIntoView({ block: 'nearest' });
  }
}

// Подсвечиваем заголовок раздела, который сейчас вверху видимой области.
function updateActiveHeading() {
  if (!state.hasDoc || !outline.items.length || Date.now() < outline.lockUntil) return;
  const area =
    state.mode === 'view'
      ? els.viewerWrap
      : els.editor.querySelector(
          state.mode === 'wysiwyg' ? '.toastui-editor-ww-container' : '.toastui-editor-md-container'
        );
  if (!area) return;
  const top = area.getBoundingClientRect().top + 60;
  const mapped = mapHeadings();
  let current = mapped.findIndex(Boolean);
  mapped.forEach((m, i) => {
    if (m && m.el.getBoundingClientRect().top <= top) current = i;
  });
  setActiveHeading(current);
}

let scrollRaf = 0;
document.addEventListener(
  'scroll',
  () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      updateActiveHeading();
    });
  },
  true
);

function setOutlineVisible(visible) {
  document.body.classList.toggle('outline-hidden', !visible);
  outlineEls.toggle.classList.toggle('active', visible);
  try {
    localStorage.setItem('outlineVisible', visible ? '1' : '0');
  } catch {
    /* хранилище недоступно — не страшно */
  }
}

function toggleOutline() {
  setOutlineVisible(document.body.classList.contains('outline-hidden'));
}

function togglePreviewStyle() {
  state.previewStyle = state.previewStyle === 'vertical' ? 'tab' : 'vertical';
  editor.changePreviewStyle(state.previewStyle);
  els.btnPreview.textContent = state.previewStyle === 'vertical' ? 'Превью: рядом' : 'Превью: вкладкой';
}

// ---------- Работа с файлами ----------

function loadDoc(doc, { mode } = {}) {
  state.path = doc.path;
  state.name = doc.name;
  state.eol = doc.eol || '\r\n';
  state.hasDoc = true;
  setDocBase(doc.dirUrl);

  els.welcome.classList.add('hidden');
  editor.setMarkdown(doc.content, false);
  setClean();
  renderViewer(); // заодно строит оглавление
  setMode(mode || 'view');
  els.viewerWrap.scrollTop = 0;
  editor.moveCursorToStart(false);
}

async function ensureCanDiscard() {
  if (!state.dirty) return true;
  const choice = await window.api.confirmDiscard();
  if (choice === 'cancel') return false;
  if (choice === 'save') return save();
  return true;
}

async function newDoc() {
  if (!(await ensureCanDiscard())) return;
  loadDoc({ path: null, name: 'Без названия.md', dirUrl: null, content: '', eol: '\r\n' }, { mode: 'wysiwyg' });
}

async function openDialog() {
  if (!(await ensureCanDiscard())) return;
  const doc = await window.api.openDialog();
  if (doc) loadDoc(doc);
}

async function openPath(p) {
  if (!(await ensureCanDiscard())) return;
  const doc = await window.api.readFile(p);
  if (doc) loadDoc(doc);
}

async function save(saveAs = false) {
  if (!state.hasDoc) return false;
  const content = getMarkdown();
  const res = await window.api.saveFile({
    filePath: state.path,
    content,
    eol: state.eol,
    saveAs,
    suggestedName: state.name,
  });
  if (!res) return false;
  state.path = res.path;
  state.name = res.name;
  setDocBase(res.dirUrl);
  setClean();
  return true;
}

// ---------- Ссылки в режиме просмотра ----------

function fileUrlToPath(url) {
  let p = decodeURIComponent(url.pathname);
  if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
  if (url.host) p = `//${url.host}${p}`; // UNC-путь
  return p.replace(/\//g, '\\');
}

els.viewer.addEventListener(
  'click',
  (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    e.preventDefault();
    e.stopPropagation();
    const href = a.getAttribute('href');

    if (href.startsWith('#')) {
      const target = document.getElementById(decodeURIComponent(href.slice(1)).toLowerCase());
      if (target) target.scrollIntoView({ behavior: 'smooth' });
      return;
    }

    let url;
    try {
      url = new URL(href, state.dirUrl || undefined);
    } catch {
      return;
    }

    if (/^(https?|mailto):$/.test(url.protocol)) {
      window.api.openExternal(url.href);
    } else if (url.protocol === 'file:') {
      const p = fileUrlToPath(url);
      if (/\.(md|markdown|mdown|mkd|mkdn)$/i.test(p)) openPath(p);
      else window.api.openPath(p);
    }
  },
  true
);

// ---------- Drag & drop ----------

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer.types.includes('Files')) return;
  dragDepth++;
  els.drop.classList.remove('hidden');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) els.drop.classList.add('hidden');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  dragDepth = 0;
  els.drop.classList.add('hidden');
  const file = e.dataTransfer.files[0];
  if (!file) return;
  const p = window.api.getPathForFile(file);
  if (p && /\.(md|markdown|mdown|mkd|mkdn|txt)$/i.test(p)) {
    e.preventDefault();
    e.stopPropagation();
    openPath(p);
  }
}, true);

// ---------- Кнопки и меню ----------

$('#btn-new').addEventListener('click', newDoc);
$('#btn-open').addEventListener('click', openDialog);
$('#btn-save').addEventListener('click', () => save());
$('#welcome-open').addEventListener('click', openDialog);
$('#welcome-new').addEventListener('click', newDoc);
els.btnPreview.addEventListener('click', togglePreviewStyle);
outlineEls.toggle.addEventListener('click', toggleOutline);
$('#outline-close').addEventListener('click', () => setOutlineVisible(false));
els.modeButtons.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

window.api.onMenu(async (action) => {
  switch (action) {
    case 'new':
      return newDoc();
    case 'open':
      return openDialog();
    case 'save':
      return save();
    case 'save-as':
      return save(true);
    case 'save-and-close':
      if (await save()) window.api.closeConfirmed();
      return;
    case 'reveal':
      return window.api.reveal(state.path);
    case 'mode-view':
      return setMode('view');
    case 'mode-wysiwyg':
      return setMode('wysiwyg');
    case 'mode-markdown':
      return setMode('markdown');
    case 'toggle-preview':
      if (state.mode === 'markdown') togglePreviewStyle();
      return;
    case 'toggle-outline':
      return toggleOutline();
  }
});

window.api.onOpenDoc((doc) => loadDoc(doc));
window.api.onRequestOpenPath((p) => openPath(p));

let outlineVisible = true;
try {
  outlineVisible = localStorage.getItem('outlineVisible') !== '0';
} catch {
  /* по умолчанию панель видна */
}
setOutlineVisible(outlineVisible);

updateTitle();
els.btnPreview.classList.add('hidden');
els.modeButtons.forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
