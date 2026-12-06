// 元の音をファイルに入れずにパスで参照する（ネイティブ版）。読み込んだ音声ファイルの場所と、パスからの読み込み
import { decodeFile, isNative, readNativeAudio, type Clip } from 'wevocal-lib'
import { nativePathOf } from 'pevenmui'
import { fileRefOf } from 'pevenmui/web'

/** 開いたファイルやドロップしたファイルの場所（ネイティブ版のみ。わからなければ undefined） */
export const pathOfFile = (file: File): string | undefined => (isNative() ? (nativePathOf(fileRefOf(file)) ?? undefined) : undefined)

/** パスの音声を読む（ネイティブ版。読めなければ null） */
export async function readAudioAt(path: string): Promise<Clip | null> {
  const buf = await readNativeAudio(path)
  if (!buf) return null
  try {
    return await decodeFile(new File([buf], path.split(/[\\/]/).pop() ?? path))
  } catch {
    return null
  }
}
