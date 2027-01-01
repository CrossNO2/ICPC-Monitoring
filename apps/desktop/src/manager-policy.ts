export function managerRequest(input:unknown):{method:string;path:string;body?:unknown}{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Invalid request');const value=input as Record<string,unknown>;
  if(Object.keys(value).some(k=>!['method','path','body'].includes(k))||typeof value.path!=='string'||typeof value.method!=='string')throw new Error('Invalid request');
  if(!value.path.startsWith('/api/'))throw new Error('Invalid API path');const route=value.path.slice(4);
  const table:Record<string,RegExp[]>={GET:[/^\/auth\/me$/,/^\/rooms$/,/^\/students(?:\?roomId=[\w-]+)?$/,/^\/alerts(?:\?roomId=[\w-]+)?$/,/^\/audit$/,/^\/screen\/requests$/,/^\/rooms\/[\w-]+\/(standings|resolver)$/],POST:[/^\/admin\/students\/[\w-]+\/exit-code$/,/^\/rooms$/,/^\/rooms\/[\w-]+\/roster$/,/^\/screen\/requests$/,/^\/screen\/[\w-]+\/stop$/,/^\/rooms\/[\w-]+\/standings\/refresh$/],PATCH:[/^\/rooms\/[\w-]+$/,/^\/alerts\/[\w-]+$/]};
  if(!table[value.method]?.some(p=>p.test(route))||Buffer.byteLength(JSON.stringify(value.body)??'')>256*1024)throw new Error('Request not allowed');return value as {method:string;path:string;body?:unknown};
}
