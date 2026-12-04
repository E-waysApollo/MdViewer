'use strict';

/* global toastui */

const $ = (sel) => document.querySelector(sel);

const els = {
  panes: $('#panes'),
  tabbar: $('#tabbar'),
  tabs: $('#tabs'),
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

const MD_RE = /\.(md|markdown|mdown|mkd|mkdn)$/i;
const OPENABLE_RE = /\.(md|markdown|mdown|mkd|mkdn|txt)$/i;
const MODE_NAMES = { view: 'Просмотр', wysiwyg: 'Визуальный редактор', markdown: 'Markdown' };

const settings = {
  previewStyle: 'vertical', // общий для всех вкладок
};

/**
 * Вкладка = один открытый документ со своим редактором и просмотрщиком,
 * поэтому история отмены, курсор, прокрутка и режим у каждой свои.
 * @type {Array<object>}
 */
const tabs = [];
let active = null;
let tabSeq = 0;
let untitledSeq = 0;

// ---------- Вкладки ----------

const isDoc = (t) => !!t && t.kind === 'doc';
const isStart = (t) => !!t && t.kind === 'start';

function createTabLabel(tab) {
  tab.tabEl = document.createElement('div');
  tab.tabEl.className = 'tab';
  tab.tabEl.setAttribute('role', 'tab');
  tab.tabEl.innerHTML = '<span class="tab-name"></span><button class="tab-close" aria-label="Закрыть вкладку"></button>';
  tab.tabEl.addEventListener('mousedown', (e) => {
    if (e.button === 0 && !e.target.closest('.tab-close')) activateTab(tab);
  });
  tab.tabEl.addEventListener('auxclick', (e) => {
    if (e.button === 1) closeTab(tab); // средняя кнопка мыши
  });
  tab.tabEl.querySelector('.tab-close').addEventListener('click', (e) => {
    e.stopPropagation();
    closeTab(tab);
  });
  els.tabs.append(tab.tabEl);
}

function createTab(doc, mode = 'view') {
  const tab = {
    kind: 'doc',
    id: ++tabSeq,
    path: doc.path,
    name: doc.name,
    dirUrl: doc.dirUrl,
    eol: doc.eol || '\r\n',
    baseline: '',
    dirty: false,
    mode,
    previewStyle: settings.previewStyle,
    outlineTimer: null,
  };

  // Область документа
  tab.root = document.createElement('div');
  tab.root.className = 'doc';
  tab.root.innerHTML = `
    <div class="doc-banner hidden" role="alert"></div>
    <div class="doc-body">
      <section class="pane viewer-wrap"><article class="viewer"></article></section>
      <section class="pane editor-wrap hidden"><div class="editor-host"></div></section>
    </div>`;
  tab.bannerEl = tab.root.querySelector('.doc-banner');
  tab.diskText = doc.content; // что сейчас лежит на диске (для сравнения при изменениях извне)
  tab.diskState = null; // null | 'conflict' | 'deleted'
  tab.viewerWrap = tab.root.querySelector('.viewer-wrap');
  tab.viewerEl = tab.root.querySelector('.viewer');
  tab.editorWrap = tab.root.querySelector('.editor-wrap');
  tab.editorEl = tab.root.querySelector('.editor-host');
  els.panes.append(tab.root);

  createTabLabel(tab);

  tab.editor = new toastui.Editor({
    el: tab.editorEl,
    height: '100%',
    initialEditType: 'markdown',
    previewStyle: tab.previewStyle,
    hideModeSwitch: true,
    language: 'ru-RU',
    theme,
    usageStatistics: false,
    autofocus: false,
    events: {
      change: () => {
        updateDirty(tab);
        scheduleOutlineRefresh(tab);
      },
    },
  });

  tab.viewer = toastui.Editor.factory({
    el: tab.viewerEl,
    viewer: true,
    initialValue: '',
    theme,
    usageStatistics: false,
  });

  tab.viewerEl.addEventListener('click', (e) => onViewerLinkClick(tab, e), true);

  tab.editor.setMarkdown(doc.content, false);
  tab.editor.moveCursorToStart(false);
  tab.baseline = tab.editor.getMarkdown();
  renderViewer(tab);

  // Новая вкладка встаёт рядом с активной (а не в конец), как в браузере.
  const at = active ? tabs.indexOf(active) + 1 : tabs.length;
  tabs.splice(at, 0, tab);
  if (tabs[at + 1]) els.tabs.insertBefore(tab.tabEl, tabs[at + 1].tabEl);
  updateTabLabel(tab);
  activateTab(tab);
  setMode(mode);
  syncWatches();
  return tab;
}

// ---------- Стартовая страница ----------

function startPageMarkup() {
  return `
    <div class="start">
      <div class="start-inner">
        <header class="start-head">
          <div class="start-logo" aria-hidden="true">MD</div>
          <div>
            <h1>MD Viewer</h1>
            <p>Просмотр и редактирование Markdown</p>
          </div>
        </header>

        <div class="start-actions">
          <button class="start-btn primary" data-act="open">
            <span class="start-btn-title">Открыть…</span>
            <span class="start-btn-hint">Ctrl+O</span>
          </button>
          <button class="start-btn" data-act="new">
            <span class="start-btn-title">Создать новый</span>
            <span class="start-btn-hint">Ctrl+N</span>
          </button>
        </div>

        <section class="recent">
          <div class="recent-head">
            <h2>Недавние документы</h2>
            <input class="recent-filter" type="search" placeholder="Поиск…" aria-label="Поиск по недавним документам" />
            <button class="recent-clear" data-act="clear">Очистить список</button>
          </div>
          <div class="recent-list" role="list"></div>
          <p class="recent-empty hidden"></p>
        </section>

        <p class="start-tip">Файлы можно перетащить в окно.</p>
      </div>
    </div>`;
}

function showStartPage() {
  let tab = tabs.find(isStart);
  if (!tab) {
    tab = { kind: 'start', id: ++tabSeq, name: 'Начало', path: null, dirty: false, recent: [] };
    tab.root = document.createElement('div');
    tab.root.className = 'doc';
    tab.root.innerHTML = startPageMarkup();
    els.panes.append(tab.root);
    createTabLabel(tab);
    tab.tabEl.classList.add('tab-start');

    tab.root.querySelector('[data-act="open"]').addEventListener('click', openDialog);
    tab.root.querySelector('[data-act="new"]').addEventListener('click', newDoc);
    tab.root.querySelector('[data-act="clear"]').addEventListener('click', async () => {
      if (!window.confirm('Очистить список недавних документов? Сами файлы не удаляются.')) return;
      await window.api.clearRecent();
      refreshRecent(tab);
    });
    const filter = tab.root.querySelector('.recent-filter');
    filter.addEventListener('input', () => renderRecent(tab));
    filter.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') tab.root.querySelector('.recent-item:not(.missing) .recent-open')?.click();
    });

    const at = active ? tabs.indexOf(active) + 1 : tabs.length;
    tabs.splice(at, 0, tab);
    if (tabs[at + 1]) els.tabs.insertBefore(tab.tabEl, tabs[at + 1].tabEl);
    updateTabLabel(tab);
  }
  activateTab(tab);
  refreshRecent(tab);
  return tab;
}

