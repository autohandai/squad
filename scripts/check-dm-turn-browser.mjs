// A direct-message reply outlives its conversation view (ADR-0298), in the
// real app: send, open Channels while the reply streams, come back. Stop must
// still be there and must still reach the stream. Before, the conversation's
// own state went with the view: no Stop, and the stream ran on unstoppable.
// Real bridge and app; the chat stream is a fixture that never answers.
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
  const member={...initialAgents[0],id:'dm-turn-fixture',name:'Eva',workspace,projects:[{path:workspace}]};
  browser=await startBrowser();
  await seedOwnedBrowserFixture(bridge,browser,{members:[member],messages:{[member.id]:[]}});
  await browser.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.__AUTOHAND_SQUAD_VERIFY__=true;window.__streams={opened:0,aborted:0};
    const originalFetch=window.fetch.bind(window);
    window.fetch=(input,options={})=>{
      const path=new URL(typeof input==='string'?input:input.url,location.origin).pathname;
      if(path==='/api/chat/warm')return Promise.resolve(new Response('{"success":true,"data":{}}',{headers:{'content-type':'application/json'}}));
      if(path!=='/api/chat/stream')return originalFetch(input,options);
      window.__streams.opened++;
      const body=new ReadableStream({start(controller){
        controller.enqueue(new TextEncoder().encode('event: start\\ndata: {}\\n\\n'));
        options.signal?.addEventListener('abort',()=>{window.__streams.aborted++;controller.error(new DOMException('Aborted','AbortError'));},{once:true});
      }});
      return Promise.resolve(new Response(body,{headers:{'content-type':'text/event-stream'}}));
    };`});
  const chat='/conversations/new?member='+member.id;
  const go=path=>browser.evaluate(`(()=>{history.pushState({},'',${JSON.stringify(path)});dispatchEvent(new PopStateEvent('popstate'));})()`);
  const hasStop="[...document.querySelectorAll('button')].some(button=>button.getAttribute('aria-label')==='Stop response'&&button.getBoundingClientRect().width)";
  await browser.navigate(bridge.origin+chat);
  await until(()=>browser.evaluate('typeof window.__AUTOHAND_SQUAD_VERIFY_SEND__==="function"'),'conversation mounted');
  await browser.evaluate('window.__AUTOHAND_SQUAD_VERIFY_SEND__("Write the long report")');
  await until(()=>browser.evaluate(hasStop),'Stop while the reply streams');
  assert.equal(await browser.evaluate('window.__streams.opened'),1);

  await go('/channels');
  await until(()=>browser.evaluate('typeof window.__AUTOHAND_SQUAD_VERIFY_SEND__!=="function"'),'conversation unmounted on Channels');
  await go(chat);
  await until(()=>browser.evaluate('typeof window.__AUTOHAND_SQUAD_VERIFY_SEND__==="function"'),'conversation mounted again');
  await until(()=>browser.evaluate(hasStop),'Stop is still there after coming back (it was gone before ADR-0298)');
  await browser.click('Stop response');
  await until(()=>browser.evaluate('window.__streams.aborted===1'),'Stop reaches the stream that kept running');
  await until(()=>browser.evaluate(`!(${hasStop})`),'and the composer is ready again');
  assert.equal(await browser.evaluate('window.__streams.opened'),1,'nothing was sent twice');
  assert.deepEqual(browser.errors,[]);
  console.log('PASS a reply still streaming after leaving the chat keeps Stop on return, and Stop reaches it; real app, fixture stream.');
} finally {await browser?.close();await bridge.close();}
