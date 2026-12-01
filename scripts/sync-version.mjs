// package.json の版を、ネイティブ版の Rust のパッケージ（src-tauri/Cargo.toml と Cargo.lock）にもそろえる。npm version のときに動く（package.json の version）
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const tomlPath = join(root, 'src-tauri/Cargo.toml')
const toml = readFileSync(tomlPath, 'utf8')
// [package] の name と version
const name = /\[package\][^[]*?name\s*=\s*"([^"]+)"/.exec(toml)?.[1]
const nextToml = toml.replace(/(\[package\][^[]*?version\s*=\s*")[^"]+(")/, `$1${version}$2`)
writeFileSync(tomlPath, nextToml)
const lockPath = join(root, 'src-tauri/Cargo.lock')
const lock = readFileSync(lockPath, 'utf8')
if (name) writeFileSync(lockPath, lock.replace(new RegExp(`(name = "${name}"\\r?\\nversion = ")[^"]+(")`), `$1${version}$2`))
console.log(`src-tauri: ${name} ${version}`)
