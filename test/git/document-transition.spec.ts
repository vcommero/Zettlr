import { strict as assert } from 'assert'
import { WorkingTreeTransition, DocumentIOQueue, type WorkingTreeTransitionHost } from '../../source/app/service-providers/documents/working-tree-transition'
import { TransitionClients } from '../../source/app/service-providers/documents/transition-clients'
import { EditorTransitionRegistry, type TransitionEditor } from '../../source/common/modules/markdown-editor/transition-registry'
import { deferred } from './test-utils'

describe('Working-tree document barrier', () => {
  let barrier: WorkingTreeTransition
  let host: WorkingTreeTransitionHost
  let events: string[]
  beforeEach(() => {
    barrier = new WorkingTreeTransition()
    events = []
    host = {
      suspend: () => { events.push('suspend') },
      prepare: async () => { events.push('prepare') },
      drain: async () => { assert.equal(barrier.phase, 'sealed'); events.push('drain') },
      saveOrCancel: async () => { events.push('save'); return true },
      reconcile: async () => { assert.equal(barrier.phase, 'reconciling'); events.push('reconcile') },
      release: () => { assert.equal(barrier.phase, undefined); events.push('release') }
    }
  })

  it('freezes, drains, saves and reconciles before releasing', async () => {
    const value = await barrier.run(host, async () => { assert.equal(barrier.phase, 'sealed'); events.push('git'); return 42 })
    assert.equal(value, 42)
    assert.deepEqual(events, ['suspend', 'prepare', 'drain', 'save', 'git', 'reconcile', 'release'])
  })

  it('does not run Git after Cancel and still releases every editor', async () => {
    host.saveOrCancel = async () => false
    await assert.rejects(barrier.run(host, async () => { events.push('must not run') }), /cancelled/)
    assert.deepEqual(events, ['suspend', 'prepare', 'drain', 'release'])
  })

  it('reconciles actual disk state after a partially failed operation', async () => {
    await assert.rejects(barrier.run(host, async () => { events.push('partial git'); throw new Error('integration conflict') }), /conflict/)
    assert.deepEqual(events.slice(-3), ['partial git', 'reconcile', 'release'])
  })

  it('fails closed if any editor cannot flush or any save fails', async () => {
    host.prepare = async () => { throw new Error('unsynced') }
    await assert.rejects(barrier.run(host, async () => { assert.fail('Git must not run') }), /unsynced/)
    assert.deepEqual(events, ['suspend', 'release'])
    host.prepare = async () => {}
    host.saveOrCancel = async () => { throw new Error('disk full') }
    await assert.rejects(barrier.run(host, async () => { assert.fail('Git must not run') }), /disk full/)
    assert.equal(barrier.phase, undefined)
  })

  it('releases guards even if reconciliation fails', async () => {
    host.reconcile = async () => { throw new Error('reload failed') }
    await assert.rejects(barrier.run(host, async () => {}), /reload failed/)
    assert.equal(barrier.phase, undefined)
    assert.equal(events.at(-1), 'release')
  })

  it('rejects simultaneous transitions and checks cancellation before Git starts', async () => {
    const gate = deferred<void>()
    const entered = deferred<void>()
    const controller = new AbortController()
    host.prepare = async () => { entered.resolve(); await gate.promise }
    const first = barrier.run(host, async () => { assert.fail('Git must not run') }, controller.signal)
    await entered.promise
    await assert.rejects(barrier.run(host, async () => {}), /Another working-tree/)
    controller.abort()
    gate.resolve()
    await assert.rejects(first, /cancelled/)
    assert.equal(events.at(-1), 'release')
  })

  it('passes shutdown cancellation to an active operation and waits for reconciliation', async () => {
    const entered = deferred<void>()
    const running = barrier.run(host, async signal => {
      entered.resolve()
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
      throw new Error('cancelled')
    })
    const failure = assert.rejects(running, /cancelled/)
    await entered.promise
    await barrier.shutdown()
    await failure
    assert.deepEqual(events.slice(-2), ['reconcile', 'release'])
  })
})

describe('Document I/O drain', () => {
  it('serializes saves to the same file and drains outstanding disk writes', async () => {
    const queue = new DocumentIOQueue()
    const gate = deferred<void>()
    const events: string[] = []
    const first = queue.save('note', async () => { events.push('first'); await gate.promise; events.push('first done') })
    const second = queue.save('note', async () => { events.push('second') })
    let drained = false
    const drain = queue.drain().then(() => { drained = true })
    await Promise.resolve()
    assert.deepEqual(events, ['first'])
    assert.equal(drained, false)
    gate.resolve()
    await Promise.all([first, second, drain])
    assert.deepEqual(events, ['first', 'first done', 'second'])
  })

  it('does not poison the save queue after a failed write', async () => {
    const queue = new DocumentIOQueue()
    const failed = queue.save('note', async () => { throw new Error('disk full') })
    const next = queue.save('note', async () => 2)
    await assert.rejects(failed, /disk full/)
    assert.equal(await next, 2)
    await queue.drain()
  })
})

