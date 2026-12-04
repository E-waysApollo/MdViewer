'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const { pathToFileURL } = require('url');

const MD_FILTERS = [
  { name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'txt'] },
  { name: 'Все файлы', extensions: ['*'] },
];

let mainWindow = null;
let isDirty = false;
let forceClose = false;
let pendingFiles = findFileArgs(process.argv);

// Для тестов: отдельная папка данных, чтобы не трогать настоящий список недавних.
if (process.env.MDV_USER_DATA) app.setPath('userData', process.env.MDV_USER_DATA);

// ---------- Недавние документы ----------
// Хранятся в %APPDATA%\MD Viewer\recent.json: [{ path, openedAt }], новые сверху.

const RECENT_LIMIT = 30;
let recent = null;
let recentSaveTimer = null;

function recentFile() {
  return path.join(app.getPath('userData'), 'recent.json');
}

async function loadRecent() {
  if (recent) return recent;
  try {
    const data = JSON.parse(await fs.readFile(recentFile(), 'utf8'));
    recent = Array.isArray(data) ? data.filter((r) => r && typeof r.path === 'string') : [];
  } catch {
    recent = [];
  }
  return recent;
}

function persistRecent() {
  clearTimeout(recentSaveTimer);
  recentSaveTimer = setTimeout(async () => {
    try {
      await fs.mkdir(path.dirname(recentFile()), { recursive: true });
      await fs.writeFile(recentFile(), JSON.stringify(recent, null, 2), 'utf8');
    } catch {
      /* не удалось записать — список просто не сохранится */
    }
  }, 200);
}

function sameFile(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

async function rememberRecent(filePath) {
  app.addRecentDocument(filePath); // список переходов Windows (правый клик по значку)
  const list = await loadRecent();
  const abs = path.resolve(filePath);
  recent = [{ path: abs, openedAt: Date.now() }, ...list.filter((r) => !sameFile(r.path, abs))].slice(0, RECENT_LIMIT);
  persistRecent();
}

async function forgetRecent(filePath) {
  const list = await loadRecent();
  recent = filePath ? list.filter((r) => !sameFile(r.path, filePath)) : [];
  persistRecent();
}

function findFileArgs(argv) {
  // Первый аргумент — exe (и в dev-режиме ещё путь к приложению), собираем все md-файлы.
  const args = argv.slice(app.isPackaged ? 1 : 2);
  return args.filter((a) => a && !a.startsWith('-') && /\.(md|markdown|mdown|mkd|mkdn|txt)$/i.test(a));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 600,
    minHeight: 400,
    title: 'MD Viewer',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1f22' : '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  // Внешние ссылки открываем в браузере, а не внутри приложения.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== mainWindow.webContents.getURL()) {
      e.preventDefault();
      if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    }
  });

  mainWindow.webContents.on('did-finish-load', async () => {
    const files = pendingFiles;
    pendingFiles = [];
    for (const f of files) await openPath(f);
  });

  // Есть несохранённые вкладки — окно спрашивает про каждую само (renderer), потом вызывает close-confirmed.
  mainWindow.on('close', (e) => {
    if (forceClose || !isDirty) return;
    e.preventDefault();
    mainWindow.webContents.send('menu', 'request-close');
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function askSaveChanges(name) {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Сохранить', 'Не сохранять', 'Отмена'],
    defaultId: 0,
    cancelId: 2,
    title: 'Несохранённые изменения',
    message: name ? `Сохранить изменения в «${name}»?` : 'Сохранить изменения в документе?',
    detail: 'Если не сохранить, изменения будут потеряны.',
  });
  return ['save', 'discard', 'cancel'][response];
}

async function readDoc(filePath) {
  const abs = path.resolve(filePath);
  const raw = await fs.readFile(abs, 'utf8');
  const text = raw.replace(/^﻿/, '');
  return {
    path: abs,
    name: path.basename(abs),
    dirUrl: pathToFileURL(path.dirname(abs) + path.sep).href,
    content: text.replace(/\r\n/g, '\n'),
    eol: /\r\n/.test(text) ? '\r\n' : '\n',
  };
}

async function openPath(filePath) {
  try {
    const doc = await readDoc(filePath);
    rememberRecent(doc.path);
    mainWindow.webContents.send('open-doc', doc);
  } catch (err) {
    dialog.showErrorBox('Не удалось открыть файл', `${filePath}\n\n${err.message}`);
  }
}

function send(action) {
  if (mainWindow) mainWindow.webContents.send('menu', action);
}

