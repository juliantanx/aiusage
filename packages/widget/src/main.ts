import { app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, dialog, screen, nativeTheme } from 'electron'
import type { ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { EXCHANGE_RATE_SOURCE, fetchUsdCnyRate } from './currency'
import type { ExchangeRateState } from './currency'
import { queryWidgetData } from './data'
import { t } from './i18n'
import { loadSettings, saveSettings } from './settings'
import type { WidgetSettings } from './settings'
import {
  getTrayIconNativeImage,
  getWidgetNativeBindingPath,
  getWindowPosition,
  hasUsableTrayBounds,
  shouldHideWindowOnBlur,
  shouldHideWindowOnClose,
  shouldShowWindowOnLaunch,
} from './ui'

const nodeRequire = createRequire(__filename)
const Database = nodeRequire('better-sqlite3') as typeof import('better-sqlite3')

const AIUSAGE_DIR = join(homedir(), '.aiusage')
const DB_PATH = join(AIUSAGE_DIR, 'cache.db')
const PID_FILE = join(AIUSAGE_DIR, 'widget.pid')
const PORT_FILE = join(homedir(), '.aiusage', '.serve-port')
const FX_CACHE_FILE = join(homedir(), '.aiusage', 'widget-exchange-rate.json')
const DASHBOARD_PORT = 3847
const WINDOW_WIDTH = 380
const DEFAULT_WINDOW_HEIGHT = 500
const MIN_WINDOW_HEIGHT = 320
const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000

let tray: Tray | null = null
let win: BrowserWindow | null = null
let db: InstanceType<typeof Database> | null = null
let refreshTimer: ReturnType<typeof setInterval> | null = null
let positionRetryTimers: Array<ReturnType<typeof setTimeout>> = []
let settings: WidgetSettings = loadSettings()
let exchangeRate: ExchangeRateState = loadExchangeRateCache()
let exchangeRatePromise: Promise<ExchangeRateState> | null = null
let quitting = false
let showOnReady = false
let setupPromise: Promise<void> | null = null
let dashboardAction: Promise<void> | null = null
let dashboardProcess: ChildProcess | null = null
let ownsPidFile = false

app.setName('AIUsage Widget')

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // Prevent dock icon on macOS
  if (process.platform === 'darwin' && app.dock) app.dock.hide()

  app.on('second-instance', () => {
    if (app.isReady() && tray) showWindow()
    else showOnReady = true
  })

  app.whenReady().then(() => {
    const dbExists = existsSync(DB_PATH)

    try {
      mkdirSync(AIUSAGE_DIR, { recursive: true })
      writeFileSync(PID_FILE, String(process.pid), 'utf-8')
      ownsPidFile = true
    } catch {}

    applyTheme(settings.theme)
    createTray()
    const panelReady = createWindow()
    startAutoRefresh()
    void refreshExchangeRate()

    if (!dbExists) {
      setupPromise = panelReady.then(autoSetup).finally(() => { setupPromise = null })
    } else if (showOnReady || shouldShowWindowOnLaunch(app.isPackaged)) {
      showWindowWhenTrayReady()
    }
  })
}

app.on('window-all-closed', () => {
  // Keep the app running in the tray — do not quit
})

app.on('before-quit', () => {
  quitting = true
  if (refreshTimer) clearInterval(refreshTimer)
  db?.close()
  if (ownsPidFile) {
    try { unlinkSync(PID_FILE) } catch {}
  }
})

function applyTheme(theme: WidgetSettings['theme']): void {
  nativeTheme.themeSource = theme
}

function createTray(): void {
  const { buffer, scaleFactor } = getTrayIconNativeImage()
  const icon = nativeImage.createFromBuffer(buffer, scaleFactor ? { scaleFactor } : undefined)
  tray = new Tray(icon)
  tray.setToolTip('AIUsage Widget')

  tray.on('click', () => toggleWindow())
  tray.on('right-click', () => {
    const i18n = t(settings.locale)
    const menu = Menu.buildFromTemplate([
      { label: i18n.showPanel, click: () => showWindow() },
      { label: i18n.openDashboard, click: () => openDashboardAction() },
      { label: i18n.refresh, click: () => pushDataUpdate() },
      { type: 'separator' },
      { label: i18n.quit, click: () => app.quit() },
    ])
    tray!.popUpContextMenu(menu)
  })
}

function createWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: DEFAULT_WINDOW_HEIGHT,
    show: false,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    transparent: true,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win = window

  const rendererPath = join(__dirname, 'renderer', 'index.html')

  if (shouldHideWindowOnBlur(app.isPackaged)) {
    window.on('blur', () => window.hide())
  }
  window.on('close', (event) => {
    if (!shouldHideWindowOnClose(quitting)) return
    event.preventDefault()
    window.hide()
  })
  window.on('closed', () => { win = null })
  return window.loadFile(rendererPath).catch((error) => console.error('Could not load widget panel:', error))
}

function showWindow(): void {
  if (quitting) return
  if (!win || win.isDestroyed()) void createWindow()
  if (!win || win.isDestroyed()) return

  positionWindowNearTray()
  win.show()
  win.focus()
  pushDataUpdate()
  schedulePositionRetries()
}

function showWindowWhenTrayReady(attempt = 0): void {
  if (!tray) return

  const trayBounds = tray.getBounds()
  if (hasUsableTrayBounds({
    platform: process.platform,
    trayBounds,
    displayBounds: screen.getDisplayNearestPoint({ x: trayBounds.x, y: trayBounds.y }).workArea,
  }) || attempt >= 12) {
    showWindow()
    return
  }

  setTimeout(() => showWindowWhenTrayReady(attempt + 1), 80)
}

function positionWindowNearTray(): boolean {
  if (!win || !tray) return false

  const trayBounds = tray!.getBounds()
  const displayBounds = screen.getDisplayNearestPoint({ x: trayBounds.x, y: trayBounds.y }).workArea
  const winBounds = win.getBounds()
  const { x, y } = getWindowPosition({
    platform: process.platform,
    trayBounds,
    windowBounds: winBounds,
    displayBounds,
  })

  win.setPosition(x, y, false)
  return hasUsableTrayBounds({ platform: process.platform, trayBounds, displayBounds })
}

function schedulePositionRetries(): void {
  for (const timer of positionRetryTimers) clearTimeout(timer)
  positionRetryTimers = [80, 200, 500, 1000].map((delay) => setTimeout(() => {
    if (!win?.isVisible()) return
    const positionedWithRealTrayBounds = positionWindowNearTray()
    if (positionedWithRealTrayBounds) {
      for (const timer of positionRetryTimers) clearTimeout(timer)
      positionRetryTimers = []
    }
  }, delay))
}

function toggleWindow(): void {
  if (win?.isVisible()) {
    win.hide()
  } else {
    showWindow()
  }
}

function pushDataUpdate(): void {
  if (!win || win.isDestroyed()) return
  try {
    const data = getData()
    if (data) win.webContents.send('widget:data-update', data)
  } catch {
    // DB may not be initialized yet; silently skip
  }
}

function startAutoRefresh(): void {
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = setInterval(() => pushDataUpdate(), settings.refreshIntervalSec * 1000)
}

function openDashboardAction(): Promise<void> {
  dashboardAction ??= openDashboard().finally(() => { dashboardAction = null })
  return dashboardAction
}

async function openDashboard(): Promise<void> {
  if (!await isDashboardReachable(getDashboardPort())) {
    await setupPromise
    showWindow()
    if (!dashboardProcess && !await checkCliInstalled()) {
      if (!await confirmCliInstall()) return
      notifyRenderer('install:status', { phase: 'installing' })
      const installResult = await installAiusageCli()
      if (!installResult.success) {
        notifyRenderer('install:status', { phase: 'failed', error: installResult.error })
        return
      }
    }
    notifyRenderer('install:status', { phase: 'launching' })
    const result = await launchDashboard()
    if (!result.success) {
      notifyRenderer('install:status', { phase: 'launch-failed', error: result.error })
      return
    }
    notifyRenderer('install:status', { phase: 'done' })
  }
  await shell.openExternal(`http://localhost:${getDashboardPort()}`)
}

