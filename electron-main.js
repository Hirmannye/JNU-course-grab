const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, dialog, ipcMain, screen, shell } = require('electron');

const APP_NAME = '暨大选课工作台';
app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId('io.github.hirmannye.jnu-course-grab');

const appDataDir = app.getPath('appData');
const familyDir = path.join(appDataDir, 'JNU-course');
const grabDir = path.join(familyDir, 'grab');
const runtimeDir = path.join(grabDir, 'runtime');
const exchangeDir = path.join(familyDir, 'exchange');

function ensureFamilyDirs() {
  for (const dir of [familyDir, grabDir, runtimeDir, exchangeDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
ensureFamilyDirs();
app.setPath('userData', grabDir);
process.env.JNU_RUNTIME_DIR = runtimeDir;
process.env.JNU_EXCHANGE_DIR = exchangeDir;

let service = null;
let mainWindow = null;
let quitting = false;
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

function registerDesktopHandlers() {
  ipcMain.handle('jnu:get-paths', () => ({ familyDir, runtimeDir, exchangeDir }));
  ipcMain.handle('jnu:open-text-file', async (event, options = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    ensureFamilyDirs();
    const filters = Array.isArray(options.filters) && options.filters.length
      ? options.filters
      : [{ name: 'JSON 文件', extensions: ['json'] }, { name: '所有文件', extensions: ['*'] }];
    const result = await dialog.showOpenDialog(win, {
      title: typeof options.title === 'string' && options.title ? options.title : '选择文件',
      defaultPath: familyDir,
      properties: ['openFile'],
      filters,
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) return { canceled: true };
    const filePath = result.filePaths[0];
    return { canceled: false, name: path.basename(filePath), path: filePath, text: fs.readFileSync(filePath, 'utf8') };
  });
  ipcMain.handle('jnu:save-text-file', async (event, options = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    ensureFamilyDirs();
    const rawName = typeof options.defaultName === 'string' && options.defaultName ? options.defaultName : 'export.json';
    const safeName = path.basename(rawName).replace(/[\\/:*?"<>|]/g, '_') || 'export.json';
    const isJson = /\.json$/i.test(safeName) || /json/i.test(String(options.mime || ''));
    const filters = isJson
      ? [{ name: 'JSON 文件', extensions: ['json'] }, { name: '所有文件', extensions: ['*'] }]
      : [{ name: '所有文件', extensions: ['*'] }];
    const result = await dialog.showSaveDialog(win, {
      title: typeof options.title === 'string' && options.title ? options.title : '保存文件',
      defaultPath: path.join(familyDir, safeName),
      filters,
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    fs.writeFileSync(result.filePath, String(options.text == null ? '' : options.text), 'utf8');
    return { canceled: false, path: result.filePath, name: path.basename(result.filePath) };
  });
}

async function createWindow() {
  const { startServer } = require('./src/server');
  service = await startServer(0);

  const workArea = screen.getPrimaryDisplay().workAreaSize;
  mainWindow = new BrowserWindow({
    width: Math.min(1920, workArea.width),
    height: Math.min(1080, workArea.height),
    minWidth: Math.min(980, workArea.width),
    minHeight: Math.min(680, workArea.height),
    show: false,
    backgroundColor: '#f4f7fb',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    title: APP_NAME,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  const appUrl = `http://127.0.0.1:${service.port}`;
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url === appUrl || url.startsWith(`${appUrl}/`)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'F11') return;
    event.preventDefault();
    if (!input.isAutoRepeat) mainWindow.setFullScreen(!mainWindow.isFullScreen());
  });
  await mainWindow.loadURL(appUrl);
  mainWindow.setFullScreen(true);
  mainWindow.show();
}

if (hasSingleInstanceLock) {
  app.whenReady().then(async () => {
    try {
      ensureFamilyDirs();
      app.setPath('downloads', familyDir);
      registerDesktopHandlers();
      await createWindow();
    } catch (error) {
      dialog.showErrorBox(APP_NAME + ' 启动失败', error.stack || error.message);
      app.exit(1);
    }
  });
}

app.on('window-all-closed', async () => {
  if (quitting) return;
  quitting = true;
  if (service) await service.shutdown().catch(() => {});
  app.quit();
});
