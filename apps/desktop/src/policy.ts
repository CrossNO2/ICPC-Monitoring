export function allowedNavigation(raw: string, hosts: readonly string[] = ['codeforces.com']): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
      hosts.some(host => /^[a-z0-9.-]+$/.test(host) && !host.startsWith('.') && u.hostname === host.toLowerCase());
  } catch { return false; }
}
export function apiBase(raw: string): string {
  const u = new URL(raw);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/' || (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback))) throw new Error('Use an HTTPS server origin, or HTTP on loopback for development.');
  return u.origin;
}
export function redactNavigationTarget(raw:string):string {
  try {const u=new URL(raw);return ['http:','https:'].includes(u.protocol)?u.origin:'[non-web destination]';}
  catch{return '[invalid destination]';}
}