async function refreshRecent(tab) {
  tab.recent = await window.api.getRecent();
  renderRecent(tab);
}

function timeAgo(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const min = Math.round(diff / 60000);
  if (min < 1) return 'только что';
  if (min < 60) return `${min} мин назад`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} ч назад`;
  const d = new Date(ts);
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 1) return `вчера, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: days > 300 ? 'numeric' : undefined });
}

function renderRecent(tab) {
  const list = tab.root.querySelector('.recent-list');
  const empty = tab.root.querySelector('.recent-empty');
  const filterEl = tab.root.querySelector('.recent-filter');
  const q = filterEl.value.trim().toLowerCase();
  const items = tab.recent.filter((r) => !q || r.path.toLowerCase().includes(q));

  filterEl.classList.toggle('hidden', tab.recent.length < 6);
  tab.root.querySelector('.recent-clear').classList.toggle('hidden', !tab.recent.length);
  empty.classList.toggle('hidden', items.length > 0);
  empty.textContent = tab.recent.length
    ? 'Ничего не найдено'
    : 'Здесь появятся документы, которые вы открывали.';

  list.replaceChildren(
    ...items.map((r) => {
      const row = document.createElement('div');
      row.className = 'recent-item';
      row.setAttribute('role', 'listitem');
      row.classList.toggle('missing', !r.exists);
      const isOpen = !!findTabByPath(r.path);

      const open = document.createElement('button');
      open.className = 'recent-open';
      open.title = r.exists ? r.path : `Файл не найден: ${r.path}`;
      open.disabled = !r.exists;
      open.innerHTML = `
        <span class="recent-icon" aria-hidden="true"></span>
        <span class="recent-text">
          <span class="recent-name"></span>
          <span class="recent-dir"></span>
        </span>
        <span class="recent-meta"></span>`;
      open.querySelector('.recent-name').textContent = r.name;
      open.querySelector('.recent-dir').textContent = r.dir;
      open.querySelector('.recent-meta').textContent = !r.exists
        ? 'файл не найден'
        : isOpen
          ? 'открыт'
          : timeAgo(r.openedAt);
      open.addEventListener('click', () => openPath(r.path));

      const remove = document.createElement('button');
      remove.className = 'recent-remove';
      remove.title = 'Убрать из списка';
      remove.setAttribute('aria-label', `Убрать «${r.name}» из списка`);
      remove.addEventListener('click', async () => {
        await window.api.removeRecent(r.path);
        refreshRecent(tab);
      });

      row.append(open, remove);
      return row;
    })
  );
}

