import { copyFile, readFile, mkdir, open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { provisionIdentity, secureDirectory, atomicPrivateFile } from '../apps/server/src/identity';
import { Store } from '../apps/server/src/store';
export async function prepareDeployment(userData:string,displayName:string,importDemo=false) {
  await secureDirectory(userData);
  const current=join(userData,'current-deployment.json');
  let deploymentId:string;
  try {deploymentId=JSON.parse(await readFile(current,'utf8')).deploymentId;if(typeof deploymentId!=='string'||!/^[0-9a-f-]{36}$/.test(deploymentId))throw new Error('Invalid current deployment marker');}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;deploymentId=randomUUID();}
  const base=join(userData,'deployments',deploymentId);
  const identity=await provisionIdentity(join(base,'identity'),displayName,deploymentId);
  const dataDir=join(base,'data');await secureDirectory(dataDir);
  if(importDemo) {
    const source=resolve('work/demo-data/state.json');
    const target=join(dataDir,'state.json');
    // Validate a copy in a private staging directory before installing it exclusively.
    const stage=join(base,`migration-${randomUUID()}`);await secureDirectory(stage);await copyFile(source,join(stage,'state.json'));
    const store=new Store(stage);await store.init();await store.mutate(state=>{state.sessions=[];});
    const file=await open(target,'wx',0o600);try{await file.writeFile(await readFile(join(stage,'state.json')));await file.sync();}finally{await file.close();}
    await atomicPrivateFile(join(base,'migration.json'),{version:1,source:'explicit-demo-copy',at:new Date().toISOString()});
  }
  await atomicPrivateFile(current,{version:1,deploymentId});
  await mkdir(resolve('work'),{recursive:true});await atomicPrivateFile(resolve('work/public-deployment.json'),identity.publicDeployment);
  return identity.publicDeployment;
}
if(process.argv[1]&&resolve(process.argv[1])===resolve('scripts/provision-deployment.ts')) {
  const args=process.argv.slice(2);const at=args.indexOf('--user-data');
  if(at<0||!args[at+1])throw new Error('Pass --user-data with the desktop runtime-confirmed Electron userData directory');
  void prepareDeployment(resolve(args[at+1]),'ICPC Monitoring',args.includes('--import-demo')).then(()=>console.log('Local host identity prepared; public metadata exported to work/public-deployment.json.')).catch(()=>{console.error('Local deployment provisioning failed; no secret values were logged.');process.exitCode=1;});
}
