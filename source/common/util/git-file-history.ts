import type { GitRepository } from '@dts/common/git'

/** Renderer-only menu routing. Main-process registration/path checks remain authoritative. */
export function repositoryFileHistory (repositories: GitRepository[], file: string, windows: boolean): { repositoryId: string, path: string }|undefined {
  const slash = (value: string): string => windows ? value.replace(/\\/g, '/') : value
  const candidate = slash(file)
  const key = (value: string): string => windows ? value.toLowerCase() : value
  for (const repo of [...repositories].sort((a, b) => b.root.length - a.root.length)) {
    const root = slash(repo.root).replace(/\/$/, '')
    if (key(candidate).startsWith(`${key(root)}/`)) {
      const relative = candidate.slice(root.length + 1)
      if (relative.split('/').some(part => part === '..' || part.toLowerCase() === '.git')) {return undefined}
      return { repositoryId: repo.id, path: relative }
    }
  }
  return undefined
}
