import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

// Real Bridge HTTP handlers/provider transport. Only VS Code settings/UI and port
// are isolated; never loads the installed extension, user settings or real keys.
export async function loadBridgeRuntime(temp, config) {
  globalThis.__syntheticBridgeConfig = config
  globalThis.__syntheticBridgeAllowNoToken = true
  const root = fileURLToPath(new URL('../../../cursor-extension', import.meta.url))
  const outfile = `${temp}/bridge.cjs`
  await build({ stdin: { contents: `export { startTestServer, testProviderTransports, testSetVerified, normalizeChatHistory, testConnection } from ${JSON.stringify(`${root}/src/extension.ts`)}`, resolveDir: root, loader: 'ts' },
    outfile, bundle: true, platform: 'node', format: 'cjs', target: 'node20', logLevel: 'silent',
    plugins: [{ name: 'isolated-vscode', setup(api) {
      api.onResolve({ filter: /^vscode$/ }, () => ({ path: 'vscode', namespace: 'fixture' }))
      api.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ loader: 'js', contents: `
        export const workspace={getConfiguration:()=>({get:key=>globalThis.__syntheticBridgeConfig[key],update:async(key,value)=>{if(!globalThis.__syntheticBridgeAllowSettingsWrites)throw Error('No settings writes in tests');globalThis.__syntheticBridgeConfig[key]=value}}),asRelativePath:()=>globalThis.__syntheticEditor?.document?.relativePath??'src/context.ts'};
        export const window={setStatusBarMessage(){},showWarningMessage(){},showErrorMessage(){},get activeTextEditor(){return globalThis.__syntheticEditor}};
        export const languages={getDiagnostics:()=>globalThis.__syntheticDiagnostics??[]};
        export class Range{constructor(a,b,c,d){this.start={line:a,character:b};this.end={line:c,character:d}}}
        export const ConfigurationTarget={Global:1,Workspace:2,WorkspaceFolder:3};
        export const DiagnosticSeverity={Error:0,Warning:1,Information:2,Hint:3};
      ` }))
      api.onLoad({ filter: /\/src\/extension\.ts$/ }, async ({ path }) => ({ loader: 'ts',
        contents: (await readFile(path, 'utf8')).replace('const PORT = 3799', 'const PORT = 0')
          + '\nexport const startTestServer = () => startServer({subscriptions:[]} as any);\nexport const testProviderTransports = { callOpenAI, callGemini };\nexport const testSetVerified = async (config) => { const store = new Map(); extensionContext = { globalState: { get: key => store.get(key), update: async (key, value) => { store.set(key, value) } } } as any; await markVerified(config); };' }))
    } }] })
  return createRequire(import.meta.url)(outfile)
}
