// Model the subset of IndexedDB used by the store, including exclusive
// readwrite transactions. Browser QA separately exercises native IndexedDB.
export function memoryRoundDatabase(){
  let committed,queue=Promise.resolve(),failCommit=false;
  const db={createObjectStore(){},transaction(){
    let finish,pending,aborted=false;
    const active=queue;
    queue=new Promise(resolve=>{finish=resolve;});
    const tx={abort(){aborted=true;tx.onabort();finish();},objectStore(){return {
      get(){
        const request={};
        active.then(()=>{
          request.result=structuredClone(committed);
          request.onsuccess();
          queueMicrotask(()=>{
            if(aborted)return;
            if(failCommit && pending) {
              failCommit=false;tx.error=Error('database commit failed');tx.abort();return;
            }
            if(pending)committed=pending;
            tx.oncomplete();finish();
          });
        });
        return request;
      },
      put(value){
        pending=structuredClone(value);const request={};
        queueMicrotask(()=>{if(!aborted)request.onsuccess?.();});return request;
      }
    };}};
    return tx;
  }};
  return {
    failNextCommit(){failCommit=true;},
    open(){const request={result:db};queueMicrotask(()=>request.onsuccess());return request;}
  };
}
