import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOwnershipBroker } from '../server/ownership/broker.mjs';
import { ensureDataset } from '../server/ownership/datasets.mjs';
import { ownerKey } from '../server/ownership/identity.mjs';
import { startBrowser, until } from './lib/reliability-browser.mjs';
import { createCloudFixture } from './fixtures/ownership-cloud-fixture.mjs';

const directory=await mkdtemp(join(tmpdir(),'squad-backups-browser-')),serviceRoot=join(directory,'squad'),rootDir=fileURLToPath(new URL('..',import.meta.url));
const issuer='https://identity.example.test',actor={issuer,id:'alice',email:'alice@example.test',name:'Alice'},owner={kind:'user',issuer,id:'alice'},token='fixture-no-provider-credential',fingerprint=createHash('sha256').update(token).digest('hex');
const configPath=join(directory,'config.json'),home=join(directory,'home'),savedEnvironment={};let broker,browser,fixturePaths,secondPage;
const env={HOME:home,AUTOHAND_HOME:join(home,'.autohand'),AUTOHAND_USER_CONFIG_PATH:configPath,NODE_OPTIONS:`--import=${fileURLToPath(new URL('./fixtures/ownership-browser-guard.mjs',import.meta.url))}`};
const liveStreams=new Set();
const seed=async(path,value)=>{await mkdir(dirname(path),{recursive:true});await writeFile(path,JSON.stringify(value));};
try {
  await mkdir(home,{recursive:true});
  for(const [key,value]of Object.entries(env)){savedEnvironment[key]=process.env[key];process.env[key]=value;}
  await seed(configPath,{auth:{token,email:actor.email,expiresAt:'2099-01-01T00:00:00.000Z'}});
  const paths=await ensureDataset(serviceRoot,ownerKey(owner));
  fixturePaths=paths;
  await mkdir(join(paths.appRoot,'agents','eva','memory'),{recursive:true});await writeFile(join(paths.appRoot,'agents','eva','memory','MEMORY.md'),'Cloud exact file bytes\0');
  const profile={id:'eva',name:'Eva',role:'QA',ownership:owner,status:'paused',harness:{id:'autohand',model:'fixture'},workspace:'',projects:[],memory:[{id:'preference',text:'Verify exact evidence.'}],skills:[],profileFiles:[]};
  await seed(join(paths.dataRoot,'channels.json'),{version:1,revision:1,channels:[],threads:[],messages:[],agentChannelAccess:{eva:{agent:profile,mode:'ask',workspaceModes:{},removed:false}}});
  await seed(join(paths.dataRoot,'member-availability.json'),{version:1,members:{eva:{memberId:'eva',onBreak:true}}});
  await seed(join(paths.dataRoot,'browser-state.json'),{version:1,revision:1,messagesByAgent:{eva:[{id:'question',role:'user',body:'Preserve the current conversation.'}]}});
  const identity={credential:()=>({token,fingerprint}),verify:async()=>({actor,fingerprint,expiresAt:Date.now()+3600_000}),personal:()=>({owner,label:'Alice’s personal Squad',role:'owner',canWrite:true}),authorize:async(_actor,selected)=>{assert.deepEqual(selected,owner);return {owner,label:'Alice’s personal Squad',role:'owner',canWrite:true};},owners:async()=>[{owner,label:'Alice’s personal Squad',role:'owner',canWrite:true}]};
  const cloud=createCloudFixture({owner,actor,identityToken:token});
  broker=createOwnershipBroker({rootDir,serviceRoot,configPath,identity,port:0,ownedCloudBaseUrl:'https://cloud.fixture',ownedCloudFetch:cloud.fetch});
  broker.server.on('request',(request,response)=>{if(new URL(request.url,'http://localhost').pathname.endsWith('/events')){liveStreams.add(response);response.once('close',()=>liveStreams.delete(response));}});
  const origin=await broker.listen();
  await until(()=>broker.context().state==='ready','owned browser fixture ready');
  browser=await startBrowser({disableBackForwardCache:true});
  // Two failures during first hydration. The channel list can't be read, which
  // must present Retry rather than reject the async success callback
  // indefinitely. The message cache has no room, which must not stop Squad at
  // all: that cache is only a copy of what the bridge keeps (ADR-0286).
  await browser.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    if(location.origin===${JSON.stringify(origin)}) {
      window.failOwnedCache=!sessionStorage.getItem('__fixtureCacheRecovered');
      const write=Storage.prototype.setItem;
      Storage.prototype.setItem=function(key,value) {
        if(window.failOwnedCache && String(key).startsWith('autohandSquad.owner.v1.') && String(key).endsWith('.autohandSquad.v1.messages')) { sessionStorage.setItem('__fixtureCacheRefused','1'); throw new DOMException('Local cache is full. Free some space and retry.','QuotaExceededError'); }
        return write.call(this,key,value);
      };
      const send=window.fetch.bind(window);
      window.fetch=(input,init)=>{
        const path=new URL(typeof input==='string'?input:input.url||String(input),location.origin).pathname;
        if(path==='/api/ownership/retry') sessionStorage.setItem('__fixtureRetried','1');
        if(path==='/api/channels' && !sessionStorage.getItem('__fixtureChannelsRecovered')) return Promise.resolve(new Response(JSON.stringify({success:false,error:'Fixture: the saved channels could not be read.'}),{status:503,headers:{'content-type':'application/json'}}));
        return send(input,init);
      };
    }
  `});
  await browser.navigate(`${origin}/settings/backups`);
  // Squad also tries again by itself each second, so the button comes and goes:
  // it is found and pressed in one step, as the failure ends.
  await until(()=>browser.evaluate("(()=>{const retry=[...document.querySelectorAll('button')].find(button=>button.innerText==='Retry');if(!retry||!document.body?.innerText.includes('Fixture: the saved channels could not be read.'))return false;sessionStorage.setItem('__fixtureChannelsRecovered','1');retry.click();return true;})()"),'a failed load exits Loading with an actionable Retry',8_000);
  await until(()=>browser.evaluate("Boolean(document.body?.innerText.includes('Free for a new task'))"),'Squad opens with the canonical roster although its message cache is full',30_000);
  assert.equal(await browser.evaluate("sessionStorage.getItem('__fixtureRetried')"),'1','Retry asked the bridge again');
  assert.equal(await browser.evaluate("sessionStorage.getItem('__fixtureCacheRefused')"),'1','the message cache really was refused');
  assert.equal(await browser.evaluate("/local storage is full|cache is full/.test(document.body.innerText)"),false,'a full message cache is never shown as a full device');
  assert.equal(await browser.evaluate("Object.keys(localStorage).some(key=>key.startsWith('autohandSquad.owner.v1.')&&key.endsWith('.autohandSquad.v1.messages'))"),false,'the refused history is not on disk');
  assert.deepEqual(browser.errors,[],'both failures are handled without an unhandled rejection');
  assert.equal(JSON.parse(await readFile(join(paths.dataRoot,'browser-state.json'),'utf8')).messagesByAgent.eva[0].body,'Preserve the current conversation.','neither failure can alter canonical conversations');
  await browser.evaluate("window.failOwnedCache=false; sessionStorage.setItem('__fixtureCacheRecovered','1')");
  await browser.navigate(`${origin}/settings/backups`);
  await until(()=>browser.evaluate("document.body.innerText.includes('Members to include')"),'Backups settings render',30_000);
  assert.equal(await browser.evaluate("document.body.innerText.includes('Eva')"),true);
  await browser.click('Export backup');
  await until(()=>browser.evaluate("document.body.innerText.includes('Download JSON backup')"),'verified download receipt',15_000);
  const downloads=join(directory,'downloads');await mkdir(downloads);
  await browser.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});
  const initialRealm=await browser.evaluate('performance.timeOrigin');
  await browser.send('Runtime.evaluate',{expression:"[...document.querySelectorAll('a')].find(link=>link.innerText.includes('Download JSON backup')).click()",userGesture:true});
  const savedName=await until(async()=>(await readdir(downloads)).find(name=>name.endsWith('.json')),'clicked backup download reaches the filesystem');
  const clickedBackup=JSON.parse(await readFile(join(downloads,savedName),'utf8'));
  assert.equal(clickedBackup.agents[0].profile.name,'Eva');
  assert(clickedBackup.files.some(file=>Buffer.from(file.content,'base64').toString()==='Cloud exact file bytes\0'));
  assert.equal(await browser.evaluate('performance.timeOrigin'),initialRealm,'downloading keeps the current Squad page open');
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),true);
  await browser.screenshot('.codex-artifacts/ownership/backups-desktop.png');
  await browser.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),true);
  await browser.screenshot('.codex-artifacts/ownership/backups-phone.png');
  assert.equal(cloud.calls,0,'opening Backups and local export never contacts cloud');
  await browser.click('Save selected members to cloud');
  await until(()=>browser.evaluate("document.body.innerText.includes('Cloud backup saved.')"),'explicit cloud save receipt',15_000);
  assert.equal(cloud.retainedCount,1);
  await browser.evaluate("document.getElementById('cloud-backups-title').scrollIntoView({block:'start'})");
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),true);
  await browser.screenshot('.codex-artifacts/ownership/cloud-backups-phone.png');
  cloud.edit('eva',record=>{record.profile.name='Newer remote Eva';});
  await browser.click('Save selected members to cloud');
  await until(()=>browser.evaluate("document.body.innerText.includes('Cloud changes need your decision')"),'cloud conflict remains blocked');
  assert.equal(cloud.agent('eva').content.profile.name,'Newer remote Eva');
  assert.equal(await browser.evaluate("[...document.querySelectorAll('button')].find(button=>button.innerText==='Use this backup’s local versions').disabled"),true);
  await browser.evaluate("[...document.querySelectorAll('label')].find(label=>label.innerText.includes('Replace these conflicting cloud records')).querySelector('[role=checkbox]').click()");
  await browser.click('Use this backup’s local versions');
  await until(()=>browser.evaluate("document.body.innerText.includes('Cloud backup saved.')"),'explicit cloud conflict resolved');
  assert.equal(cloud.agent('eva').content.profile.name,'Eva');assert.equal(cloud.retainedCount,2);
  await browser.evaluate("localStorage.setItem('autohandSquad.v1.agents',JSON.stringify([{id:'older-member',name:'Earlier browser member'}]));localStorage.setItem('autohandSquad.v1.messages',JSON.stringify({'older-member':[{id:'old',role:'user',body:'Keep old browser conversation.'}]}))");
  await browser.evaluate("[...document.querySelectorAll('label')].find(label=>label.innerText.includes('Include old Squad members')).querySelector('[role=checkbox]').click()");
  assert.equal(await browser.evaluate("[...document.querySelectorAll('button')].find(button=>button.innerText==='Preview older data').disabled"),true,'legacy sources need separate consent before reading');
  await browser.evaluate("[...document.querySelectorAll('label')].find(label=>label.innerText.includes('I choose these unowned sources')).querySelector('[role=checkbox]').click()");
  await browser.click('Preview older data');
  await until(()=>browser.evaluate("document.body.innerText.includes('Older data verified.')"),'manual old-browser preview');
  assert.equal(await browser.evaluate("document.body.innerText.includes('Earlier browser member')"),true);
  assert.equal(await browser.evaluate("JSON.parse(localStorage.getItem('autohandSquad.v1.agents'))[0].name"),'Earlier browser member','original unscoped data remains intact');
  assert.equal(broker.context().datasetId,paths.datasetId,'preview never adopts old data');
  await browser.evaluate("document.getElementById('legacy-recovery-title').scrollIntoView({block:'start'})");
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),true);
  await browser.screenshot('.codex-artifacts/ownership/legacy-recovery-phone.png');
  await browser.click('Download JSON');
  await until(()=>browser.evaluate("document.body.innerText.includes('Download verified JSON cloud snapshot')"),'cloud download receipt');
  const cloudDownload=await browser.evaluate("[...document.querySelectorAll('a')].find(link=>link.innerText.includes('Download verified JSON cloud snapshot')).href");
  const cloudDocument=await(await fetch(cloudDownload)).json();assert.equal(Buffer.from(cloudDocument.files[0].content,'base64').toString(),'Cloud exact file bytes\0');
  await browser.click('Preview restore');
  await until(()=>browser.evaluate("document.body.innerText.includes('Verified file: Squad backup') && ![...document.querySelectorAll('button')].find(button=>button.innerText==='Remove').disabled"),'cloud restore preview uses same local transaction flow');
  await browser.click('Remove');
  await until(()=>browser.evaluate("[...document.querySelectorAll('button')].some(button=>button.innerText==='Remove cloud snapshot')"),'cloud removal confirmation');
  await browser.click('Remove cloud snapshot');await until(()=>cloud.retainedCount===1,'explicit cloud snapshot removal');
  const download=await browser.evaluate("document.querySelector('a[href*=\"/api/backups/\"]').href");
  const portable=await(await fetch(download)).json();portable.agents[0].profile.name='Imported Eva';
  const importPath=join(directory,'roundtrip.json');await writeFile(importPath,JSON.stringify(portable));
  const dom=await browser.send('DOM.getDocument'),fileInput=await browser.send('DOM.querySelector',{nodeId:dom.root.nodeId,selector:'input[type=file]'});
  await browser.send('DOM.setFileInputFiles',{nodeId:fileInput.nodeId,files:[importPath]});
  await until(()=>browser.evaluate("document.body.innerText.includes('Restore into Alice’s personal Squad')"),'verified import preview');
  await browser.evaluate("[...document.querySelectorAll('p')].find(element=>element.innerText==='Restore into Alice’s personal Squad').scrollIntoView({block:'start'})");
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),true);
  await browser.screenshot('.codex-artifacts/ownership/restore-preview-phone.png');
  assert.equal(await browser.evaluate("[...document.querySelectorAll('button')].find(button=>button.innerText==='Restore into selected Squad').disabled"),true,'replacement requires explicit confirmation');
  await browser.evaluate("[...document.querySelectorAll('label')].find(label=>label.innerText.includes('I understand this replaces')).querySelector('[role=checkbox]').click()");
  await until(()=>browser.evaluate("![...document.querySelectorAll('button')].find(button=>button.innerText==='Restore into selected Squad').disabled"),'replacement confirmation applied');
  await browser.click('Restore into selected Squad');
  await until(()=>browser.evaluate("document.body.innerText.includes('Your backup has been restored')"),'durable completion screen after realm change',30_000);
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),true);
  await browser.screenshot('.codex-artifacts/ownership/restore-complete-phone.png');
  assert.equal(broker.context().state,'awaiting_restart');
  const completionRealm=await browser.evaluate('performance.timeOrigin');
  await browser.click('Restart Squad');await until(()=>broker.context().state==='ready','acknowledged dataset ready');
  await until(()=>browser.evaluate(`performance.timeOrigin!==${completionRealm}&&document.readyState==='complete'`),'explicit restart finished its fresh-realm navigation',30_000);
  await browser.navigate(`${origin}/settings/backups`);
  await until(()=>browser.evaluate("document.body.innerText.includes('Imported Eva')"),'new dataset roster rendered after explicit restart',30_000);
  const {targetId}=await browser.send('Target.createTarget',{url:`${origin}/settings/backups`});
  const page=await until(async()=>{const pages=await(await fetch(`${browser.debugOrigin}/json`)).json();return pages.find(item=>item.id===targetId);},'second same-profile page');
  const socket=new WebSocket(page.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  const requests=new Map(),secondErrors=[];let commandId=0;
  socket.addEventListener('message',event=>{const message=JSON.parse(String(event.data));if(message.method==='Runtime.exceptionThrown')secondErrors.push(message.params.exceptionDetails.text);const pending=requests.get(message.id);if(pending){requests.delete(message.id);clearTimeout(pending.timer);message.error?pending.reject(Error(message.error.message)):pending.resolve(message.result);}});
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++commandId,timer=setTimeout(()=>{requests.delete(id);reject(Error(`Second page ${method} timed out`));},15_000);requests.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const result=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result.value;};
  secondPage={close:async()=>{for(const entry of requests.values())clearTimeout(entry.timer);socket.close();await browser.send('Target.closeTarget',{targetId});}};
  await send('Runtime.enable');await until(()=>evaluate("document.body.innerText.includes('Members to include')"),'second window hydrated');
  console.log(`[two-pages] ${liveStreams.size} concurrent event streams before the second-window save`);
  assert(liveStreams.size<=4,'two ordinary windows leave HTTP connection slots for saves');
  // A second page in the SAME browser profile saves through the real owned
  // API. No agent prompt or provider is needed to exercise CAS on current chats.
  const savedInSecond=await evaluate(`(async()=>{const context=(await(await fetch('/api/ownership/context')).json()).data;const headers={'content-type':'application/json','x-squad-context':context.generation};const saved=(await(await fetch('/api/owned/browser-state',{headers})).json()).data;const member=Object.keys(saved.messagesByAgent)[0];saved.messagesByAgent[member][0].body='Edited in the second window.';const response=await fetch('/api/owned/browser-state',{method:'PUT',headers,body:JSON.stringify({baseRevision:saved.revision,messagesByAgent:saved.messagesByAgent})});return {status:response.status,member};})()`);
  assert.equal(savedInSecond.status,200);
  await browser.click('Export backup');
  await until(()=>browser.evaluate("document.body.innerText.includes('Saved conversations changed in another window')"),'stale first-window export is blocked');
  const live=await fetch(`${origin}/api/owned/browser-state`,{headers:{'x-squad-context':broker.context().generation}}).then(response=>response.json());
  assert.equal(live.data.messagesByAgent[savedInSecond.member][0].body,'Edited in the second window.','first window cannot overwrite another saved conversation');
  assert.equal(await browser.evaluate("[...document.querySelectorAll('button')].some(button=>button.innerText==='Download local conversation draft')"),true);
  assert.deepEqual(secondErrors,[]);await secondPage.close();secondPage=null;
  await browser.click('Reload saved conversations');
  await until(()=>browser.evaluate("document.body.innerText.includes('Members to include') && document.body.innerText.includes('An earlier local conversation draft was preserved')"),'reload preserves conflicting local draft');
  await browser.click('Export backup');await until(()=>browser.evaluate("document.body.innerText.includes('Download JSON backup')"),'reloaded canonical conversations export');
  const recoveredDownload=await browser.evaluate("document.querySelector('a[href*=\"/api/backups/\"]').href");
  const recovered=await(await fetch(recoveredDownload)).json();
  assert.equal(recovered.agents[0].conversations.find(chat=>chat.current).messages[0].body,'Edited in the second window.');
  await browser.navigate(`${origin}/settings/runtime`);
  await until(()=>browser.evaluate("document.body.innerText.includes('Recording belongs to the Squad where you enable it.')"),'scoped outside-session settings copy');
  await browser.evaluate("document.querySelector('[data-testid=outside-sessions]').scrollIntoView({block:'start'})");
  assert.equal(await browser.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),true);
  await browser.screenshot('.codex-artifacts/ownership/outside-sessions-phone.png');
  const state=JSON.parse(await readFile(join(paths.dataRoot,'browser-state.json'),'utf8'));
  assert.equal(state.messagesByAgent.eva[0].body,'Preserve the current conversation.');
  assert.deepEqual(browser.errors,[]);
  console.log('Owned Backups browser: actual writable isolated broker, canonical hydration, export/restore preview, manual legacy preview, explicit replacement, fresh-realm completion/restart and two same-profile pages with CAS conflict/draft recovery passed at desktop/390px with no JS exceptions. Cloud opt-in, upload/conflict confirmation, exact download, preview and removal use an in-process cloud transport; real D1/R2 behavior is tested separately. Child execution/external network denied; installed app and real data untouched.');
}catch(error){if(browser)console.error(await browser.evaluate('document.body.innerText').catch(()=>''));if(fixturePaths)console.error(await readFile(join(fixturePaths.root,'worker.log'),'utf8').catch(()=>''));throw error;}
finally{await secondPage?.close();await browser?.close();await broker?.close();for(const [key,value]of Object.entries(savedEnvironment)){if(value===undefined)delete process.env[key];else process.env[key]=value;}await rm(directory,{recursive:true,force:true});}