function buildMenu() {
  const template = [
    {
      label: 'Файл',
      submenu: [
        { label: 'Новый', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: 'Начальная страница', accelerator: 'CmdOrCtrl+T', click: () => send('start-page') },
        { label: 'Открыть…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { type: 'separator' },
        { label: 'Сохранить', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Сохранить как…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-as') },
        { label: 'Сохранить все', accelerator: 'CmdOrCtrl+Alt+S', click: () => send('save-all') },
        { type: 'separator' },
        { label: 'Закрыть вкладку', accelerator: 'CmdOrCtrl+W', click: () => send('close-tab') },
        { label: 'Следующая вкладка', accelerator: 'Ctrl+Tab', click: () => send('next-tab') },
        { label: 'Предыдущая вкладка', accelerator: 'Ctrl+Shift+Tab', click: () => send('prev-tab') },
        { type: 'separator' },
        { label: 'Перечитать с диска', accelerator: 'F5', click: () => send('reload') },
        { label: 'Показать в проводнике', click: () => send('reveal') },
        { type: 'separator' },
        { label: 'Выход', accelerator: 'Alt+F4', role: 'close' },
      ],
    },
    {
      label: 'Правка',
      submenu: [
        { label: 'Отменить', role: 'undo' },
        { label: 'Повторить', role: 'redo' },
        { type: 'separator' },
        { label: 'Вырезать', role: 'cut' },
        { label: 'Копировать', role: 'copy' },
        { label: 'Вставить', role: 'paste' },
        { label: 'Выделить всё', role: 'selectAll' },
      ],
    },
    {
      label: 'Вид',
      submenu: [
        { label: 'Просмотр', accelerator: 'CmdOrCtrl+1', click: () => send('mode-view') },
        { label: 'Визуальный редактор', accelerator: 'CmdOrCtrl+2', click: () => send('mode-wysiwyg') },
        { label: 'Редактор Markdown', accelerator: 'CmdOrCtrl+3', click: () => send('mode-markdown') },
        { type: 'separator' },
        { label: 'Превью рядом / вкладкой', accelerator: 'CmdOrCtrl+P', click: () => send('toggle-preview') },
        { label: 'Навигация по заголовкам', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('toggle-outline') },
        { type: 'separator' },
        { label: 'Увеличить', role: 'zoomIn', accelerator: 'CmdOrCtrl+=' },
        { label: 'Уменьшить', role: 'zoomOut' },
        { label: 'Сбросить масштаб', role: 'resetZoom' },
        { type: 'separator' },
        { label: 'Во весь экран', role: 'togglefullscreen' },
        { label: 'Инструменты разработчика', role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Справка',
      submenu: [
        {
          label: 'О программе',
          click: () =>
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'О программе',
              message: `MD Viewer ${app.getVersion()}`,
              detail: 'Просмотр и редактирование Markdown-файлов.\nElectron + TOAST UI Editor.',
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- IPC ----------

ipcMain.handle('dialog:open', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Открыть Markdown-файлы',
    properties: ['openFile', 'multiSelections'],
    filters: MD_FILTERS,
  });
  if (canceled || !filePaths.length) return [];
  const docs = [];
  for (const p of filePaths) {
    try {
      const doc = await readDoc(p);
      rememberRecent(doc.path);
      docs.push(doc);
    } catch (err) {
      dialog.showErrorBox('Не удалось открыть файл', `${p}\n\n${err.message}`);
    }
  }
  return docs;
});

ipcMain.handle('file:read', async (_e, filePath) => {
  try {
    const doc = await readDoc(filePath);
    rememberRecent(doc.path);
    return doc;
  } catch (err) {
    dialog.showErrorBox('Не удалось открыть файл', `${filePath}\n\n${err.message}`);
    return null;
  }
});

ipcMain.handle('file:save', async (_e, { filePath, content, eol, saveAs, suggestedName }) => {
  let target = filePath;
  if (!target || saveAs) {
    const { canceled, filePath: chosen } = await dialog.showSaveDialog(mainWindow, {
      title: 'Сохранить Markdown-файл',
      defaultPath: target || suggestedName || 'Без названия.md',
      filters: MD_FILTERS,
    });
    if (canceled || !chosen) return null;
    target = chosen;
  }
  try {
    const out = eol === '\r\n' ? content.replace(/\r?\n/g, '\r\n') : content;
    await fs.writeFile(target, out, 'utf8');
    rememberRecent(target);
    return {
      path: target,
      name: path.basename(target),
      dirUrl: pathToFileURL(path.dirname(target) + path.sep).href,
    };
  } catch (err) {
    dialog.showErrorBox('Не удалось сохранить файл', `${target}\n\n${err.message}`);
    return null;
  }
});

ipcMain.handle('confirm-discard', (_e, name) => askSaveChanges(name));

ipcMain.handle('recent:list', async () => {
  const list = await loadRecent();
  return Promise.all(
    list.map(async (r) => {
      let exists = true;
      try {
        await fs.access(r.path);
      } catch {
        exists = false;
      }
      return { path: r.path, name: path.basename(r.path), dir: path.dirname(r.path), openedAt: r.openedAt, exists };
    })
  );
});

// ---------- Слежение за открытыми файлами ----------
// Следим за папкой, а не за самим файлом: многие программы (и агенты) пишут
// во временный файл и подменяют им исходный — наблюдатель за файлом это теряет.

const dirWatchers = new Map(); // ключ папки -> { watcher, files: Map(имя в нижнем регистре -> путь) }
const changeTimers = new Map(); // путь -> таймер (несколько событий подряд склеиваем)

function dirKey(p) {
  return path.resolve(p).toLowerCase();
}

// Текущее содержимое файла без побочных эффектов (null — файла нет).
async function peekFile(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const text = raw.replace(/^﻿/, '');
    return { content: text.replace(/\r\n/g, '\n'), eol: /\r\n/.test(text) ? '\r\n' : '\n' };
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function notifyChanged(filePath) {
  clearTimeout(changeTimers.get(filePath));
  changeTimers.set(
    filePath,
    setTimeout(async () => {
      changeTimers.delete(filePath);
      if (!mainWindow) return;
      try {
        const doc = await peekFile(filePath);
        mainWindow.webContents.send('file-changed', doc ? { path: filePath, ...doc } : { path: filePath, deleted: true });
      } catch {
        /* файл занят (ещё пишется) — придёт следующее событие */
      }
    }, 300)
  );
}

function setWatchedFiles(paths) {
  const wanted = new Map(); // ключ папки -> Map(имя -> путь)
  for (const p of paths) {
    const abs = path.resolve(p);
    const key = dirKey(path.dirname(abs));
    if (!wanted.has(key)) wanted.set(key, { dir: path.dirname(abs), files: new Map() });
    wanted.get(key).files.set(path.basename(abs).toLowerCase(), abs);
  }

  for (const [key, w] of dirWatchers) {
    if (!wanted.has(key)) {
      w.watcher.close();
      dirWatchers.delete(key);
    }
  }

  for (const [key, { dir, files }] of wanted) {
    const existing = dirWatchers.get(key);
    if (existing) {
      existing.files = files;
      continue;
    }
    try {
      const entry = { files };
      entry.watcher = require('fs').watch(dir, { persistent: false }, (_type, filename) => {
        if (!filename) return;
        const target = entry.files.get(String(filename).toLowerCase());
        if (target) notifyChanged(target);
      });
      entry.watcher.on('error', () => {
        entry.watcher.close();
        dirWatchers.delete(key);
      });
      dirWatchers.set(key, entry);
    } catch {
      /* папка недоступна — останется проверка при возврате в окно */
    }
  }
}

ipcMain.on('watch:set', (_e, paths) => setWatchedFiles(Array.isArray(paths) ? paths : []));

ipcMain.handle('file:peek', async (_e, filePath) => {
  try {
    const doc = await peekFile(filePath);
    return doc ? { path: filePath, ...doc } : { path: filePath, deleted: true };
  } catch {
    return null; // не удалось прочитать — ничего не сообщаем
  }
});

ipcMain.handle('recent:remove', (_e, p) => forgetRecent(p));
ipcMain.handle('recent:clear', () => forgetRecent(null));

ipcMain.on('set-dirty', (_e, dirty) => {
  isDirty = !!dirty;
  if (mainWindow) mainWindow.setDocumentEdited(isDirty);
});

ipcMain.on('set-title', (_e, title) => {
  if (mainWindow) mainWindow.setTitle(title);
});

ipcMain.on('close-confirmed', () => {
  forceClose = true;
  if (mainWindow) mainWindow.close();
});

ipcMain.on('open-external', (_e, url) => {
  if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
});

ipcMain.on('open-path', (_e, p) => {
  shell.openPath(p);
});

ipcMain.on('reveal', (_e, p) => {
  if (p) shell.showItemInFolder(p);
});

// ---------- Жизненный цикл ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Повторный запуск (например, двойной клик по другому .md) — открываем файлы вкладками в этом окне.
  app.on('second-instance', (_e, argv, workingDirectory) => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    for (const file of findFileArgs(argv)) {
      mainWindow.webContents.send('request-open-path', path.resolve(workingDirectory || '', file));
    }
  });

  app.whenReady().then(() => {
    buildMenu();
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
