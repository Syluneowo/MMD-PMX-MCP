import {win32 as path} from 'node:path';
import {stat,realpath} from 'node:fs/promises';

export function invalidPart(part){
  return !part || /[<>:"|?*\x00-\x1f\\/]|[. ]$/.test(part) ||
    /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i.test(part);
}
// Validate components before normalization, including the final name of a new directory.
export async function validatePath(input,extensions,output=false) {
  if(!/^[A-Za-z]:[\\/]/.test(input)||input.length>248||input.slice(3).split(/[\\/]/).some(invalidPart))
    throw new Error('请使用本地盘符开头的绝对路径，不支持网络路径、特殊设备或父目录。');
  const normalized=path.normalize(input);
  const ext=path.extname(normalized).toLowerCase();
  if(extensions && !extensions.includes(ext))throw new Error('支持的文件类型为 '+extensions.join('、'));
  const actual=await realpath(output?path.dirname(normalized):normalized);
  if(!/^[A-Za-z]:\\/.test(actual))throw new Error('不接受网络目标。');
  const info=await stat(actual);
  if(output) {
    if(!info.isDirectory()) throw new Error('输出目录不存在。');
    const target=path.join(actual,path.basename(normalized));
    if(target.length>248)throw new Error('输出路径过长。');
    return target;
  }
  if(!info.isFile()||info.size===0||path.extname(actual).toLowerCase()!==ext||actual.length>248)throw new Error('文件无效或路径过长。');
  return actual;
}
