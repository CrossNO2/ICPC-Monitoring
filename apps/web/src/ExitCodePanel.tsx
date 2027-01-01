import { useEffect, useRef, useState } from 'react';

type IssuedCode={code:string;expiresAt:string};
export function ExitCodePanel({studentId,request}:{studentId:string;request:(path:string,init:RequestInit)=>Promise<IssuedCode>}) {
  const [issued,setIssued]=useState<IssuedCode|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const active=useRef(false);
  useEffect(()=>{active.current=true;return()=>{active.current=false}},[]);
  useEffect(()=>{
    if(!issued)return;
    const timer=setTimeout(()=>setIssued(null),Math.max(0,Date.parse(issued.expiresAt)-Date.now()));
    return()=>clearTimeout(timer);
  },[issued]);
  async function issue() {
    setBusy(true);setError('');setIssued(null);
    try {
      const result=await request(`/admin/students/${encodeURIComponent(studentId)}/exit-code`,{method:'POST'});
      if(!/^\d{6}$/.test(result.code)||!Number.isFinite(Date.parse(result.expiresAt))||Date.parse(result.expiresAt)<=Date.now())throw new Error('Invalid exit code response');
      if(active.current)setIssued(result);
    } catch {if(active.current)setError('Không thể tạo mã thoát. Vui lòng thử lại.');}
    finally {if(active.current)setBusy(false);}
  }
  return <div className="exit-code-panel">
    <button className="secondary wide" disabled={busy} onClick={issue}>{busy?'Đang tạo mã…':issued?'Tạo mã thoát mới':'Tạo mã thoát'}</button>
    {issued&&<div role="status" className="exit-code-result"><p>Mã thoát dùng một lần</p><strong aria-label="Mã thoát">{issued.code}</strong><p>Hết hạn lúc {new Date(issued.expiresAt).toLocaleTimeString('vi-VN')}</p><button className="text-button" onClick={()=>setIssued(null)}>Ẩn mã thoát</button></div>}
    {error&&<p className="error" role="alert">{error}</p>}
  </div>;
}