function activateTab(tab) {
  if (!tab) return;
  const changed = active !== tab;
  active = tab;

  tabs.forEach((t) => {
    t.root.classList.toggle('hidden', t !== tab);
    t.tabEl.classList.toggle('active', t === tab);
    t.tabEl.setAttribute('aria-selected', String(t === tab));
  });
  tab.tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });

  if (isStart(tab)) {
    setDocBase(null);
    updateChrome();
    if (changed) refreshRecent(tab); // отметки «открыт» могли измениться
    return;
  }

  if (tab.previewStyle !== settings.previewStyle) {
    tab.previewStyle = settings.previewStyle;
    tab.editor.changePreviewStyle(settings.previewStyle);
  }

  setDocBase(tab.dirUrl);
  updateChrome();
  if (changed) {
    buildOutline();
    if (tab.mode !== 'view') tab.editor.focus();
  }
}

async function closeTab(tab) {
  if (tab.dirty) {
    activateTab(tab);
    if (!(await ensureCanDiscard(tab))) return false;
  }
  const idx = tabs.indexOf(tab);
  if (idx < 0) return true;
  if (isDoc(tab)) {
    clearTimeout(tab.outlineTimer);
    tab.editor.destroy();
    tab.viewer.destroy();
  }
  tab.root.remove();
  tab.tabEl.remove();
  tabs.splice(idx, 1);

  if (active === tab) {
    active = null;
    const next = tabs[idx] || tabs[idx - 1];
    if (next) activateTab(next);
  }
  reportDirty();
  syncWatches();
  // Закрыли последнюю вкладку — показываем стартовую страницу.
  if (!tabs.length && !closingWindow) showStartPage();
  else updateChrome();
  return true;
}

let closingWindow = false;

function cycleTab(step) {
  if (tabs.length < 2 || !active) return;
  const idx = tabs.indexOf(active);
  activateTab(tabs[(idx + step + tabs.length) % tabs.length]);
}

function findTabByPath(p) {
  if (!p) return null;
  const key = p.toLowerCase();
  return tabs.find((t) => t.path && t.path.toLowerCase() === key) || null;
}

// Пустая несохранённая вкладка «Без названия», которую можно заменить открываемым файлом.
function isPristine(tab) {
  return isDoc(tab) && !tab.path && !tab.dirty && tab.editor.getMarkdown() === '';
}