function notifyRenderer(channel: string, payload: Record<string, unknown>): void {
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, payload)
  }
}

function loadExchangeRateCache(): ExchangeRateState {
  try {
    if (existsSync(FX_CACHE_FILE)) {
      const raw = JSON.parse(readFileSync(FX_CACHE_FILE, 'utf-8')) as ExchangeRateState
      if (raw.base === 'USD' && raw.target === 'CNY' && typeof raw.rate === 'number') {
        return raw
      }
    }
  } catch {
    // Fall through to empty state
  }

  return {
    base: 'USD',
    target: 'CNY',
    rate: null,
    fetchedAt: null,
    source: EXCHANGE_RATE_SOURCE,
  }
}

function saveExchangeRateCache(rate: ExchangeRateState): void {
  const dir = join(homedir(), '.aiusage')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(FX_CACHE_FILE, JSON.stringify(rate, null, 2), 'utf-8')
}

async function refreshExchangeRate(force = false): Promise<ExchangeRateState> {
  const hasFreshRate = exchangeRate.rate !== null &&
    exchangeRate.fetchedAt !== null &&
    Date.now() - exchangeRate.fetchedAt < FX_CACHE_TTL_MS

  if (!force && hasFreshRate) return exchangeRate
  if (exchangeRatePromise) return exchangeRatePromise

  exchangeRatePromise = (async () => {
    try {
      const { rate, date, source } = await fetchUsdCnyRate()

      exchangeRate = {
        base: 'USD',
        target: 'CNY',
        rate,
        fetchedAt: Date.now(),
        date,
        source,
      }
      saveExchangeRateCache(exchangeRate)
    } catch (error) {
      exchangeRate = {
        ...exchangeRate,
        error: error instanceof Error ? error.message : 'Failed to fetch exchange rate',
        source: EXCHANGE_RATE_SOURCE,
      }
    } finally {
      exchangeRatePromise = null
    }

    return exchangeRate
  })()

  return exchangeRatePromise
}

async function installAiusageCli(): Promise<{ success: boolean; error?: string }> {
  const { execFile } = nodeRequire('child_process') as typeof import('child_process')

  // Try npm first, fall back to pnpm, then yarn
  const managers = ['npm', 'pnpm', 'yarn']

  for (const pm of managers) {
    const args = pm === 'yarn'
      ? ['global', 'add', '@juliantanx/aiusage']
      : ['install', '-g', '@juliantanx/aiusage']

    const result = await new Promise<{ success: boolean; error?: string }>((resolve) => {
      execFile(pm, args, { timeout: 120_000, shell: true }, (err, _stdout, stderr) => {
        if (err) {
          resolve({ success: false, error: stderr || err.message })
        } else {
          resolve({ success: true })
        }
      })
    })

    if (result.success) return result
    // If this package manager isn't installed, try the next one
  }

  return { success: false, error: 'No package manager (npm/pnpm/yarn) could install @juliantanx/aiusage.' }
}

function checkCliInstalled(): Promise<boolean> {
  const { execFile } = nodeRequire('child_process') as typeof import('child_process')
  return new Promise((resolve) => {
    const command = process.platform === 'win32' ? 'where.exe aiusage' : 'command -v aiusage'
    execFile(command, { timeout: 10_000, shell: true }, (err) => {
      resolve(!err)
    })
  })
}

async function confirmCliInstall(): Promise<boolean> {
  const i18n = t(settings.locale)
  const options = {
    type: 'question' as const,
    message: i18n.installPrompt,
    buttons: [i18n.installConfirm, i18n.cancel],
    defaultId: 1,
    cancelId: 1,
  }
  const { response } = win && !win.isDestroyed()
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options)
  return response === 0
}

function runFirstParse(): Promise<{ success: boolean; error?: string }> {
  const { execFile } = nodeRequire('child_process') as typeof import('child_process')
  return new Promise((resolve) => {
    execFile('aiusage', ['parse'], { timeout: 120_000, shell: true }, (err, _stdout, stderr) => {
      if (err) {
        resolve({ success: false, error: stderr || err.message })
      } else {
        resolve({ success: true })
      }
    })
  })
}

