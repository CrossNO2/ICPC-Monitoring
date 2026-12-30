const known = new Set(['chrome.exe','msedge.exe','firefox.exe','opera.exe','brave.exe','chatgpt.exe','claude.exe','google chrome','microsoft edge','firefox','opera','brave browser','safari','chatgpt','claude']);
export function parseInventory(platform: 'win32'|'darwin', text:string):string[] {
  return text.split(/\r?\n/).map(line=>platform==='win32'
    ? (/^"([^"]+)"/.exec(line)?.[1]?.toLowerCase()||'')
    : (line.trim().split('/').pop()?.toLowerCase()||''));
}
export function knownUnpermitted(names:string[], allowedApps:string[]):string[]{
  const permitted=new Set(allowedApps.map(name=>name.toLowerCase().trim()));
  return [...new Set(names.filter(name=>known.has(name)&&!permitted.has(name)))].sort();
}
