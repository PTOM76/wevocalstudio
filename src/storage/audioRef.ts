// 元の音をファイルに入れずに参照する。読み込んだ音声ファイルの場所（ネイティブ版はパス、PWA 版はファイル名と IndexedDB に置いたハンドル）と、そこからの読み込み
import { decodeFile, isNative, readNativeAudio, type Clip } from 'wevocal-lib'
import { nativePathOf } from 'pevenmui'
import { fileRefOfDropped } from 'pevenmui/web'
import { idbGet, idbKeys, idbPut } from './idb'

/** 音声ファイルの場所。`handle` は PWA 版で、ファイルのハンドルを置いた IndexedDB のキー */
export interface AudioRef {
  path: string
  handle?: string
}

type ReadHandle = FileSystemFileHandle & {
  queryPermission?: (o: { mode: 'read' }) => Promise<PermissionState>
  requestPermission?: (o: { mode: 'read' }) => Promise<PermissionState>
}
const isHandle = (h: unknown): h is ReadHandle => !!h && (h as ReadHandle).kind === 'file' && typeof (h as ReadHandle).getFile === 'function' && nativePathOf(h) === null

/** 参照を選べるか（ネイティブ版と、ファイルを選ぶ画面でハンドルを取れるブラウザー。Chrome、Edge） */
export const canReferenceAudio = () => isNative() || (typeof window !== 'undefined' && 'showOpenFilePicker' in window)

const HANDLE_PREFIX = 'audiohandle:'
/** ネイティブ版がパスから読める音声の拡張子（wevocal-lib/native の scan.rs の read_audio と同じ） */
const NATIVE_EXT = ['.wav', '.wave', '.mp3', '.flac', '.ogg', '.oga', '.opus', '.aif', '.aiff', '.m4a']

/** 同じファイルのハンドルがもう置いてあれば、そのキー（同じファイルを読み込むたびに増えないようにする） */
async function sameHandle(h: ReadHandle): Promise<string | undefined> {
  const keys = await idbKeys(HANDLE_PREFIX)
  for (const key of keys) {
    const x = await idbGet(key).catch(() => undefined)
    if (isHandle(x) && (await x.isSameEntry(h).catch(() => false))) return key
  }
  return undefined
}

/** 開いたファイルやドロップしたファイルの場所。わからなければ undefined（音声をプロジェクトに入れる） */
export async function refOfFile(file: File): Promise<AudioRef | undefined> {
  const ref = await fileRefOfDropped(file)
  if (isNative()) {
    const path = nativePathOf(ref)
    // 読み直せない拡張子は参照にしない（音声をプロジェクトに入れる）
    return path && NATIVE_EXT.some((e) => path.toLowerCase().endsWith(e)) ? { path } : undefined
  }
  if (!isHandle(ref)) return undefined
  try {
    const same = await sameHandle(ref)
    if (same) return { path: file.name, handle: same }
    const handle = `${HANDLE_PREFIX}${crypto.randomUUID()}`
    await idbPut(handle, ref)
    return { path: file.name, handle }
  } catch {
    return undefined
  }
}

async function decodeAt(data: Blob, name: string): Promise<Clip | null> {
  try {
    return await decodeFile(new File([data], name))
  } catch {
    return null
  }
}

/** 場所の音声を読む。PWA 版は読み取りの許可が残っているときだけ読む（許可を求めるには操作が要る。grantAudio）。読めなければ null */
export async function readAudioAt(path: string, handle?: string): Promise<Clip | null> {
  const name = path.split(/[\\/]/).pop() ?? path
  if (isNative()) {
    const buf = await readNativeAudio(path)
    return buf ? decodeAt(new Blob([buf]), name) : null
  }
  if (!handle) return null
  try {
    const h = await idbGet(handle)
    if (!isHandle(h) || (await h.queryPermission?.({ mode: 'read' })) !== 'granted') return null
    return decodeAt(await h.getFile(), name)
  } catch {
    return null
  }
}

/** PWA 版で、ハンドルの読み取りの許可を求める（ボタンを押したときに呼ぶ）。許可されたハンドルのキー */
export async function grantAudio(handles: string[]): Promise<string[]> {
  const ok: string[] = []
  for (const key of handles) {
    try {
      const h = await idbGet(key)
      if (isHandle(h) && (await h.requestPermission?.({ mode: 'read' })) === 'granted') ok.push(key)
    } catch {
      // 許可を求められなかったものは手で選んでもらう
    }
  }
  return ok
}