describe('Cross-window transition acknowledgements', () => {
  it('requires every participant and rejects foreign/stale/duplicate acknowledgements', async () => {
    const coordinator = new TransitionClients()
    let finished = false
    const message = { id: 'session', phase: 'prepare' as const, paths: [] }
    const pending = coordinator.request([1, 2].map(id => ({ id, send: () => {} })), message).then(() => { finished = true })
    assert.equal(coordinator.acknowledge(9, { ...message, ok: true }), false)
    assert.equal(coordinator.acknowledge(1, { ...message, id: 'old', ok: true }), false)
    assert.equal(coordinator.acknowledge(1, { ...message, ok: true }), true)
    assert.equal(coordinator.acknowledge(1, { ...message, ok: true }), false)
    await Promise.resolve()
    assert.equal(finished, false)
    coordinator.acknowledge(2, { ...message, ok: true })
    await pending
    assert.equal(finished, true)
  })

  it('fails on timeout, negative acknowledgement and cancellation', async () => {
    const coordinator = new TransitionClients()
    const message = { id: 'session', phase: 'prepare' as const, paths: [] }
    await assert.rejects(coordinator.request([{ id: 1, send: () => {} }], message, undefined, 10), /did not respond/)
    const pending = coordinator.request([{ id: 1, send: () => {} }], message)
    coordinator.acknowledge(1, { ...message, ok: false })
    await assert.rejects(pending, /could not safely/)
    const controller = new AbortController()
    const cancelled = coordinator.request([{ id: 1, send: () => {} }], message, controller.signal)
    controller.abort()
    await assert.rejects(cancelled, /cancelled/)
  })
})

describe('Renderer editor registry', () => {
  const editor = (events: string[], name: string): TransitionEditor => ({
    freeze: () => { events.push(`freeze ${name}`) },
    flush: async () => { events.push(`flush ${name}`) },
    reload: async () => { events.push(`reload ${name}`) },
    release: safe => { events.push(`release ${name} ${safe}`) }
  })

  it('freezes all visible/hidden editors before flushing and includes late mounts', async () => {
    const registry = new EditorTransitionRegistry()
    const events: string[] = []
    const first = editor(events, 'first')
    let added = false
    first.flush = async () => {
      if (!added) { added = true; registry.register(editor(events, 'new')) }
    }
    registry.register(first)
    registry.register(editor(events, 'hidden'))
    await registry.prepare('session')
    assert.ok(events.includes('freeze new'))
    assert.ok(events.includes('flush new'))
    assert.deepEqual(events.slice(0, 2), ['freeze first', 'freeze hidden'])
    registry.release('old')
    assert.ok(!events.some(event => event.startsWith('release')))
    registry.release('session')
    assert.equal(events.filter(event => event.startsWith('release')).length, 3)
  })

  it('keeps only failed reloads locked while allowing safe editors to resume', async () => {
    const registry = new EditorTransitionRegistry()
    const events: string[] = []
    registry.register(editor(events, 'safe'))
    registry.register({ ...editor(events, 'failed'), reload: async () => { throw new Error('read failure') } })
    await registry.prepare('session')
    await assert.rejects(registry.reconcile('session', ['note']), /remain read-only/)
    registry.release('session')
    assert.ok(events.includes('release safe true'))
    assert.ok(events.includes('release failed false'))
  })

  it('does not unlock pending reloads when main times out, but unlocks after confirmed reload', async () => {
    const registry = new EditorTransitionRegistry()
    const events: string[] = []
    const gate = deferred<void>()
    registry.register({ ...editor(events, 'slow'), reload: async () => await gate.promise })
    await registry.prepare('session')
    const reconciling = registry.reconcile('session', [])
    registry.release('session')
    assert.ok(events.includes('release slow false'))
    gate.resolve()
    await reconciling
    assert.ok(events.includes('release slow true'))
  })

  it('keeps affected editors locked if reconciliation never reached this window', async () => {
    const registry = new EditorTransitionRegistry()
    const events: string[] = []
    registry.register({ ...editor(events, 'affected'), affected: paths => paths.includes('note') })
    registry.register({ ...editor(events, 'unrelated'), affected: () => false })
    await registry.prepare('session')
    registry.release('session', ['note'])
    assert.ok(events.includes('release affected false'))
    assert.ok(events.includes('release unrelated true'))
  })
})
