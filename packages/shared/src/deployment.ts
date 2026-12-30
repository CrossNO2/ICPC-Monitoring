import { X509Certificate, createHash } from 'node:crypto';
export interface PublicDeployment {version:1;deploymentId:string;displayName:string;serverName:string;caCertificatePem:string;caFingerprint256:string}
export interface DeploymentStatus {version:1;deploymentId:string;name:string;setupRequired:boolean}
export function validatePublicDeployment(value:unknown):PublicDeployment {
  if(!value || typeof value!=='object' || Array.isArray(value))throw new Error('Invalid deployment manifest');
  const v=value as Record<string,unknown>;
  const fields=['version','deploymentId','displayName','serverName','caCertificatePem','caFingerprint256'];
  if(Object.keys(v).length!==fields.length || fields.some(k=>!(k in v)) || JSON.stringify(v).length>65536 || v.version!==1)throw new Error('Invalid deployment manifest');
  if(typeof v.deploymentId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v.deploymentId))throw new Error('Invalid deployment identity');
  if(typeof v.displayName!=='string'||!v.displayName.trim()||v.displayName.length>120||/[\x00-\x1f\x7f]/.test(v.displayName))throw new Error('Invalid deployment name');
  if(typeof v.serverName!=='string'||v.serverName!==`icpc-${v.deploymentId.toLowerCase()}.local`)throw new Error('Invalid deployment server name');
  if(typeof v.caCertificatePem!=='string'||!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*$/.test(v.caCertificatePem))throw new Error('Invalid public CA certificate');
  const cert=new X509Certificate(v.caCertificatePem);
  if(!cert.ca||!cert.verify(cert.publicKey)||Date.parse(cert.validTo)<=Date.now()||Date.parse(cert.validFrom)>Date.now())throw new Error('Invalid public CA certificate');
  const fingerprint=createHash('sha256').update(cert.raw).digest('hex');
  if(v.caFingerprint256!==fingerprint)throw new Error('Deployment CA fingerprint mismatch');
  return {...v} as unknown as PublicDeployment;
}
