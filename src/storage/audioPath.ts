// プロジェクトファイルから見た音声ファイルの相対パスと、その逆（Windows と macOS のパス）
const parts = (p: string) => p.replace(/\\/g, '/').split('/').filter(Boolean)
const dirOf = (p: string) => parts(p).slice(0, -1)
/** Windows のパス（ドライブか \\ で始まる）か。区切りを \ にし、大文字と小文字を区別しない */
const isWin = (p: string) => /^[a-z]:/i.test(p) || p.startsWith('\\\\')

/** プロジェクトファイルから見た音声の相対パス（ドライブが違うなど、相対にできなければ undefined） */
export function relativePath(projectPath: string, audioPath: string): string | undefined {
  const win = isWin(projectPath)
  const same = (a: string, b: string) => (win ? a.toLowerCase() === b.toLowerCase() : a === b)
  const from = dirOf(projectPath)
  const to = parts(audioPath)
  if (!from.length || !to.length || !same(from[0], to[0]) || isWin(audioPath) !== win) return undefined
  let k = 0
  while (k < from.length && k < to.length - 1 && same(from[k], to[k])) k++
  return [...from.slice(k).map(() => '..'), ...to.slice(k)].join('/')
}

/** 相対パスをプロジェクトファイルの場所から絶対パスに直す */
export function resolvePath(projectPath: string, rel: string): string {
  const out = dirOf(projectPath)
  for (const s of parts(rel)) {
    if (s === '..') out.pop()
    else if (s !== '.') out.push(s)
  }
  const win = isWin(projectPath)
  const head = projectPath.startsWith('\\\\') ? '\\\\' : win ? '' : '/'
  return head + out.join(win ? '\\' : '/')
}
