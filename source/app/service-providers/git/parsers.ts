import type { GitCommit, GitStatus } from '@dts/common/git'
import { GitError } from './git-runner'

/** Split only metadata fields: the remainder is a verbatim (possibly spaced) path. */
function fields (record: string, count: number): string[] {
  const result: string[] = []
  let from = 0
  for (let i = 0; i < count; i++) {
    const end = record.indexOf(' ', from)
    if (end < 0) {
      throw new GitError('Invalid Git status record.')
    }
    result.push(record.slice(from, end))
    from = end + 1
  }
  result.push(record.slice(from))
  return result
}

/** porcelain v2 -z: renames have a second NUL-delimited source path. */
export function parseStatus (output: Buffer): GitStatus {
  const status: GitStatus = { branch: null, head: null, upstream: null, ahead: 0, behind: 0, files: [], indexToken: '' }
  const records = output.toString('utf8').split('\0')
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (record.startsWith('# branch.oid ')) {
      const head = record.slice(13)
      status.head = head === '(initial)' ? null : head
    } else if (record.startsWith('# branch.head ')) {
      const branch = record.slice(14)
      status.branch = branch === '(detached)' ? null : branch
    } else if (record.startsWith('# branch.upstream ')) {
      status.upstream = record.slice(18)
    } else if (record.startsWith('# branch.ab ')) {
      const match = /^# branch.ab \+(\d+) -(\d+)$/.exec(record)
      if (match !== null) {
        status.ahead = Number(match[1])
        status.behind = Number(match[2])
      }
    } else if (record.startsWith('? ')) {
      status.files.push({ path: record.slice(2), index: '?', worktree: '?', conflict: false })
    } else if (/^[12u] /.test(record)) {
      const values = fields(record, record[0] === '1' ? 8 : record[0] === '2' ? 9 : 10)
      const originalPath = record[0] === '2' ? records[++i] : undefined
      if (record[0] === '2' && originalPath === undefined) {
        throw new GitError('Incomplete Git rename record.')
      }
      status.files.push({
        path: values[values.length - 1], originalPath,
        index: values[1][0], worktree: values[1][1], conflict: record[0] === 'u'
      })
    }
  }
  return status
}

/** All six fields are NUL-delimited; commit messages can contain arbitrary newlines. */
export function parseHistory (output: Buffer): GitCommit[] {
  const parts = output.toString('utf8').split('\0')
  const commits: GitCommit[] = []
  for (let i = 0; i + 5 < parts.length; i += 6) {
    const oid = parts[i].replace(/^\n/, '')
    if (!/^[0-9a-f]{40,64}$/.test(oid)) {
      throw new GitError('Invalid Git history record.')
    }
    commits.push({ oid, parents: parts[i + 1].split(' ').filter(Boolean), author: parts[i + 2], date: parts[i + 3], subject: parts[i + 4], refs: parts[i + 5] })
  }
  return commits
}