async function autoSetup(): Promise<void> {
  showWindow()
  notifyRenderer('setup:status', { phase: 'checking' })

  // Check if CLI is installed
  const cliFound = await checkCliInstalled()

  if (!cliFound) {
    if (!await confirmCliInstall()) {
      notifyRenderer('setup:status', { phase: null })
      return
    }
    notifyRenderer('setup:status', { phase: 'installing' })
    const installResult = await installAiusageCli()
    if (!installResult.success) {
      notifyRenderer('setup:status', { phase: 'failed', error: installResult.error })
      return
    }
  }

  // Run first parse
  notifyRenderer('setup:status', { phase: 'parsing' })
  await runFirstParse()
  // Parse failure is not fatal — user may have no logs yet

  notifyRenderer('setup:status', { phase: 'done' })
  pushDataUpdate()
}

function getData() {
  if (!db && !quitting && existsSync(DB_PATH)) {
    db = new Database(DB_PATH, {
      readonly: true,
      nativeBinding: getWidgetNativeBindingPath(__dirname),
    })
  }
  return db && !quitting ? queryWidgetData(db, settings.rangeDays) : null
}

// IPC handlers
ipcMain.handle('widget:get-data', getData)

ipcMain.handle('widget:open-dashboard', async () => {
  await openDashboardAction()
})

ipcMain.handle('widget:get-settings', () => {
  return settings
})

ipcMain.handle('widget:get-exchange-rate', async () => {
  return refreshExchangeRate()
})

ipcMain.handle('widget:save-settings', (_event, newSettings: WidgetSettings) => {
  settings = newSettings
  saveSettings(settings)
  applyTheme(settings.theme)
  startAutoRefresh()
  pushDataUpdate()
  return settings
})

ipcMain.on('widget:hide-window', () => {
  win?.hide()
})

ipcMain.on('widget:resize-window', (_event, height: number) => {
  if (!win || !Number.isFinite(height)) return

  const bounds = win.getBounds()
  const displayBounds = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y }).workArea
  const nextHeight = Math.min(
    Math.max(Math.ceil(height), MIN_WINDOW_HEIGHT),
    displayBounds.height
  )

  if (Math.abs(bounds.height - nextHeight) < 2) return

  win.setSize(WINDOW_WIDTH, nextHeight, false)
  if (win.isVisible()) {
    positionWindowNearTray()
  }
})

function getDashboardPort(): number {
  try {
    if (existsSync(PORT_FILE)) {
      const port = parseInt(readFileSync(PORT_FILE, 'utf-8').trim(), 10)
      if (!isNaN(port) && port > 0) return port
    }
  } catch {}
  return DASHBOARD_PORT
}

async function isDashboardReachable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const http = nodeRequire('http') as typeof import('http')
    const req = http.get(`http://localhost:${port}`, (res) => {
      res.destroy()
      resolve(res.statusCode !== undefined && res.statusCode < 500)
    })
    req.on('error', () => resolve(false))
    req.setTimeout(200, () => { req.destroy(); resolve(false) })
  })
}

async function launchDashboard(): Promise<{ success: boolean; error?: string }> {
  if (await isDashboardReachable(getDashboardPort())) return { success: true }
  const { spawn } = nodeRequire('child_process') as typeof import('child_process')
  let failure: string | undefined

  if (!dashboardProcess) {
    const child = spawn('aiusage', ['serve'], {
      detached: true,
      stdio: 'ignore',
      shell: true,
    })
    dashboardProcess = child
    child.once('error', (error) => {
      failure = error.message
      dashboardProcess = null
    })
    child.once('exit', (code, signal) => {
      failure = `aiusage serve exited (${signal ?? code})`
      dashboardProcess = null
    })
    child.unref()
  }

  const deadline = Date.now() + 30_000
  do {
    if (await isDashboardReachable(getDashboardPort())) return { success: true }
    if (!dashboardProcess) return { success: false, error: failure ?? 'aiusage serve stopped' }
    await new Promise((resolve) => setTimeout(resolve, 200))
  } while (Date.now() < deadline)
  return { success: false, error: 'Dashboard did not respond within 30 seconds' }
}