function updateTabLabel(tab) {
  tab.tabEl.querySelector('.tab-name').textContent = tab.name;
  let title = tab.path || 'Новый документ (не сохранён)';
  if (tab.diskState === 'conflict') title += '\nФайл изменён на диске другой программой';
  if (tab.diskState === 'deleted') title += '\nФайл удалён или перемещён';
  tab.tabEl.title = title;
  tab.tabEl.classList.toggle('dirty', tab.dirty);
  tab.tabEl.classList.toggle('disk-alert', !!tab.diskState);
}

// ---------- Изменения файла на диске ----------

// Сообщаем главному процессу, за какими файлами следить.
function syncWatches() {
  window.api.watchFiles(tabs.filter((t) => isDoc(t) && t.path).map((t) => t.path));
}

// Подменяет содержимое вкладки текстом с диска, сохраняя режим, прокрутку и курсор.
function reloadTab(tab, content, eol) {
  const viewerTop = tab.viewerWrap.scrollTop;
  const editorTop = tab.editor.getScrollTop();
  let selection = null;
  try {
    selection = tab.editor.getSelection();
  } catch {
    /* нет выделения */
  }

  tab.editor.setMarkdown(content, false);
  tab.baseline = tab.editor.getMarkdown();
  tab.diskText = content;
  if (eol) tab.eol = eol;
  tab.dirty = false;
  setDiskState(tab, null);
  reportDirty();
  renderViewer(tab);

  tab.viewerWrap.scrollTop = viewerTop;
  tab.editor.setScrollTop(editorTop);
  if (selection && tab.mode === 'markdown') {
    try {
      tab.editor.setSelection(selection[0], selection[0]);
    } catch {
      /* строки больше нет — курсор останется в начале */
    }
  }
  if (tab === active) updateChrome();
}

function setDiskState(tab, state, pending = null) {
  tab.diskState = state;
  tab.pendingDisk = pending;
  updateTabLabel(tab);
  renderBanner(tab);
}

function renderBanner(tab) {
  const el = tab.bannerEl;
  if (!tab.diskState) {
    el.classList.add('hidden');
    el.replaceChildren();
    return;
  }
  const conflict = tab.diskState === 'conflict';
  el.className = `doc-banner ${conflict ? 'warn' : 'error'}`;
  el.innerHTML = `
    <span class="doc-banner-icon" aria-hidden="true">${conflict ? '⟳' : '!'}</span>
    <span class="doc-banner-text"></span>
    <span class="doc-banner-actions"></span>`;
  el.querySelector('.doc-banner-text').textContent = conflict
    ? 'Файл изменён на диске другой программой, а у вас есть несохранённые правки.'
    : 'Файл удалён или перемещён. Ваш текст остался во вкладке.';

  const actions = el.querySelector('.doc-banner-actions');
  const button = (label, onClick, primary = false) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (primary) b.className = 'primary';
    b.addEventListener('click', onClick);
    actions.append(b);
  };

  if (conflict) {
    button('Загрузить с диска', () => {
      if (window.confirm(`Загрузить версию с диска? Ваши несохранённые правки в «${tab.name}» будут заменены.\n(Их можно вернуть через Ctrl+Z.)`)) {
        reloadTab(tab, tab.pendingDisk.content, tab.pendingDisk.eol);
        showToast(`«${tab.name}» загружен с диска`);
      }
    }, true);
    button('Оставить мои правки', () => {
      // Версия на диске учтена: при сохранении она будет перезаписана вашим текстом.
      tab.diskText = tab.pendingDisk.content;
      setDiskState(tab, null);
    });
  } else {
    button('Сохранить сюда же', () => save(tab), true);
    button('Сохранить как…', () => save(tab, true));
    button('Закрыть вкладку', () => closeTab(tab));
  }
}

// Главный процесс сообщил, что файл изменился (или пропал).
function onDiskChange(info) {
  const tab = findTabByPath(info.path);
  if (!isDoc(tab)) return;

  if (info.deleted) {
    if (tab.diskState !== 'deleted') setDiskState(tab, 'deleted');
    return;
  }
  if (info.content === tab.diskText) {
    // Содержимое прежнее (например, это наше же сохранение) или файл вернулся на место.
    if (tab.diskState === 'deleted') setDiskState(tab, null);
    return;
  }
  if (tab.diskState === 'conflict' && tab.pendingDisk && tab.pendingDisk.content === info.content) return;

  if (!tab.dirty) {
    reloadTab(tab, info.content, info.eol);
    showToast(`«${tab.name}» обновлён: файл изменён на диске`);
  } else {
    setDiskState(tab, 'conflict', { content: info.content, eol: info.eol });
  }
}

