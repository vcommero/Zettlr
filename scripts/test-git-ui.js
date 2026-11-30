/* Component regressions, optionally in isolated Electron. No user settings, Git or network access. */
const { promises: fs } = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const webpack = require('webpack')
const { JSDOM } = require('jsdom')
const { spawn } = require('child_process')
const electronMode = process.argv.includes('--electron')

async function main () {
  const root = path.resolve(__dirname, '..')
  process.chdir(root)
  const output = await fs.mkdtemp(path.join(root, '.yarn/git-ui-smoke-'))
  try {
    const entry = path.join(output, 'entry.ts')
    await fs.writeFile(entry, `
      export {createApp, nextTick} from 'vue';
      export {createPinia} from 'pinia';
      export {useGitStore} from 'source/pinia/git';
      export {default as Diff} from '@common/vue/git/GitDiffView.vue';
      export {default as Authentication} from '@common/vue/git/GitAuthentication.vue';
      export {default as Sidebar} from 'source/win-main/sidebar/VersionControlTab.vue';
    `)
    // These pure UI fixtures need no native modules. Forge normally patches the
    // native asset relocator for sandboxed renderers; exclude it in this small harness.
    const config = require('../webpack.renderer.config')
    await new Promise((resolve, reject) => {
      const compiler = webpack({ ...config, mode: 'development', target: electronMode ? 'web' : 'node', devtool: false,
        module: { ...config.module, rules: config.module.rules.filter(rule => rule.use?.loader !== '@vercel/webpack-asset-relocator-loader').map(rule => rule.loader === 'vue-loader' ? { ...rule, options: { ...rule.options, isServerBuild: false } } : rule) },
        entry, output: { path: output, filename: 'ui.js', library: electronMode ? { type: 'var', name: 'GitUI' } : { type: 'commonjs2' }, publicPath: '' } })
      compiler.run((error, stats) => compiler.close(() => {
        if (error || stats.hasErrors()) {reject(error || new Error(stats.toString({ all: false, errors: true })))} else {resolve()}
      }))
    })
    if (electronMode) {
      const html = path.join(output, 'index.html')
      await fs.writeFile(path.join(output, 'bridge.js'), 'window.ipc={on:()=>()=>{},invoke:async()=>({ok:true,value:{available:false,executable:""}})}')
      await fs.writeFile(html, '<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; script-src &apos;self&apos;; style-src &apos;self&apos; &apos;unsafe-inline&apos;"></head><body><div id="app"></div><script src="bridge.js"></script><script src="ui.js"></script></body></html>')
      const driver = path.join(output, 'electron.cjs')
      await fs.writeFile(driver, `
        const {app, BrowserWindow, session} = require('electron');
        app.setPath('userData', ${JSON.stringify(path.join(output, 'user-data'))});
        app.disableHardwareAcceleration();
        const timer=setTimeout(()=>{console.error('Electron UI smoke timed out');app.exit(1)},30000);
        app.whenReady().then(async()=>{
          session.defaultSession.webRequest.onBeforeRequest((details, callback)=>callback({cancel: !/^(file:|about:|data:)/.test(details.url)}));
          const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
          win.webContents.on('console-message', (event, ...details)=>console.error('Renderer:', event.message ?? details.join(' ')));
          win.webContents.on('render-process-gone',(_,details)=>{console.error(details);app.exit(1)});
          await win.loadFile(${JSON.stringify(html)});
          await win.webContents.executeJavaScript('(' + ${JSON.stringify(electronChecks.toString())} + ')()');
          clearTimeout(timer);console.log('Electron/Chromium Git component checks passed under Xvfb.');app.exit(0);
        }).catch(error=>{console.error(error);app.exit(1)});
      `)
      await new Promise((resolve, reject) => {
        const executable = require('electron')
        const args = [executable, '--no-sandbox', driver]
        const child = spawn(process.platform === 'linux' && !process.env.DISPLAY ? 'xvfb-run' : executable,
          process.platform === 'linux' && !process.env.DISPLAY ? ['-a', ...args] : args.slice(1),
          { cwd: root, stdio: 'inherit', env: { ...process.env, TMPDIR: output, XDG_CACHE_HOME: output } })
        child.on('error', reject)
        child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Electron component checks exited ${code}`)))
      })
      return
    }
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="app"></div></body></html>', { url: 'http://localhost/' })
    for (const key of ['window', 'document', 'Element', 'HTMLElement', 'SVGElement', 'Node']) {global[key] = key === 'window' ? dom.window : dom.window[key]}
    const requests = [], listeners = new Map()
    let available = false
    const repository = { id: 'a'.repeat(64), root: '/fixture', gitDir: '/fixture/.git', commonDir: '/fixture/.git' }
    const snapshot = {
      repository, remotes: [], branches: [], unsavedFiles: [],
      workflow: { token: 'e'.repeat(64), operation: 'none', upstream: null, pullPolicy: null, unsupportedPolicy: false },
      status: { branch: 'main', head: 'b'.repeat(40), upstream: null, ahead: 0, behind: 0, indexToken: 'c'.repeat(64), files: [] }
    }
    dom.window.ipc = {
      on: (channel, callback) => { listeners.set(channel, callback); return () => listeners.delete(channel) },
      invoke: async (channel, request) => {
        assert.equal(channel, 'git-provider'); requests.push(request)
        const values = { availability: { available, executable: '/fixture/git' }, list: [repository], status: snapshot,
          diagnostics: { nameConfigured: true, emailConfigured: true, signingEnabled: true, signingFormat: 'ssh', signingKeyConfigured: true, credentialHelperConfigured: true, sshAgentEnvironment: false } }
        return { ok: true, value: values[request.command] }
      }
    }
    const ui = require(path.join(output, 'ui.js'))
    const tick = async () => { for (let i = 0; i < 8; i++) {await ui.nextTick(); await new Promise(resolve => setTimeout(resolve, 0))} }
    const mount = component => {
      const app = ui.createApp(component)
      const pinia = ui.createPinia(); app.use(pinia)
      app.mount('#app')
      return { app, store: ui.useGitStore(pinia) }
    }
    const button = text => [...dom.window.document.querySelectorAll('button')].find(item => item.textContent.trim() === text)
    let state = mount(ui.Sidebar); await tick()
    assert.equal(button('Attach Repository…').disabled, true)
    assert.equal(button('Installation Help').disabled, false)
    assert.ok(!requests.some(request => ['stage', 'commit', 'fetch', 'push'].includes(request.command)))
    state.app.unmount(); assert.equal(listeners.size, 0)

    available = true
    snapshot.status.files = Array.from({ length: 250 }, (_, i) => ({ path: `note-${i}.md`, index: 'M', worktree: '.', conflict: false }))
    state = mount(ui.Sidebar); await tick()
    assert.equal(dom.window.document.querySelectorAll('.git-files li').length, 100)
    assert.ok(dom.window.document.body.textContent.includes('all 250 staged files'))
    button('Next files').click(); await tick()
    assert.ok(dom.window.document.body.textContent.includes('note-100.md'))
    button('Unstage').click(); await tick()
    assert.deepEqual(requests.find(request => request.command === 'unstage').paths, ['note-100.md'])
    state.store.snapshot.workflow.operation = 'merge'; await tick()
    assert.ok(button('Continue Merge / Rebase'))
    assert.equal(button('Commit Staged Changes').disabled, true)
    state.app.unmount()

    state = mount(ui.Authentication)
    state.store.selectedId = repository.id; state.store.snapshot = snapshot; await tick()
    const before = requests.length
    button('Check local configuration (offline)').click(); await tick()
    assert.deepEqual(requests.slice(before).map(request => request.command), ['diagnostics'])
    assert.ok(dom.window.document.body.textContent.includes('Commit signing enabled: Yes'))
    assert.ok(dom.window.document.body.textContent.includes('No network access runs until you request'))
    state.app.unmount()

    const patch = 'diff --git a/n b/n\n@@ -1 +1 @@\n-old <script>\n+new <script>'
    const app = ui.createApp(ui.Diff, { patch }); app.mount('#app'); await tick()
    assert.ok(dom.window.document.querySelector('pre').textContent.includes('<script>'))
    assert.equal(dom.window.document.querySelectorAll('#app script').length, 0)
    const select = dom.window.document.querySelector('select'); select.value = 'split'; select.dispatchEvent(new dom.window.Event('change')); await tick()
    assert.ok(dom.window.document.querySelector('.split-viewport table'))
    assert.ok(dom.window.document.querySelector('.changed'))
    assert.equal(dom.window.document.querySelectorAll('#app script').length, 0)
    app.unmount(); dom.window.close()
    console.log('Git UI component checks passed: missing Git, pagination/exact paths, conflict controls, offline diagnostics, safe split diff.')
  } finally {if (process.env.GIT_UI_KEEP_ARTIFACTS !== '1') {await fs.rm(output, { recursive: true, force: true })} else {console.log('Git UI artifacts:', output)}}
}

main().catch(error => { console.error(error); process.exitCode = 1 })

// Executed only in an isolated Chromium renderer, never in a user window/repository.
async function electronChecks () {
  const ui = window.GitUI
  const assert = (condition, message) => { if (!condition) {throw new Error(message)} }
  const tick = async () => { for (let i = 0; i < 8; i++) {await ui.nextTick(); await new Promise(resolve => setTimeout(resolve, 0))} }
  let app = ui.createApp(ui.Sidebar); app.use(ui.createPinia()); app.mount('#app'); await tick()
  const button = text => [...document.querySelectorAll('button')].find(item => item.textContent.trim() === text)
  assert(button('Attach Repository…').disabled, 'Missing Git must disable attachment')
  assert(!button('Installation Help').disabled, 'Missing Git must not disable help')
  app.unmount()
  app = ui.createApp(ui.Diff, { patch: 'diff --git a/n b/n\n@@ -1 +1 @@\n-old <script>\n+new <script>' })
  app.mount('#app'); await tick()
  const select = document.querySelector('select'); select.value = 'split'; select.dispatchEvent(new Event('change')); await tick()
  assert(document.querySelector('.split-viewport table'), 'Split comparison must render')
  assert(document.querySelector('.changed'), 'Changed words must be emphasized')
  assert(!document.querySelector('#app script'), 'Source text must not become executable markup')
  app.unmount()
}
