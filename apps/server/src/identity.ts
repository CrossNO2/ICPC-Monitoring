import { generate } from 'selfsigned';
import { X509Certificate, createHash, createPrivateKey, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, chmod } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { validatePublicDeployment, type PublicDeployment } from '@icpc/shared';
const exec=promisify(execFile);
export interface PrivateIdentity {version:1;publicDeployment:PublicDeployment;caKey:string;serverKey:string;serverCertificate:string}
export async function secureDirectory(directory:string) {
  if(!isAbsolute(directory))throw new Error('An absolute private directory is required');
  await mkdir(directory,{recursive:true,mode:0o700});
  if(process.platform==='win32') {
    const systemDirectory=join(process.env.SystemRoot||'C:\\Windows','System32');
    const {stdout}=await exec(join(systemDirectory,'whoami.exe'),['/user','/fo','csv','/nh'],{windowsHide:true});
    const sid=stdout.match(/S-1-5-(?:\d+-)*\d+/)?.[0];if(!sid)throw new Error('Cannot determine profile owner');
    await exec(join(systemDirectory,'icacls.exe'),[directory,'/inheritance:r','/grant:r',`*${sid}:(OI)(CI)F`,'*S-1-5-18:(OI)(CI)F'],{windowsHide:true});
  }else await chmod(directory,0o700);
}
export async function atomicPrivateFile(path:string,value:unknown) {
  const tmp=`${path}.${randomUUID()}.tmp`;const f=await open(tmp,'wx',0o600);
  try{await f.writeFile(JSON.stringify(value,null,2));await f.sync();}finally{await f.close();}
  await rename(tmp,path);
}
async function leaf(manifest:PublicDeployment,caKey:string) {
  return generate([{name:'commonName',value:manifest.serverName}],{algorithm:'sha256',keySize:3072,notBeforeDate:new Date(Date.now()-300000),notAfterDate:new Date(Date.now()+365*86400000),ca:{key:caKey,cert:manifest.caCertificatePem},extensions:[{name:'basicConstraints',cA:false,critical:true},{name:'keyUsage',digitalSignature:true,keyEncipherment:true,critical:true},{name:'extKeyUsage',serverAuth:true},{name:'subjectAltName',altNames:[{type:2,value:manifest.serverName}]}]});
}
export async function provisionIdentity(identityDir:string,displayName:string,deploymentId=randomUUID()):Promise<PrivateIdentity> {
  await secureDirectory(identityDir);
  try {const existing=JSON.parse(await readFile(join(identityDir,'identity.json'),'utf8')) as PrivateIdentity;return loadIdentity(identityDir,existing.publicDeployment);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const ca=await generate([{name:'commonName',value:`ICPC Deployment ${deploymentId}`}],{algorithm:'sha256',keySize:3072,notBeforeDate:new Date(Date.now()-300000),notAfterDate:new Date(Date.now()+10*365*86400000),extensions:[{name:'basicConstraints',cA:true,pathLenConstraint:0,critical:true},{name:'keyUsage',keyCertSign:true,cRLSign:true,critical:true}]});
  const manifest=validatePublicDeployment({version:1,deploymentId,displayName,serverName:`icpc-${deploymentId}.local`,caCertificatePem:ca.cert,caFingerprint256:createHash('sha256').update(new X509Certificate(ca.cert).raw).digest('hex')});
  const server=await leaf(manifest,ca.private);
  const identity:PrivateIdentity={version:1,publicDeployment:manifest,caKey:ca.private,serverKey:server.private,serverCertificate:server.cert};
  // Exclusive reservation prevents accidentally replacing a concurrently provisioned identity.
  const reservation=await open(join(identityDir,'identity.json'),'wx',0o600);
  try{await reservation.writeFile(JSON.stringify(identity,null,2));await reservation.sync();}finally{await reservation.close();}
  await atomicPrivateFile(join(identityDir,'deployment.json'),manifest);return identity;
}
export async function loadIdentity(identityDir:string,publicDeployment:PublicDeployment):Promise<PrivateIdentity> {
  const manifest=validatePublicDeployment(publicDeployment);
  const identity=JSON.parse(await readFile(join(identityDir,'identity.json'),'utf8')) as PrivateIdentity;
  const own=validatePublicDeployment(identity.publicDeployment);
  if(identity.version!==1||['deploymentId','displayName','serverName','caCertificatePem','caFingerprint256'].some(key=>own[key as keyof PublicDeployment]!==manifest[key as keyof PublicDeployment]))throw new Error('Private host identity does not match deployment');
  const ca=new X509Certificate(manifest.caCertificatePem);
  if(!ca.checkPrivateKey(createPrivateKey(identity.caKey)))throw new Error('Invalid private host identity');
  let cert=new X509Certificate(identity.serverCertificate);
  if(!cert.verify(ca.publicKey)||cert.ca||cert.checkHost(manifest.serverName)!==manifest.serverName||!cert.checkPrivateKey(createPrivateKey(identity.serverKey)))throw new Error('Invalid host certificate');
  if(Date.parse(cert.validTo)<Date.now()+30*86400000){const renewed=await leaf(manifest,identity.caKey);identity.serverKey=renewed.private;identity.serverCertificate=renewed.cert;await atomicPrivateFile(join(identityDir,'identity.json'),identity);cert=new X509Certificate(identity.serverCertificate);}
  if(Date.parse(cert.validFrom)>Date.now())throw new Error('Host certificate is not yet valid');
  return identity;
}
