/* Linux packaged-app smoke: always creates a private Xvfb session and disposable
 * HOME/profile/repository. No user remotes or credentials. Requires Node 22+,
 * system Git, xvfb-run, dbus-run-session, Python 3, libX11/libXtst and ImageMagick.
 * Usage: node scripts/test-git-package.js /path/to/packaged/Zettlr [--missing-git|--transfers]
 * Test-only --no-sandbox is not a production security/sandbox acceptance check.
 */
const fs = require('fs').promises, path = require('path'), crypto = require('crypto'), assert = require('assert/strict')
const { createWriteStream } = require('fs')
const { execFileSync, spawn } = require('child_process')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function connect (url) {
  const socket = new WebSocket(url), pending = new Map(); let id = 0
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  socket.addEventListener('message', event => {
    const value = JSON.parse(event.data)
    if (value.id && pending.has(value.id)) {
      const callback = pending.get(value.id); pending.delete(value.id); clearTimeout(callback.timer)
      value.error ? callback.reject(new Error(value.error.message)) : callback.resolve(value.result)
    }
  })
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const key = ++id
    const timer = setTimeout(() => { pending.delete(key); reject(new Error(`CDP ${method} timed out`)) }, 30000)
    pending.set(key, { resolve, reject, timer }); socket.send(JSON.stringify({ id: key, method, params }))
  })
  socket.addEventListener('close', () => {
    for (const callback of pending.values()) {clearTimeout(callback.timer); callback.reject(new Error('CDP connection closed'))}
    pending.clear()
  })
  return { call, close: () => socket.close(), evaluate: async expression => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) {throw new Error(JSON.stringify(result.exceptionDetails))}
    return result.result.value
  } }
}
;(async () => {
  assert.equal(process.platform, 'linux', 'This fixture currently supports Linux only')
  const missingGit = process.argv[3] === '--missing-git'
  const transfers = process.argv[3] === '--transfers'
  assert.ok(process.argv.length === 3 || (process.argv.length === 4 && (missingGit || transfers)),
    'Usage: node scripts/test-git-package.js /path/to/packaged/Zettlr [--missing-git|--transfers]')
  const binary = path.resolve(process.argv[2])
  const workspace = path.resolve(__dirname, '..')
  process.chdir(workspace)
  await fs.mkdir('.yarn', { recursive: true })
  await fs.access(binary)
  const root = await fs.mkdtemp(path.resolve('.yarn/r-'))
  // Linux Unix-domain sockets have a 108-byte pathname limit. A long workspace
  // path needs a shorter checkout location, not a system/user profile fallback.
  assert.ok(Buffer.byteLength(path.join(root, 'tmp/scoped_dirXXXXXX/SingletonSocket')) < 108,
    'Workspace path is too long for Chromium sockets; run from a shorter checkout path')
  await fs.writeFile(path.join(root, 'test-owned'), 'git-package-smoke')
  const profile = path.join(root, 'profile'), repo = path.join(root, 'notes'), home = path.join(root, 'home')
  const record = async details => {
    const contents = JSON.stringify({ root, binary, profile, ...details }, null, 2)
    await fs.writeFile(path.join(root, 'result.json'), contents)
    await fs.writeFile('.yarn/git-packaged-runtime.json', contents)
  }
  for (const dir of [profile, repo, home, path.join(root, 'tmp'), path.join(root, 'runtime')]) {await fs.mkdir(dir, { mode: 0o700 })}
  const globalConfig = path.join(home, 'gitconfig'); await fs.writeFile(globalConfig, '')
  const excluded = new Set(['SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'SSH_ASKPASS', 'GH_TOKEN', 'GITHUB_TOKEN', 'DBUS_SESSION_BUS_ADDRESS', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE'])
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_') && !excluded.has(key)))
  Object.assign(env, { HOME: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: path.join(root, 'cache'), XDG_DATA_HOME: path.join(root, 'data'), XDG_RUNTIME_DIR: path.join(root, 'runtime'), TMPDIR: path.join(root, 'tmp'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig })
  const gitExecutable = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const git = (...args) => execFileSync(gitExecutable, args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '--initial-branch=main'); git('config', 'user.name', 'Package Test'); git('config', 'user.email', 'test@example.invalid'); git('config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(repo, 'note.md'), '# Packaged fixture\n')
  await fs.writeFile(path.join(repo, 'removed.md'), 'Removed on other branch\n')
  git('add', '--', 'note.md', 'removed.md'); git('commit', '-m', 'initial fixture')
  git('switch', '-c', 'other')
  await fs.writeFile(path.join(repo, 'note.md'), '# Other branch contents\n')
  git('rm', '--', 'removed.md'); git('add', '--', 'note.md'); git('commit', '-m', 'other branch')
  git('switch', 'main')
  const windowIds = [crypto.randomUUID(), crypto.randomUUID()]
  const leafIds = [crypto.randomUUID(), crypto.randomUUID()]
  const doc = {path: path.join(repo, 'note.md'), pinned:false}
  await fs.writeFile(path.join(profile, 'documents.yaml'), JSON.stringify(Object.fromEntries(windowIds.map((id,i) => [id, { type:'leaf', id:leafIds[i], openFiles:[doc, {path:path.join(repo,'removed.md'), pinned:false}], activeFile:doc }]))))
  const gitDir = path.join(repo, '.git')
  const repository = { root: repo, gitDir, commonDir: gitDir, id: crypto.createHash('sha256').update(JSON.stringify([repo, gitDir, gitDir])).digest('hex') }
  await fs.writeFile(path.join(profile, 'config.json'), JSON.stringify({ version: require('../package.json').version, appLang: 'en-US', git: { enabled: true }, app: { openFiles: [path.join(repo, 'note.md')], openWorkspaces: [repo] }, window: { sidebarVisible: true, currentSidebarTab: 'git' }, system: { checkForUpdates: false, leaveAppRunning: false } }))
  // Test-owned trust applies ONLY to the fresh disposable repository above.
  await fs.writeFile(path.join(profile, 'git-repositories.json'), JSON.stringify({ executable: missingGit ? path.join(root, 'missing-git') : gitExecutable, repositories: [repository] }))
  await record({ status: 'started' })
  let port, exited = false, spawnError, main, history, second
  const child = spawn('xvfb-run', ['-a', 'dbus-run-session', '--', '/bin/sh', '-c', 'printf \"%s\" \"$DISPLAY\" > \"$1\"; shift; exec \"$@\"', 'fixture', path.join(root, 'display'), binary, '--no-sandbox', '--disable-hardware-acceleration', '--disable-gpu', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--data-dir=${profile}`], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.on('error', error => { spawnError = error; exited = true })
  child.on('exit', () => { exited = true })
  const log = createWriteStream(path.join(root, 'application.log'))
  const output = chunk => {
    log.write(chunk)
    const found = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(chunk.toString())
    if (found) {port = found[1]}
  }
  child.stdout.on('data', output); child.stderr.on('data', output)
  const wait = async action => {
    const deadline = Date.now() + 60000
    while (Date.now() < deadline) {
      if (exited) {throw spawnError ?? new Error('Packaged application exited before checks completed; inspect application.log')}
      const value = await action(); if (value) {return value}; await sleep(200)
    }
    throw new Error('Packaged runtime check timed out')
  }
  try {
    await wait(async () => port)
    const pages = async () => await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const target = await wait(async () => (await pages()).find(page => page.type === 'page' && page.url.includes('/main_window/')))
    main = await connect(target.webSocketDebuggerUrl)
    const secondTarget = await wait(async () => (await pages()).find(page => page.type === 'page' && page.url.includes('/main_window/') && page.id !== target.id))
    second = await connect(secondTarget.webSocketDebuggerUrl)
    for (const page of [main,second]) {
      await page.evaluate(`window.gitSmokeErrors = [];
        const report = value => window.gitSmokeErrors.push(value?.stack ?? String(value));
        const original = console.error;
        console.error = (...args) => { args.forEach(report); original(...args) };
        window.addEventListener('error', event => report(event.error ?? event.message));
        window.addEventListener('unhandledrejection', event => report(event.reason)); true`)
      await wait(async () => await page.evaluate("Boolean(document.querySelector('.cm-content'))"))
      assert.ok((await page.evaluate("document.querySelector('.cm-content').innerText")).includes('Packaged fixture'))
    }
    const display = (await fs.readFile(path.join(root, 'display'), 'utf8')).trim()
    const keys = (...args) => execFileSync('python3', [path.join(__dirname, 'test-git-package-keys.py'), root, ...args], {env, encoding:'utf8'})
    const dialog = async title => await wait(async () => JSON.parse(keys()).some(([,name]) => name === title))
    await main.evaluate("window.config.set('editor.autoSave','off')")
    await main.evaluate("document.querySelector('.cm-content').focus()")
    await main.call('Input.insertText', {text:'Shared real editor text '})
    await wait(async () => (await second.evaluate("document.querySelector('.cm-content').innerText")).includes('Shared real editor text'))
    const modified = await main.evaluate("window.ipc.invoke('documents-provider', {command:'get-file-modification-status'})")
    assert.ok(modified.includes(path.join(repo,'note.md')))
    await main.evaluate(`window.ipc.invoke('documents-provider', {command:'save-file',payload:{path:${JSON.stringify(path.join(repo,'note.md'))}}})`)
    assert.ok((await fs.readFile(path.join(repo,'note.md'),'utf8')).includes('Shared real editor text'))
    await wait(async () => await main.evaluate("Boolean(window.ipc && document.querySelector('#sidebar-git'))"))
    const request = async value => {
      const response = await main.evaluate(`window.ipc.invoke('git-provider', ${JSON.stringify(value)})`)
      assert.equal(response.ok, true, response.error)
      return response.value
    }
    if (missingGit) {
      const availability = await request({ command: 'availability' })
      assert.equal(availability.available, false)
      assert.ok(availability.reason)
      const controls = await main.evaluate(`(() => {
        const button = text => [...document.querySelectorAll('#sidebar-git button')].find(item => item.textContent.trim() === text)
        return { attachDisabled: button('Attach Repository…')?.disabled,
          helpDisabled: button('Installation Help')?.disabled, checkDisabled: button('Check Again')?.disabled }
      })()`)
      assert.deepEqual(controls, { attachDisabled: true, helpDisabled: false, checkDisabled: false })
      assert.equal(git('log', '-1', '--format=%s'), 'initial fixture')
      assert.equal(git('diff', '--cached', '--name-only'), '')
      for (const page of [main, second]) {assert.deepEqual(await page.evaluate('window.gitSmokeErrors'), [])}
      await record({ status: 'passed',
        checks: ['missing Git diagnosed', 'Git actions disabled', 'installation/check-again usable',
          'two real editors still synchronize and save without Git', 'no accidental staging/commit'] })
      console.log('Packaged missing-Git checks passed:', root)
      return
    }
    assert.equal((await request({ command: 'availability' })).available, true)
    assert.equal((await request({ command: 'list' }))[0].id, repository.id)
    let snapshot = await request({ command: 'status', repositoryId: repository.id })
    assert.equal(snapshot.status.branch, 'main')
    await request({ command: 'stage', repositoryId: repository.id, paths: ['note.md'] })
    snapshot = await request({ command: 'status', repositoryId: repository.id })
    assert.ok(snapshot.status.files.some(file => file.path === 'note.md' && file.index === 'M'))
    await request({ command: 'commit', repositoryId: repository.id, message: 'packaged IPC commit', indexToken: snapshot.status.indexToken })
    assert.equal(git('log', '-1', '--format=%s'), 'packaged IPC commit')
    const commits = await request({ command: 'history', repositoryId: repository.id, skip: 0 })
    assert.equal(commits.commits.length, 3)
    const patch = await request({ command: 'compare-commits', repositoryId: repository.id, from: git('rev-parse','main~1'), to: git('rev-parse','main') })
    assert.ok(patch.includes('Shared real editor text'))
    const diagnostic = await request({ command: 'diagnostics', repositoryId: repository.id })
    assert.equal(diagnostic.nameConfigured, true)
    await request({ command: 'open-history', repositoryId: repository.id, path: 'note.md' })
    const gitTarget = await wait(async () => (await pages()).find(page => page.type === 'page' && page.url.includes('/git/')))
    history = await connect(gitTarget.webSocketDebuggerUrl)
    await wait(async () => await history.evaluate("Boolean(document.querySelector('#git-history li button'))"))
    assert.ok((await history.evaluate('document.body.innerText')).includes('packaged IPC commit'))
    await history.call('Page.enable')
    const screenshot = await history.call('Page.captureScreenshot', { format: 'png' })
    await fs.writeFile(path.join(root, 'history.png'), Buffer.from(screenshot.data, 'base64'))
    // Real native approval and real prepare/reconcile acknowledgements from both editors.
    snapshot = await request({command:'status',repositoryId:repository.id})
    const switchRequest = {command:'switch-branch',repositoryId:repository.id,ref:'refs/heads/other',oid:git('rev-parse','other'),indexToken:snapshot.status.indexToken}
    await main.evaluate(`window.switchResult = null; window.ipc.invoke('git-provider', ${JSON.stringify(switchRequest)}).then(value=>window.switchResult=value); true`)
    await dialog('Confirm repository change')
    // Assert native Cancel is the default and leaves both branch and buffers untouched.
    keys('Confirm repository change','Return')
    await wait(async () => await main.evaluate('window.switchResult'))
    assert.equal((await main.evaluate('window.switchResult')).value,false)
    assert.equal(git('branch','--show-current'),'main')
    await main.evaluate(`window.switchResult = null; window.ipc.invoke('git-provider', ${JSON.stringify(switchRequest)}).then(value=>window.switchResult=value); true`)
    await dialog('Confirm repository change')
    execFileSync('import',['-display',display,'-window','root',path.join(root,'native-confirm.png')])
    keys('Confirm repository change','Tab','Return')
    await wait(async () => await main.evaluate('window.switchResult'))
    const switched = await main.evaluate('window.switchResult'); assert.equal(switched.ok,true,switched.error)
    assert.equal(git('branch','--show-current'),'other')
    for (const page of [main,second]) {
      await wait(async () => (await page.evaluate("document.querySelector('.cm-content')?.innerText ?? ''")).includes('Other branch contents'))
      await wait(async () => await page.evaluate("document.querySelector('.cm-content').contentEditable === 'true'"))
      const id = await page.evaluate("new URL(location.href).searchParams.get('window_id')")
      const config = await page.evaluate(`window.ipc.invoke('documents-provider',{command:'retrieve-tab-config',payload:{windowId:${JSON.stringify(id)}}})`)
      assert.ok(!config.openFiles.some(file=>file.path.endsWith('/removed.md')))
    }
    await second.evaluate("document.querySelector('.cm-content').focus()")
    await second.call('Input.insertText',{text:'After transition '})
    await wait(async () => (await main.evaluate("document.querySelector('.cm-content').innerText")).includes('After transition'))
    await main.evaluate(`window.ipc.invoke('documents-provider', {command:'save-file',payload:{path:${JSON.stringify(path.join(repo,'note.md'))}}})`)
    assert.ok((await fs.readFile(path.join(repo,'note.md'),'utf8')).includes('Other branch contents'))
    const beforeUnsaved = await fs.readFile(path.join(repo,'note.md'),'utf8')
    await second.evaluate("document.querySelector('.cm-content').focus()")
    await second.call('Input.insertText',{text:'Unsaved protected text '})
    await wait(async () => (await main.evaluate("document.querySelector('.cm-content').innerText")).includes('Unsaved protected text'))
    snapshot = await request({command:'status',repositoryId:repository.id})
    const back = {command:'switch-branch',repositoryId:repository.id,ref:'refs/heads/main',oid:git('rev-parse','main'),indexToken:snapshot.status.indexToken}
    const startBack = async () => {
      await main.evaluate(`window.switchResult = null; window.ipc.invoke('git-provider', ${JSON.stringify(back)}).then(value=>window.switchResult=value); true`)
      await dialog('Confirm repository change'); keys('Confirm repository change','Tab','Return')
      await dialog('Save before changing the working tree?')
    }
    await startBack()
    // Both editors must be frozen while the unsaved-files decision is pending.
    for (const page of [main,second]) {
      assert.equal(await page.evaluate("document.querySelector('.cm-content').contentEditable"),'false')
    }
    keys('Save before changing the working tree?','Return')
    await wait(async () => await main.evaluate('window.switchResult'))
    assert.equal((await main.evaluate('window.switchResult')).ok,false)
    assert.equal(git('branch','--show-current'),'other')
    assert.equal(await fs.readFile(path.join(repo,'note.md'),'utf8'),beforeUnsaved)
    for (const page of [main,second]) {
      assert.ok((await page.evaluate("document.querySelector('.cm-content').innerText")).includes('Unsaved protected text'))
      await wait(async () => await page.evaluate("document.querySelector('.cm-content').contentEditable === 'true'"))
    }
    await startBack()
    keys('Save before changing the working tree?','Tab','Return')
    await wait(async () => await main.evaluate('window.switchResult'))
    const dirty = await main.evaluate('window.switchResult')
    assert.equal(dirty.ok,false); assert.match(dirty.error,/Commit or otherwise resolve/)
    assert.equal(git('branch','--show-current'),'other')
    assert.ok((await fs.readFile(path.join(repo,'note.md'),'utf8')).includes('Unsaved protected text'))
    if (transfers) {
      // All "remote" operations below use a fresh local bare repository. No
      // GitHub connection, credential helper or SSH agent is exercised here.
      const bare = path.join(root, 'remote.git'), peer = path.join(root, 'peer')
      git('init', '--bare', '--initial-branch=other', bare)
      git('remote', 'add', 'origin', bare)
      const peerGit = (...args) => execFileSync(gitExecutable, args, { cwd: peer, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
      const status = async () => await request({ command: 'status', repositoryId: repository.id })
      const commitSaved = async message => {
        await request({ command: 'stage', repositoryId: repository.id, paths: ['note.md'] })
        const current = await status()
        await request({ command: 'commit', repositoryId: repository.id, message, indexToken: current.status.indexToken })
      }
      const edit = async text => {
        await main.evaluate("document.querySelector('.cm-content').focus()")
        await main.call('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
        await main.call('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 })
        await main.call('Input.insertText', { text })
        await wait(async () => (await second.evaluate("document.querySelector('.cm-content').innerText")).includes(text.trim()))
        await main.evaluate(`window.ipc.invoke('documents-provider', {command:'save-file',payload:{path:${JSON.stringify(path.join(repo,'note.md'))}}})`)
        assert.equal(await fs.readFile(path.join(repo, 'note.md'), 'utf8'), text)
      }
      const transfer = async (command, options = {}) => {
        const current = await status()
        const value = { command, repositoryId: repository.id, remote: 'origin', branch: command === 'fetch' ? undefined : 'other', token: current.workflow.token, ...options }
        await main.evaluate(`window.transferResult = null; window.ipc.invoke('git-provider', ${JSON.stringify(value)}).then(value=>window.transferResult=value); true`)
        await dialog('Confirm Git transfer'); keys('Confirm Git transfer', 'Tab', 'Return')
        return await wait(async () => await main.evaluate('window.transferResult'))
      }
      const success = response => assert.equal(response.ok, true, response.error)
      await commitSaved('save protected fixture')
      success(await transfer('push', { publish: true }))
      assert.deepEqual((await status()).workflow.upstream, { remote: 'origin', branch: 'other' })
      git('clone', '--branch', 'other', '--', bare, peer)
      peerGit('config', 'user.name', 'Peer Test'); peerGit('config', 'user.email', 'peer@example.invalid'); peerGit('config', 'commit.gpgsign', 'false')
      const incoming = async text => {
        await fs.writeFile(path.join(peer, 'note.md'), text)
        peerGit('add', '--', 'note.md'); peerGit('commit', '-m', 'peer changes'); peerGit('push', 'origin', 'other')
      }
      const remoteHead = () => git('--git-dir', bare, 'rev-parse', 'refs/heads/other')
      await incoming('# Incoming packaged pull\n')
      const oldHead = git('rev-parse', 'HEAD')
      success(await transfer('fetch'))
      assert.equal(git('rev-parse', 'HEAD'), oldHead)
      assert.equal((await status()).status.behind, 1)
      success(await transfer('pull', { policy: 'ff-only' }))
      for (const page of [main, second]) {
        await wait(async () => (await page.evaluate("document.querySelector('.cm-content').innerText")).includes('Incoming packaged pull'))
      }
      await edit('# Sync from packaged editor\n'); await commitSaved('native Sync fixture')
      success(await transfer('sync'))
      assert.equal(remoteHead(), git('rev-parse', 'HEAD'))
      peerGit('pull', '--ff-only')
      await incoming('# Remote conflict\n')
      await edit('# Local conflict\n'); await commitSaved('local conflict')
      const beforeConflict = remoteHead()
      const conflicted = await transfer('sync', { policy: 'merge' })
      assert.equal(conflicted.ok, false)
      assert.equal((await status()).workflow.operation, 'merge')
      assert.equal(remoteHead(), beforeConflict, 'Conflicted Sync must not push')
      await edit('# Resolved in packaged editor\n')
      await request({ command: 'stage', repositoryId: repository.id, paths: ['note.md'] })
      await request({ command: 'continue-operation', repositoryId: repository.id, token: (await status()).workflow.token })
      assert.equal((await status()).workflow.operation, 'none')
      assert.equal(git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 3)
      assert.equal(remoteHead(), beforeConflict, 'Continue must not resume Sync/publication')
      success(await transfer('push'))
      peerGit('pull', '--ff-only')
      await incoming('# Remote abort fixture\n')
      await edit('# Local abort fixture\n'); await commitSaved('local rebase abort')
      const beforeRebase = git('rev-parse', 'HEAD')
      assert.equal((await transfer('pull', { policy: 'rebase' })).ok, false)
      assert.equal((await status()).workflow.operation, 'rebase')
      const abort = async confirm => {
        const value = { command: 'abort-operation', repositoryId: repository.id, token: (await status()).workflow.token }
        await main.evaluate(`window.abortResult = null; window.ipc.invoke('git-provider', ${JSON.stringify(value)}).then(value=>window.abortResult=value); true`)
        await dialog('Abort unfinished Git operation?')
        keys('Abort unfinished Git operation?', ...(confirm ? ['Tab', 'Return'] : ['Return']))
        return await wait(async () => await main.evaluate('window.abortResult'))
      }
      assert.equal((await abort(false)).ok, false)
      assert.equal((await status()).workflow.operation, 'rebase')
      success(await abort(true))
      assert.equal((await status()).workflow.operation, 'none')
      assert.equal(git('rev-parse', 'HEAD'), beforeRebase)
      for (const page of [main, second]) {
        await wait(async () => (await page.evaluate("document.querySelector('.cm-content').innerText")).includes('Local abort fixture'))
      }
    }
    await main.evaluate("window.config.set('git.enabled',false)")
    const disabled = await main.evaluate("window.ipc.invoke('git-provider',{command:'availability'})")
    assert.equal(disabled.ok,false); assert.match(disabled.error,/Enable Version Control/)
    // Config updates and CodeMirror measurements finish on later animation frames.
    await sleep(1000)
    for (const page of [main, second]) {assert.deepEqual(await page.evaluate('window.gitSmokeErrors'), [])}
    await record({ status: 'passed', checks: ['packaged startup', 'real main-renderer IPC', 'trusted disposable repository', 'status/stage/exact-index commit', 'history/commit comparison', 'offline diagnostics', 'Git history renderer/preload', 'disable integration','two real windows/shared CodeMirror edits/save','native default Cancel','guarded switch and both-window reload','removed tabs closed','post-transition edits synchronized','both editors frozen during unsaved decision','native unsaved Cancel preserves buffers and disk','Save and Continue preserves text and refuses dirty checkout', ...(transfers ? ['local bare-remote publish/upstream', 'native Fetch/Pull/Push/Sync', 'both editors reload after Pull', 'conflicted Sync does not publish', 'merge Continue does not push', 'native rebase Abort Cancel and confirm'] : [])] })
    console.log('Packaged Git / native-dialog / multi-window checks passed:', root)
  } catch (error) {
    await record({ status: 'failed', error: String(error) }); throw error
  } finally {
    if (main) {await Promise.race([main.call('Browser.close').catch(() => {}), sleep(1500)]); main.close()}
    history?.close(); second?.close()
    for (let i = 0; i < 20 && !exited; i++) {await sleep(100)}
    if (!exited) {try {process.kill(-child.pid, 'SIGTERM')} catch {}}
    child.stdout.off('data', output); child.stderr.off('data', output)
    log.end()
  }
})().catch(error => {console.error(error); process.exitCode = 1})
