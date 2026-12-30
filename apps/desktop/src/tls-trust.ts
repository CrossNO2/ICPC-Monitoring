import * as tls from 'node:tls';
interface TrustApi {
  getCACertificates(type:'default'|'system'):string[];
  setDefaultCACertificates(certificates:string[]):void;
}
// Add OS-administered trust to Node's existing defaults before fetch/ws create TLS contexts.
// No files are imported and normal certificate-chain and hostname checks remain enabled.
export function initializeSystemTrust(api:TrustApi=tls as unknown as TrustApi):void {
  if(typeof api.getCACertificates!=='function'||typeof api.setDefaultCACertificates!=='function')throw new Error('This desktop runtime cannot load system TLS trust. Install the supported ICPC Monitoring release.');
  const defaults=api.getCACertificates('default');
  const system=api.getCACertificates('system');
  api.setDefaultCACertificates([...new Set([...defaults,...system])]);
}
