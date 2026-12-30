import 'dotenv/config';
import { createApplication } from './app';

const port=Number(process.env.PORT??4000);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid PORT');
if(process.env.NODE_ENV==='production'&&!process.env.ALLOWED_ORIGINS)throw new Error('ALLOWED_ORIGINS is required in production');
const instance=await createApplication();
instance.server.listen(port,process.env.HOST??'127.0.0.1',()=>console.log(`ICPC server listening on port ${port}`));
for(const signal of ['SIGINT','SIGTERM'] as const)process.on(signal,()=>{void instance.close().then(()=>process.exit(0));});
