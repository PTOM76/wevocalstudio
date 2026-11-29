// 設定の「プラグイン」（導入と管理。部品は wevocal-lib の PluginManager。WeVocalSynth と共通）
import { PluginManager } from 'wevocal-lib/react'
import { i18n, useT } from '../i18n'

/** プラグインのカタログ（導入できるものの一覧） */
export const PLUGIN_REGISTRY = 'https://raw.githubusercontent.com/PTOM76/wevocal-plugin-pkgs/main/data/index.json'

/** 設定の「プラグイン」。VST の導入口も常に出す */
export default function PluginsSection() {
  const t = useT()
  return (
    <PluginManager
      t={t}
      lang={i18n.useLang()}
      vst
      registryUrl={PLUGIN_REGISTRY}
      catalogText={(key) => t(key)}
    />
  )
}
