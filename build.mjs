import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = dirname(fileURLToPath(import.meta.url));
const { pmx } = JSON.parse(readFileSync(join(root,'settings.json'),'utf8'));
const fx = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const sdk = join(dirname(pmx), 'Lib');
mkdirSync(join(root, 'bin'), {recursive: true});
function compile(name, plugin) {
  const args = ['/nologo','/optimize+','/codepage:65001','/utf8output','/warnaserror',
    '/r:System.Web.Extensions.dll', '/r:System.dll','/r:System.Core.dll',
    ...plugin ? ['/target:library', '/platform:anycpu','/r:System.Drawing.dll','/r:System.Windows.Forms.dll',
      '/r:' + join(sdk,'PEPlugin','PEPlugin.dll'), '/r:' + join(sdk,'SlimDX','x64','SlimDX.dll')]
    : ['/target:exe', '/platform:x64'],
    '/out:' + join(root,'bin',name + (plugin?'.dll':'.exe')), join(root,'src','Json.cs'), join(root,'src',name + '.cs'),
    ...plugin ? [join(root,'src','Rig.cs'),join(root,'src','Model.cs')] : [join(root,'src','Scene.cs')]];
  execFileSync(join(fx, 'csc.exe'), args, {cwd:root, stdio:'inherit'});
}
if (!process.argv.includes('--plugin-only')) compile('Desktop',false);
if (!process.argv.includes('--desktop-only')) compile('CodexPmxBridge',true);
