import type { GitCommit } from '@dts/common/git'

export interface GitGraphRow {
  lane: number
  width: number
  paths: string[]
}

/** Recompute from accumulated pages so lanes continue across page boundaries. */
export function layoutGitGraph (commits: GitCommit[]): GitGraphRow[] {
  let lanes: string[] = []
  return commits.map(commit => {
    if (!lanes.includes(commit.oid)) {
      lanes.push(commit.oid)
    }
    const before = [...lanes]
    const lane = lanes.indexOf(commit.oid)
    lanes.splice(lane, 1)
    for (const [ index, parent ] of commit.parents.entries()) {
      if (!lanes.includes(parent)) {
        lanes.splice(Math.min(lane + index, lanes.length), 0, parent)
      }
    }
    const x = (index: number): number => 10 + index * 16
    const paths = before.flatMap((oid, i) => oid === commit.oid
      ? [`M${x(i)},0 L${x(i)},27`]
      : [`M${x(i)},0 L${x(i)},27 L${x(lanes.indexOf(oid))},54`])
    for (const parent of commit.parents) {
      paths.push(`M${x(lane)},27 L${x(lanes.indexOf(parent))},54`)
    }
    return { lane, width: Math.max(before.length, lanes.length) * 16 + 4, paths }
  })
}
