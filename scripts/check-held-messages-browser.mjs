// A message written while Squad's local service is away waits in the composer's
// follow-up list and runs once the service answers again (ADR-0300), in the
// real app against a real bridge. The outage is a fixture: every /api call
// from the page is refused while `__down` is set, as a dead bridge refuses it.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {initialAgents} from '../src/data.js';
import {startBridge,startBrowser,until} from './lib/reliability-browser.mjs';
import {seedOwnedBrowserFixture} from './lib/owned-bridge-fixture.mjs';

const bridge=await startBridge();let browser;
try {
  // Under the hermetic layer the check folder is HOME, and Squad refuses HOME
  // itself as a workspace, so the member works in a folder inside it.
  const workspace=join(bridge.directory,'project');await mkdir(workspace,{recursive:true});
  const member={...initialAgents[0],id:'held-fixture',name:'Eva',workspace,projects:[{path:workspace}]};
  browser=await startBrowser();
  await seedOwnedBrowserFixture(bridge,browser,{members:[member],messages:{[member.id]:[]}});
  await browser.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.__AUTOHAND_SQUAD_VERIFY__=true;window.__down=false;window.__streams=0;window.__posts=[];
    const originalFetch=window.fetch.bind(window);
    window.fetch=(input,options={})=>{
      const path=new URL(typeof input==='string'?input:input.url,location.origin).pathname;
      if(window.__down&&path.startsWith('/api/'))return Promise.reject(new TypeError('Failed to fetch'));
      if(path==='/api/chat/warm')return Promise.resolve(new Response('{"success":true,"data":{}}',{headers:{'content-type':'application/json'}}));
      if(path==='/api/chat/stream')window.__streams++;
      if(/\\/api\\/queues\\/[^/]+\\/items$/.test(path)&&options.method==='POST'){const body=JSON.parse(options.body);window.__posts.push([body.text,body.clientRequestId]);
        // Answered here: the fixture member must never reach a real engine.
        return Promise.resolve(new Response(JSON.stringify({success:true,data:{id:'item-'+window.__posts.length,status:'queued',text:body.text}}),{status:201,headers:{'content-type':'application/json'}}));}
      return originalFetch(input,options);
    };`});
  await browser.navigate(bridge.origin+'/conversations/new?member='+member.id);
  const ready=()=>until(()=>browser.evaluate('typeof window.__AUTOHAND_SQUAD_VERIFY_SEND__==="function"'),'conversation mounted');
  await ready();
  const rows=()=>browser.evaluate(`[...document.querySelectorAll('[data-queue-item^="held-"]')].map(row=>row.innerText.replace(/\\s+/g,' '))`);
  const send=text=>browser.evaluate(`window.__AUTOHAND_SQUAD_VERIFY_SEND__(${JSON.stringify(text)})`);

  await browser.evaluate('window.__down=true');
  await send('First, while away');
  await until(async()=>(await rows()).length===1,'the message waits in the list');
  await send('Second, while away');
  await until(async()=>(await rows()).length===2,'and the next waits behind it');
  assert.match((await rows())[0],/First, while away.*Waiting for Squad/);
  assert.ok(!/could not answer/.test(await browser.evaluate('document.body.innerText')),'no failed reply is shown');
  assert.equal(await browser.evaluate('window.__streams'),0);
  await browser.evaluate(`document.querySelector('[data-queue-item^="held-"]:nth-of-type(2) [aria-label="Remove queued follow-up"], [data-queue-item^="held-"] ~ [data-queue-item^="held-"] [aria-label="Remove queued follow-up"]').click()`);
  await until(async()=>(await rows()).length===1,'a waiting message can be removed');

  await browser.evaluate('window.__down=false');
  await until(async()=>(await browser.evaluate('window.__posts')).length===1,'it is posted once the service answers',30000);
  await until(async()=>(await rows()).length===0,'and leaves the list');
  const [[text,receipt]]=await browser.evaluate('window.__posts');
  assert.equal(text,'First, while away');
  assert.match(receipt,/^held-/,'with its id as the receipt');
  console.log('PASS a message written while the local service is away waits in the follow-up list, can be removed, is posted once with its receipt when the service is back, and shows no failed reply; real app and bridge, fixture outage and queue answer.');
} finally {await browser?.close();await bridge.close();}