// Ручное обновление (F5 / кнопка ⟳).
async function reloadFromDisk(tab = active) {
  if (!isDoc(tab)) return;
  if (!tab.path) {
    showToast('Документ ещё не сохранён — перечитывать нечего');
    return;
  }
  const info = await window.api.peekFile(tab.path);
  if (!info) return;
  if (info.deleted) {
    setDiskState(tab, 'deleted');
    return;
  }
  if (tab.dirty && !window.confirm(`Перечитать «${tab.name}» с диска? Несохранённые правки будут заменены.\n(Их можно вернуть через Ctrl+Z.)`)) {
    return;
  }
  reloadTab(tab, info.content, info.eol);
  showToast(`«${tab.name}» перечитан с диска`);
}

// Подстраховка: при возврате в окно проверяем все файлы (вдруг событие слежения потерялось).
let focusCheckAt = 0;
window.addEventListener('focus', async () => {
  if (Date.now() - focusCheckAt < 1000) return;
  focusCheckAt = Date.now();
  for (const tab of tabs.filter((t) => isDoc(t) && t.path)) {
    const info = await window.api.peekFile(tab.path);
    if (info) onDiskChange(info);
  }
});

let toastTimer = null;
function showToast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

// ---------- Общие элементы окна ----------

function updateChrome() {
  const tab = active;
  els.tabbar.classList.toggle('hidden', !tabs.length);
  document.body.classList.toggle('no-doc', !isDoc(tab));

  const mode = isDoc(tab) ? tab.mode : null;
  els.modeButtons.forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
    b.disabled = !isDoc(tab);
  });
  $('#btn-save').disabled = !isDoc(tab);
  $('#btn-reload').disabled = !isDoc(tab) || !tab.path;
  els.btnPreview.classList.toggle('hidden', mode !== 'markdown');
  els.btnPreview.textContent = settings.previewStyle === 'vertical' ? 'Превью: рядом' : 'Превью: вкладкой';

  updateTitle();
  updateStatusInfo();
  if (!isDoc(tab)) {
    outline.items = [];
    outlineEls.list.replaceChildren();
    outlineEls.empty.classList.add('hidden');
  }
}

function updateTitle() {
  const tab = active;
  const title = isDoc(tab) ? `${tab.dirty ? '● ' : ''}${tab.name} — MD Viewer` : 'MD Viewer';
  document.title = title;
  window.api.setTitle(title);
  els.statusPath.textContent = isDoc(tab) ? tab.path || 'Новый документ (не сохранён)' : '';
}

