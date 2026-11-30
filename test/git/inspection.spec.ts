import { strict as assert } from 'assert'
import { splitGitDiff, changedWords, gitVisibleRange } from '../../source/common/util/git-diff'
import { gitPathsOverlap } from '../../source/app/service-providers/git/working-tree-safety'
import { repositoryFileHistory } from '../../source/common/util/git-file-history'

describe('Git inspection presentation', () => {
  it('pairs added and removed lines and preserves line numbers and literal source', () => {
    const rows = splitGitDiff('diff --git a/n b/n\n--- a/n\n+++ b/n\n@@ -4,2 +4,3 @@\n-old <script>\n+new <script>\n+extra\n context')
    assert.deepEqual(rows.filter(row => row.kind === 'change'), [
      { kind: 'change', left: 'old <script>', right: 'new <script>', oldLine: 4, newLine: 4 },
      { kind: 'change', left: '', right: 'extra', oldLine: undefined, newLine: 5 }
    ])
    assert.equal(rows.at(-1)?.newLine, 6)
  })
  it('presents untracked file previews as additions', () => {
    assert.deepEqual(splitGitDiff('+new')[0], { kind: 'change', left: '', right: 'new', oldLine: undefined, newLine: 1 })
  })
  it('keeps binary summaries and hunk metadata as non-executable text', () => {
    const rows = splitGitDiff('Binary files a/a and b/a differ\n<script>alert(1)</script>')
    assert.ok(rows.every(row => row.kind === 'meta'))
    assert.equal(rows[1].left, '<script>alert(1)</script>')
  })
  it('emphasizes changed Unicode words without losing whitespace or punctuation', () => {
    const parts = changedWords('Hello, 世界! old  value', 'Hello, 世界! new  value')
    assert.equal(parts.map(part => part.text).join(''), 'Hello, 世界! old  value')
    assert.equal(parts.find(part => part.changed)?.text, 'old')
  })
  it('handles pure additions and equal lines', () => {
    assert.equal(changedWords('added', '')[1].text, 'added')
    assert.equal(changedWords('same', 'same')[1].text, '')
  })
  it('bounds the rendered range for very large histories', () => {
    const range = gitVisibleRange(100000, 540000, 600, 54)
    assert.ok(range.start > 9900)
    assert.ok(range.end - range.start < 40)
    assert.deepEqual(gitVisibleRange(0, 0, 600, 54), { start: 0, end: 0 })
  })
  it('selects the innermost enabled repository without sibling/path traversal confusion', () => {
    const repos = ['/notes', '/notes/nested'].map((root, i) => ({ root, id: String(i), gitDir: '', commonDir: '' }))
    assert.deepEqual(repositoryFileHistory(repos, '/notes/nested/a.md', false), { repositoryId: '1', path: 'a.md' })
    assert.equal(repositoryFileHistory(repos, '/notes2/a.md', false), undefined)
    assert.equal(repositoryFileHistory(repos, '/notes/../a.md', false), undefined)
    assert.equal(repositoryFileHistory(repos, '/notes/.git/config', false), undefined)
  })
  it('checks ignored-path collisions with bounded lookup rather than a Cartesian scan', () => {
    assert.equal(gitPathsOverlap(['a/ignored/'], ['a/ignored/new.md']), true)
    assert.equal(gitPathsOverlap(['a/ignored/deep'], ['a/ignored']), true)
    assert.equal(gitPathsOverlap(['a/ignored'], ['a/ignorede']), false)
    assert.equal(gitPathsOverlap(['CAFÉ'], ['cafe\u0301/file']), true)
    const files = Array.from({ length: 20000 }, (_, i) => `incoming/${i}.md`)
    const ignored = Array.from({ length: 20000 }, (_, i) => `cache/${i}.md`)
    assert.equal(gitPathsOverlap(ignored, files), false)
  })
  it('handles Windows path separators and casing without changing displayed file spelling', () => {
    assert.deepEqual(repositoryFileHistory([{ root: 'C:\\Notes', id: 'id', gitDir: '', commonDir: '' }], 'c:\\notes\\My File.md', true), { repositoryId: 'id', path: 'My File.md' })
  })
})