function updateStatusInfo() {
  const tab = active;
  if (!isDoc(tab)) {
    els.statusInfo.textContent = '';
    return;
  }
  const text = tab.editor.getMarkdown();
  const words = (text.match(/[\p{L}\p{N}_'-]+/gu) || []).length;
  const count = tabs.length > 1 ? ` · вкладка ${tabs.indexOf(tab) + 1} из ${tabs.length}` : '';
  els.statusInfo.textContent = `${MODE_NAMES[tab.mode]} · слов: ${words} · символов: ${text.length}${count}`;
}

function setDocBase(dirUrl) {
  // Относительные пути картинок и ссылок разрешаются от папки активного документа.
  els.base.href = dirUrl || new URL('./', location.href).href;
}

// ---------- Несохранённые изменения ----------

function updateDirty(tab) {
  const dirty = tab.editor.getMarkdown() !== tab.baseline;
  if (dirty !== tab.dirty) {
    tab.dirty = dirty;
    updateTabLabel(tab);
    reportDirty();
    if (tab === active) updateTitle();
  }
  if (tab === active) updateStatusInfo();
}

function setClean(tab) {
  tab.baseline = tab.editor.getMarkdown();
  tab.dirty = false;
  updateTabLabel(tab);
  reportDirty();
  if (tab === active) updateChrome();
}

function reportDirty() {
  window.api.setDirty(tabs.some((t) => t.dirty));
}

// ---------- Режимы ----------

function setMode(mode) {
  const tab = active;
  if (!isDoc(tab)) return;
  const wasDirty = tab.dirty;

  if (mode === 'view') {
    renderViewer(tab);
    tab.viewerWrap.classList.remove('hidden');
    tab.editorWrap.classList.add('hidden');
  } else {
    tab.viewerWrap.classList.add('hidden');
    tab.editorWrap.classList.remove('hidden');
    if (tab.editor.isWysiwygMode() !== (mode === 'wysiwyg')) {
      tab.editor.changeMode(mode, true);
      // Переключение режима может нормализовать разметку — это не считается правкой.
      if (!wasDirty) tab.baseline = tab.editor.getMarkdown();
    }
    tab.editor.focus();
  }

  tab.mode = mode;
  updateDirty(tab);
  updateChrome();
  setActiveHeading(-1);
  outline.lockUntil = 0;
  setTimeout(updateActiveHeading, 0);
}

function renderViewer(tab) {
  tab.viewer.setMarkdown(tab.editor.getMarkdown());
  addHeadingIds(tab.viewerEl);
  if (tab === active) buildOutline();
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

function togglePreviewStyle() {
  settings.previewStyle = settings.previewStyle === 'vertical' ? 'tab' : 'vertical';
  if (isDoc(active)) {
    active.previewStyle = settings.previewStyle;
    active.editor.changePreviewStyle(settings.previewStyle);
  }
  updateChrome();
}

// ---------- Навигация по заголовкам ----------

const HEADINGS = 'h1, h2, h3, h4, h5, h6';
const outline = {
  items: [], // { level, text, button }
  active: -1,
  lockUntil: 0, // пока идёт плавная прокрутка после клика, не трогаем подсветку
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
  const tab = active;
  if (!isDoc(tab)) return;
  const headings = [...tab.viewerEl.querySelectorAll(HEADINGS)];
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
  outlineEls.empty.classList.toggle('hidden', outline.items.length > 0);
  // Сохраняем подсветку при перестроении (например, во время правки текста).
  const prev = outline.active;
  outline.active = -1;
  if (prev >= 0 && prev < outline.items.length) setActiveHeading(prev);
  updateActiveHeading();
}

function scheduleOutlineRefresh(tab) {
  clearTimeout(tab.outlineTimer);
  tab.outlineTimer = setTimeout(() => {
    if (!tabs.includes(tab)) return;
    // В режиме редактирования просмотрщик скрыт, но обновляем его ради оглавления.
    renderViewer(tab);
  }, 300);
}

// Элементы заголовков в текущем режиме активной вкладки, в порядке документа.
function headingElements(tab) {
  if (tab.mode === 'view') {
    return [...tab.viewerEl.querySelectorAll(HEADINGS)].map((el) => ({ el, text: headingText(el) }));
  }
  if (tab.mode === 'wysiwyg') {
    const pm = tab.editorEl.querySelector('.toastui-editor-ww-container .ProseMirror');
    return pm ? [...pm.querySelectorAll(HEADINGS)].map((el) => ({ el, text: headingText(el) })) : [];
  }
  // Markdown: каждая строка — отдельный div внутри .ProseMirror.
  const pm = tab.editorEl.querySelector('.toastui-editor-md-container .ProseMirror');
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
function mapHeadings(tab = active) {
  const found = headingElements(tab);
  const used = new Set();
  return outline.items.map((item, i) => {
    const byText = found.find((f, j) => !used.has(j) && f.text === item.text);
    const match = byText || (!used.has(i) ? found[i] : null);
    if (match) used.add(found.indexOf(match));
    return match || null;
  });
}

function goToHeading(i) {
  const tab = active;
  if (!isDoc(tab)) return;
  const target = mapHeadings(tab)[i];
  if (!target) return;

  outline.lockUntil = Date.now() + 800;
  setActiveHeading(i);

  if (tab.mode === 'markdown' && target.line) {
    tab.editor.setSelection([target.line, 1], [target.line, 1]);
    tab.editor.focus();
  }
  target.el.scrollIntoView({ block: 'start', behavior: 'smooth' });

  if (tab.mode === 'view') {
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
  const tab = active;
  if (!isDoc(tab) || !outline.items.length || Date.now() < outline.lockUntil) return;
  const area =
    tab.mode === 'view'
      ? tab.viewerWrap
      : tab.editorEl.querySelector(
          tab.mode === 'wysiwyg' ? '.toastui-editor-ww-container' : '.toastui-editor-md-container'
        );
  if (!area) return;
  const top = area.getBoundingClientRect().top + 60;
  const mapped = mapHeadings(tab);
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

// ---------- Работа с файлами ----------

// Открывает документ во вкладке: уже открытый файл просто активируется,
// пустая вкладка «Без названия» заменяется.
function showDoc(doc) {
  const existing = findTabByPath(doc.path);
  if (existing) {
    activateTab(existing);
    return existing;
  }
  // Стартовая страница и пустая вкладка «Без названия» уступают место открываемому файлу.
  const replace = isStart(active) || isPristine(active) ? active : null;
  const tab = createTab(doc, 'view');
  if (replace) closeTab(replace);
  return tab;
}

async function ensureCanDiscard(tab) {
  if (!tab.dirty) return true;
  const choice = await window.api.confirmDiscard(tab.name);
  if (choice === 'cancel') return false;
  if (choice === 'save') return save(tab);
  return true;
}

function newDoc() {
  untitledSeq++;
  const name = untitledSeq === 1 ? 'Без названия.md' : `Без названия ${untitledSeq}.md`;
  const replace = isStart(active) ? active : null;
  createTab({ path: null, name, dirUrl: null, content: '', eol: '\r\n' }, 'wysiwyg');
  if (replace) closeTab(replace);
}

async function openDialog() {
  const docs = await window.api.openDialog();
  (docs || []).forEach(showDoc);
}

async function openPath(p) {
  const existing = findTabByPath(p);
  if (existing) return activateTab(existing);
  const doc = await window.api.readFile(p);
  if (doc) showDoc(doc);
}

async function save(tab = active, saveAs = false) {
  if (!isDoc(tab)) return false;
  const content = tab.editor.getMarkdown();

  // Не затираем молча чужие изменения: файл мог поменяться после открытия.
  if (tab.path && !saveAs) {
    const disk = await window.api.peekFile(tab.path);
    if (disk && !disk.deleted && disk.content !== tab.diskText && disk.content !== content) {
      activateTab(tab);
      const overwrite = window.confirm(
        `Файл «${tab.name}» изменён на диске другой программой.\n\nПерезаписать его вашей версией?\n(«Отмена» — ничего не сохранять и решить на панели над документом.)`
      );
      if (!overwrite) {
        setDiskState(tab, 'conflict', { content: disk.content, eol: disk.eol });
        return false;
      }
    }
  }

  const res = await window.api.saveFile({
    filePath: tab.path,
    content,
    eol: tab.eol,
    saveAs,
    suggestedName: tab.name,
  });
  if (!res) return false;
  tab.diskText = content;

  // Если файл сохранили поверх другого открытого — закрываем ту вкладку, чтобы не было дублей.
  const twin = findTabByPath(res.path);
  if (twin && twin !== tab) {
    twin.dirty = false;
    await closeTab(twin);
  }

  tab.path = res.path;
  tab.name = res.name;
  tab.dirUrl = res.dirUrl;
  if (tab === active) setDocBase(res.dirUrl);
  setDiskState(tab, null);
  setClean(tab);
  syncWatches();
  return true;
}

async function saveAll() {
  for (const tab of tabs.filter((t) => t.dirty)) {
    activateTab(tab);
    if (!(await save(tab))) return false;
  }
  return true;
}

// Закрытие окна: по очереди спрашиваем про каждый изменённый документ.
async function requestClose() {
  for (const tab of tabs.filter((t) => t.dirty)) {
    activateTab(tab);
    if (!(await ensureCanDiscard(tab))) return;
  }
  closingWindow = true;
  window.api.closeConfirmed();
}

// ---------- Ссылки в режиме просмотра ----------

function fileUrlToPath(url) {
  let p = decodeURIComponent(url.pathname);
  if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
  if (url.host) p = `//${url.host}${p}`; // UNC-путь
  return p.replace(/\//g, '\\');
}

function onViewerLinkClick(tab, e) {
  const a = e.target.closest('a[href]');
  if (!a) return;
  e.preventDefault();
  e.stopPropagation();
  const href = a.getAttribute('href');

  if (href.startsWith('#')) {
    const id = decodeURIComponent(href.slice(1)).toLowerCase();
    const target = tab.viewerEl.querySelector(`#${CSS.escape(id)}`);
    if (target) target.scrollIntoView({ behavior: 'smooth' });
    return;
  }

  let url;
  try {
    url = new URL(href, tab.dirUrl || undefined);
  } catch {
    return;
  }

  if (/^(https?|mailto):$/.test(url.protocol)) {
    window.api.openExternal(url.href);
  } else if (url.protocol === 'file:') {
    const p = fileUrlToPath(url);
    if (MD_RE.test(p)) openPath(p);
    else window.api.openPath(p);
  }
}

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
window.addEventListener(
  'drop',
  async (e) => {
    dragDepth = 0;
    els.drop.classList.add('hidden');
    const paths = [...e.dataTransfer.files]
      .map((f) => window.api.getPathForFile(f))
      .filter((p) => p && OPENABLE_RE.test(p));
    if (!paths.length) return;
    e.preventDefault();
    e.stopPropagation();
    for (const p of paths) await openPath(p);
  },
  true
);

// ---------- Кнопки и меню ----------

$('#btn-new').addEventListener('click', newDoc);
$('#btn-open').addEventListener('click', openDialog);
$('#btn-save').addEventListener('click', () => save());
$('#tab-new').addEventListener('click', showStartPage);
$('#btn-reload').addEventListener('click', () => reloadFromDisk());
window.api.onFileChanged(onDiskChange);
els.btnPreview.addEventListener('click', togglePreviewStyle);
outlineEls.toggle.addEventListener('click', toggleOutline);
$('#outline-close').addEventListener('click', () => setOutlineVisible(false));
els.modeButtons.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

// Двойной клик по пустому месту панели вкладок — новый документ.
els.tabs.addEventListener('dblclick', (e) => {
  if (e.target === els.tabs) showStartPage();
});
// Колесо мыши прокручивает панель вкладок по горизонтали.
els.tabs.addEventListener(
  'wheel',
  (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      els.tabs.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  },
  { passive: false }
);

window.api.onMenu(async (action) => {
  switch (action) {
    case 'new':
      return newDoc();
    case 'start-page':
      return showStartPage();
    case 'open':
      return openDialog();
    case 'save':
      return save();
    case 'save-as':
      return save(active, true);
    case 'save-all':
      return saveAll();
    case 'close-tab':
      return active && closeTab(active);
    case 'next-tab':
      return cycleTab(1);
    case 'prev-tab':
      return cycleTab(-1);
    case 'request-close':
      return requestClose();
    case 'reload':
      return reloadFromDisk();
    case 'reveal':
      return isDoc(active) && window.api.reveal(active.path);
    case 'mode-view':
      return setMode('view');
    case 'mode-wysiwyg':
      return setMode('wysiwyg');
    case 'mode-markdown':
      return setMode('markdown');
    case 'toggle-preview':
      if (isDoc(active) && active.mode === 'markdown') togglePreviewStyle();
      return;
    case 'toggle-outline':
      return toggleOutline();
  }
});

window.api.onOpenDoc((doc) => showDoc(doc));
window.api.onRequestOpenPath((p) => openPath(p));

let outlineVisible = true;
try {
  outlineVisible = localStorage.getItem('outlineVisible') !== '0';
} catch {
  /* по умолчанию панель видна */
}
setOutlineVisible(outlineVisible);
// При запуске показываем стартовую страницу; файлы из командной строки её заменят.
showStartPage();
