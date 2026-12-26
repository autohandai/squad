// The chat header's engine menu changes the PRIMARY engine, its model and its
// reasoning effort in place (ADR-0299). Before, the menu offered the engine
// only, saved it with a Save button below the fallbacks and Keep working, and
// had no model or effort for the primary: the owner had to open the profile's
// Harness page for those. This drives the real menu in a browser against an
// isolated fixture bridge (no real engine runs; the fixture engines only
// record the turns they receive), using the keyboard for the engine.
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {delay,startBridge,startBrowser,until} from './lib/reliability-browser.mjs';
import {prepareModelRoutingFixture} from './lib/model-routing-fixtures.mjs';
import {seedOwnedBrowserFixture} from './lib/owned-bridge-fixture.mjs';

const artifact=process.env.ENGINE_POPOVER_ARTIFACTS||'.codex-artifacts/engine-popover';
await mkdir(artifact,{recursive:true});
const bridge=await startBridge({prepare:prepareModelRoutingFixture});
let browser;
const pause=ms=>new Promise(done=>setTimeout(done,ms));
try{
  // The owner's case: the Chief of Staff on Autohand Code with a Codex fallback.
  const member={id:'asq_cos_popover',name:'Chief of Staff',role:'Chief of Staff',employeeType:'chief-of-staff',workspace:process.cwd(),projects:[{path:process.cwd()}],harness:{id:'autohand'},modelAssignment:{mode:'inherit'},modelRouting:{version:1,fallbacks:[{harness:{id:'codex',model:'codex-recovery'}}]},permissions:{}};
  // No fallbacks: the router adds no route, so the engine's own model must reach the turn by itself.
  const plain={...member,id:'asq_plain_popover',name:'Plain Member',role:'Writer',employeeType:'',modelRouting:{version:1,fallbacks:[]}};
  const secured={...plain,id:'asq_secured_popover',name:'Secured Member',permissions:{modelSecurityEnabled:true,modelSecurity:{provider:'autohandai',model:'fixture-moa'}}};
  browser=await startBrowser();
  await seedOwnedBrowserFixture(bridge,browser,{members:[member,plain,secured]});
  const saved=async(id=member.id)=>(await bridge.api('/api/channels')).data.agentChannelAccess[id].agent;
  const key=async(key,code,vk)=>{await browser.send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:vk});await browser.send('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:vk});};
  const combo=label=>`document.querySelector('[data-slot=popover-content] [role=combobox][aria-label=${JSON.stringify(label)}]')`;
  const openMenu=async()=>{
    await until(()=>browser.evaluate("Boolean(document.querySelector('[data-testid=chat-engine-label]'))"),'chat header',60000);
    // A real pointer click at the chip: a hidden chip (it used to be hidden
    // below 640px) has no box to click and fails here.
    // One click, no retry: a second try would hide a menu that closes itself.
    const box=()=>browser.evaluate("JSON.stringify((()=>{const r=document.querySelector('[data-testid=chat-engine-label]').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2,r.width];})())");
    let still='';await until(async()=>{const now=await box();await delay(250);still=await box();return still===now;},'chat header at rest');
    const [x,y]=JSON.parse(still);
    await browser.evaluate("window.__clicked='nothing';document.addEventListener('click',event=>{window.__clicked=event.target.closest?.('button')?.outerHTML.slice(0,200)||event.target.tagName;},{capture:true,once:true})");
    assert.ok(x>0&&y>0,'the engine chip is visible in the header');
    for(const type of ['mousePressed','mouseReleased'])await browser.send('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
    await until(()=>browser.evaluate("Boolean(document.querySelector('[data-slot=popover-content] [data-testid=primary-engine]'))"),'engine menu open').catch(async error=>{throw new Error(`${error.message}; clicked ${x},${y}: ${await browser.evaluate('window.__clicked')}; chip now ${await box()}`);});
  };
  const turns=async engine=>(await readFile(join(bridge.directory,'model-calls.jsonl'),'utf8').catch(()=>'')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(row=>row.engine===engine&&row.kind==='turn');
  const closeMenu=async()=>{await key('Escape','Escape',27);await until(()=>browser.evaluate("!document.querySelector('[data-slot=popover-content]')"),'menu closed');};
  const send=async(name,message,engine)=>{
    const before=(await turns(engine)).length;
    await browser.fill(`textarea[placeholder="Talk to ${name}..."]`,message);
    await until(()=>browser.evaluate("[...document.querySelectorAll('button')].some(b=>b.getAttribute('aria-label')==='Send chat message'&&!b.disabled)"),'message ready');
    await browser.click('Send chat message');
    await until(async()=>(await turns(engine)).length>before,'turn reached '+engine,60000);
    await until(()=>browser.evaluate("!document.querySelector('button[aria-label=\"Stop chat response\"]')"),'turn finished',60000);
    return (await turns(engine)).at(-1);
  };
  // Pick an option of an open list with the keyboard: focus it, Enter.
  const pickOption=async text=>{
    await until(()=>browser.evaluate(`[...document.querySelectorAll('[role=option]')].some(o=>o.textContent.startsWith(${JSON.stringify(text)}))`),'option '+text);
    await browser.evaluate(`(()=>{const o=[...document.querySelectorAll('[role=option]')].find(o=>o.textContent.startsWith(${JSON.stringify(text)}));o.scrollIntoView({block:'center'});o.focus();})()`);
    await key('Enter','Enter',13);
    await until(()=>browser.evaluate("!document.querySelector('[role=listbox]')"),'list closes after '+text);
  };
  const pickWithKeyboard=async(selector,text)=>{
    await until(()=>browser.evaluate(`${selector}?.disabled===false`),'enabled '+selector);
    await browser.evaluate(`${selector}.focus()`);
    await key('Enter','Enter',13);
    await pickOption(text);
  };

  // Hold the first default voice acknowledgement and its channel refresh.
  // The first deliberate edit must follow that write, even before React
  // has received the new profile revision.
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{
    if (sessionStorage.voiceTestStarted) return;
    sessionStorage.voiceTestStarted = '1';
    const original = window.fetch.bind(window);
    let initial, held = true;
    const pending = new Promise(resolve => { window.finishVoice = () => { held = false; resolve(); }; });
    window.fetch = async (input, options = {}) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.origin).pathname;
      if (held && path === '/api/channels' && initial) return initial.clone();
      const response = await original(input, options);
      if (held && path === '/api/channels') initial = response.clone();
      if (path === '/api/control-plane/members/${member.id}' && options.method === 'PATCH' && JSON.parse(options.body).voice) {
        window.voiceCommitted = response.ok;
        await pending;
      }
      return response;
    };
  })();` });
  await browser.navigate(bridge.origin+'/conversations/new?member='+member.id);
  await openMenu();
  const text=await browser.evaluate("document.querySelector('[data-slot=popover-content]').innerText");
  assert.ok(!text.includes('Personality, model, and permissions stay the same'),'the note no longer promises the model stays the same');
  assert.ok(text.includes('Personality and permissions stay the same'),'the note says what does stay');
  assert.ok(!(await browser.evaluate("[...document.querySelectorAll('[data-slot=popover-content] button')].some(b=>b.innerText.trim()==='Save')")),'no separate Save below the fallbacks: choices save as made, like the fallback rows');
  await until(()=>browser.evaluate(`Boolean(${combo('Model')})`),'the primary has a model picker');

  await until(() => browser.evaluate('window.voiceCommitted === true'), 'initial voice saved before the first engine selection');
  // Closing before the deferred typeahead focus runs must leave a usable
  // picker. Dispatch in one turn so this also catches the race on fast CI.
  await browser.evaluate("document.querySelector('#chat-harness').focus()");
  await key('Enter','Enter',13);
  await until(()=>browser.evaluate("document.activeElement?.getAttribute('role')==='option'"),'first option focused');
  await browser.evaluate(`(() => {
    const option = document.activeElement;
    for (const key of ['c', 'Escape']) {
      option.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles:true, cancelable:true }));
    }
  })()`);
  await until(()=>browser.evaluate("!document.querySelector('[role=listbox]') && document.activeElement?.id==='chat-harness'"),'Escape returns to the engine picker');
  assert.deepEqual(browser.errors, [], 'no stale focus after closing a search');
  assert.equal((await saved()).harness.id, 'autohand', 'dismissing the search preserves the engine');

  // 1. Engine by keyboard: Autohand Code -> Codex saves at once, on the
  //    engine's default model, and the old primary takes Codex's fallback place.
  await browser.evaluate("document.querySelector('#chat-harness').focus()");
  await key('Enter','Enter',13);
  await until(()=>browser.evaluate("document.activeElement?.getAttribute('role')==='option'"),'list open with an option focused');
  for(const letter of 'codex')await key(letter,'Key'+letter.toUpperCase(),letter.toUpperCase().charCodeAt(0));
  await until(()=>browser.evaluate("document.activeElement?.textContent.startsWith('Codex')"),'typing finds Codex');
  await key('Enter','Enter',13);
  await until(()=>browser.evaluate("!document.querySelector('[role=listbox]')"),'first engine selected while voice acknowledgement is pending');
  await browser.evaluate('window.finishVoice()');
  await until(async()=>(await saved()).harness?.id==='codex','engine saved without a Save button');
  await until(()=>browser.evaluate("document.activeElement?.id==='chat-harness'"),'focus returns to the engine after saving');
  await until(()=>browser.evaluate(`${combo('Model')}?.disabled===false`),'Codex models loaded for Tab');
  await key('Tab','Tab',9);
  await until(()=>browser.evaluate(`document.activeElement===${combo('Model')}`),'Tab reaches the model');
  let agent=await saved();
  assert.equal(agent.harness.model,'','a new engine starts on its default model: Autohand’s model never carries over');
  assert.deepEqual(agent.modelRouting.fallbacks.map(route=>route.harness.id),['autohand'],'switching onto the fallback’s engine swaps the old primary in (ADR-0291 rule)');
  const revision=agent.profileRevision;

  // 2. Model and effort from what Codex reports.
  await until(()=>browser.evaluate(`${combo('Model')}?.disabled===false`),'Codex models loaded');
  await browser.evaluate(`${combo('Model')}.click()`);
  await pickOption('Codex Second');
  await until(async()=>(await saved()).harness?.model==='codex-second','model saved');
  await until(()=>browser.evaluate(`Boolean(${combo('Reasoning effort')})`),'Codex offers reasoning effort');
  await pickWithKeyboard(combo('Reasoning effort'),'High');
  await until(async()=>(await saved()).harness?.effort==='high','effort saved');
  assert.ok((await saved()).profileRevision>revision,'each choice is a revisioned profile save');
  // What the engine is actually told: not only what the profile says.
  await closeMenu();
  let turn=await send('Chief of Staff','First turn on the chosen engine.','codex');
  assert.equal(turn.model,'codex-second','the turn runs the chosen model');
  assert.ok(turn.args.some(arg=>/high/.test(arg)&&/effort/.test(arg)),'the turn runs the chosen effort: '+JSON.stringify(turn.args.slice(0,14)));
  // A chat that opens with an effort already saved keeps it in the composer.
  await browser.evaluate('window.beforeEffortReload=true');await browser.send('Page.reload');
  await until(()=>browser.evaluate("!window.beforeEffortReload&&Boolean(document.querySelector('textarea[placeholder=\"Talk to Chief of Staff...\"]'))"),'chat reloaded with the saved effort',60000);
  await openMenu();await pickWithKeyboard(combo('Reasoning effort'),'Low');
  await until(async()=>(await saved()).harness?.effort==='low','effort changed');
  await closeMenu();turn=await send('Chief of Staff','Second turn with less effort.','codex');
  assert.ok(turn.args.some(arg=>/low/.test(arg)&&/effort/.test(arg))&&!turn.args.some(arg=>/high/.test(arg)&&/effort/.test(arg)),'the composer does not send the effort chosen before');
  await openMenu();
  // A custom ID is one save, committed with Enter, not one per key.
  const customProfile=await saved(),customBefore=customProfile.profileRevision;
  await until(()=>browser.evaluate(`${combo('Model')}?.disabled===false`),'models loaded');
  await browser.evaluate(`${combo('Model')}.click()`);await pickOption('Custom model ID');
  await until(()=>browser.evaluate("document.activeElement?.matches('[data-testid=primary-engine] input')"),'the custom ID field takes focus');
  await browser.evaluate("document.activeElement.select()");
  for(const letter of 'codexown')await browser.send('Input.insertText',{text:letter});
  await pause(400);{const now=await saved();assert.equal(now.profileRevision,customBefore,'typing saves nothing yet: '+JSON.stringify({harness:now.harness,memory:now.memory?.length,before:customProfile&&Object.keys(now).filter(field=>JSON.stringify(now[field])!==JSON.stringify(customProfile[field]))}));}
  await key('Enter','Enter',13);
  await until(async()=>(await saved()).harness?.model==='codexown','custom ID saved');
  assert.equal((await saved()).profileRevision,customBefore+1,'one save for a custom ID');

  // 3. Save in flight says so.
  await browser.evaluate(`(()=>{const original=window.fetch.bind(window);window.__engineHold=null;window.fetch=(input,options)=>{const path=new URL(typeof input==='string'?input:input.url,location.origin).pathname;
    if(window.__engineHoldSaves&&path.endsWith('/channel-access')&&options?.method==='PUT')return new Promise(resolve=>{window.__engineHold=()=>resolve(original(input,options));});
    if(window.__engineHoldChannels&&path==='/api/channels')return Promise.resolve(new Response(JSON.stringify(window.__engineHeldChannels),{headers:{'content-type':'application/json'}}));
    if(window.__engineFailModels&&path==='/api/harnesses/models')return Promise.resolve(new Response(JSON.stringify({success:false,error:'Fixture catalog unavailable'}),{status:503,headers:{'content-type':'application/json'}}));
    return original(input,options);};})()`);
  await browser.evaluate('window.__engineHoldSaves=true');
  await pickWithKeyboard("document.querySelector('#chat-harness')",'Claude Code');
  await until(()=>browser.evaluate("Boolean(window.__engineHold)&&document.querySelector('[data-testid=primary-engine]').innerText.includes('Saving…')"),'save in flight shows Saving…');
  await browser.evaluate('window.__engineHoldSaves=false;window.__engineHold()');
  await until(async()=>(await saved()).harness?.id==='claude','second engine saved');
  agent=await saved();
  assert.equal(agent.harness.model,'','Codex’s model is not carried to Claude Code');
  assert.equal(agent.harness.effort,'','Codex’s effort is not carried to Claude Code');
  await until(()=>browser.evaluate("!document.querySelector('[data-testid=primary-engine]').innerText.includes('Saving…')"),'saving line cleared');
  await until(()=>browser.evaluate(`${combo('Model')}?.disabled===false`),'Claude Code models loaded');
  await browser.evaluate(`${combo('Model')}.click()`);
  assert.ok(!(await browser.evaluate("[...document.querySelectorAll('[role=option]')].some(o=>o.textContent.includes('codex-second'))")),'the model list is Claude Code’s, not Codex’s');
  await pickOption('Claude Fixture');
  await until(async()=>(await saved()).harness?.model==='claude-fixture','Claude Code model saved');

  // 4. A refused save: the profile changed elsewhere (the phone, another
  //    window) and this window has not heard yet. The bridge's own message
  //    shows, the choice is kept with Retry, nothing is overwritten.
  await browser.evaluate("(async()=>{window.__engineHeldChannels=await(await fetch('/api/channels')).json();window.__engineHoldChannels=true;})()");
  const before=await saved();
  const elsewhere=await bridge.api(`/api/control-plane/members/${member.id}`,'PATCH',{description:'Changed on the phone',expectedRevision:before.profileRevision});
  assert.equal(elsewhere.success,true,elsewhere.error);
  await browser.evaluate(`${combo('Model')}.click()`);
  await pickOption('Engine default');
  await until(()=>browser.evaluate("[...document.querySelectorAll('[data-testid=primary-engine] [role=alert]')].some(e=>e.textContent.includes('Member profile changed'))"),'stale save refused with the bridge’s message');
  assert.equal((await saved()).harness.model,'claude-fixture','a refused save changes nothing');
  assert.ok(await browser.evaluate("[...document.querySelectorAll('[data-testid=primary-engine] button')].some(b=>b.innerText.trim()==='Retry')"),'the refused choice is kept with Retry');
  await browser.screenshot(artifact+'/refused-save.png');
  // The window hears the newer profile, then Retry saves the kept choice.
  await browser.evaluate('window.__engineHoldChannels=false');
  const newer=await bridge.api(`/api/control-plane/members/${member.id}`,'PATCH',{description:'Changed again',expectedRevision:(await saved()).profileRevision});
  assert.equal(newer.success,true,newer.error);
  await until(async()=>{if(await browser.evaluate("(()=>{const b=[...document.querySelectorAll('[data-testid=primary-engine] button')].find(b=>b.innerText.trim()==='Retry'&&!b.disabled);if(b)b.click();return true;})()"))await pause(500);return (await saved()).harness.model==='';},'Retry saves the kept choice',30000);
  assert.equal((await saved()).description,'Changed again','the other edit survives');
  assert.ok(!(await browser.evaluate("document.body.innerText.includes('Could not save Chief of Staff settings')")),'no second, window-wide copy of the refusal');
  await browser.evaluate('window.beforeEngineReload=true');await browser.send('Page.reload');
  await until(()=>browser.evaluate('!window.beforeEngineReload'),'reloaded');
  await openMenu();

  // 5. Model list failing: a short state, never a raw error; the engine
  //    default still applies and the menu stays usable.
  await browser.evaluate(`(()=>{const original=window.fetch.bind(window);window.fetch=(input,options)=>{const path=new URL(typeof input==='string'?input:input.url,location.origin).pathname;if(window.__engineFailModels&&path==='/api/harnesses/models')return Promise.resolve(new Response(JSON.stringify({success:false,error:'Fixture catalog unavailable'}),{status:503,headers:{'content-type':'application/json'}}));return original(input,options);};window.__engineFailModels=true;})()`);
  await pickWithKeyboard("document.querySelector('#chat-harness')",'Codex');
  await until(async()=>(await saved()).harness?.id==='codex','engine saved while models cannot be listed');
  await until(()=>browser.evaluate("document.querySelector('[data-testid=primary-engine]').innerText.includes('Couldn’t list models')"),'failed model list says so');
  await browser.evaluate('window.__engineFailModels=false');

  // 6. An engine that isn't installed: still saved, and the menu and header
  //    say the fallback answers. Readiness is per machine, so the catalog the
  //    window reads reports Claude Code as not detected.
  await browser.evaluate(`(()=>{const original=window.fetch.bind(window);window.fetch=async(input,options)=>{const path=new URL(typeof input==='string'?input:input.url,location.origin).pathname;const response=await original(input,options);if(path!=='/api/harnesses')return response;const body=await response.json();for(const row of body.data?.harnesses||[])if(row.id==='claude')Object.assign(row,{status:'not-detected',detail:'Claude Code was not found on this computer.'});return new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});};})()`);
  await browser.click('Re-check');
  await until(()=>browser.evaluate("[...document.querySelectorAll('[data-testid=primary-engine] button')].some(b=>b.innerText.trim()==='Re-check'&&!b.disabled)"),'readiness re-read');
  await pickWithKeyboard("document.querySelector('#chat-harness')",'Claude Code');
  await until(async()=>(await saved()).harness?.id==='claude','an engine that is not installed can still be chosen');
  await until(()=>browser.evaluate("document.querySelector('[data-testid=primary-engine]').innerText.includes('Until Claude Code is ready, the fallbacks below answer')"),'the menu says the fallbacks answer until it is ready');
  await until(()=>browser.evaluate("document.querySelector('[data-testid=chat-engine-label]').textContent.includes('fallback')"),'the header names the fallback answering');
  await browser.screenshot(artifact+'/not-installed.png');

  // 6b. Autohand Code with no fallbacks: the chosen model reaches the turn.
  //     It used to be saved and then ignored, because only a fallback chain
  //     turned the engine's own model into a route.
  await browser.navigate(bridge.origin+'/conversations/new?member='+plain.id);
  await until(()=>browser.evaluate("Boolean(document.querySelector('textarea[placeholder=\"Talk to Plain Member...\"]'))"),'plain member chat',60000);
  await openMenu();
  await until(()=>browser.evaluate(`${combo('Model')}?.disabled===false`),'Autohand models loaded');
  await browser.evaluate(`${combo('Model')}.click()`);await pickOption('Fixture Fantail');
  await until(async()=>(await saved(plain.id)).harness?.model==='fixture-fantail','Autohand model saved');
  await until(()=>browser.evaluate("document.querySelector('[data-testid=chat-model-label]').textContent.includes('fixture-fantail')"),'header shows the chosen Autohand model');
  await closeMenu();turn=await send('Plain Member','Autohand with its own model.','autohand');
  assert.ok([turn.model,turn.configModel].includes('fixture-fantail'),'the turn runs the chosen Autohand model with no fallbacks: '+JSON.stringify({model:turn.model,configModel:turn.configModel}));
  // 6c. Model Security is a deliberate hold: no picker, and it says why.
  await browser.navigate(bridge.origin+'/conversations/new?member='+secured.id);
  await until(()=>browser.evaluate("Boolean(document.querySelector('textarea[placeholder=\"Talk to Secured Member...\"]'))"),'secured member chat',60000);
  await openMenu();
  await until(()=>browser.evaluate("document.querySelector('[data-testid=primary-engine]').innerText.includes('Model Security holds Secured Member to Autohand AI, fixture-moa')"),'the hold is explained');
  assert.ok(!(await browser.evaluate(`Boolean(${combo('Model')})`)),'a held model has no picker');
  await closeMenu();
  await browser.navigate(bridge.origin+'/conversations/new?member='+member.id);
  await until(()=>browser.evaluate("Boolean(document.querySelector('textarea[placeholder=\"Talk to Chief of Staff...\"]'))"),'back to the Chief of Staff',60000);
  await openMenu();

  // 6d. Every fallback row's model changes from this menu with the mouse,
  //     and a failed model list never locks the picker (ADR-0355). The
  //     owner's case: rows for Harbour (signed out) and Ferry (too old) were
  //     greyed out on "Engine default" with no reason.
  await closeMenu();
  const bin=name=>join(bridge.directory,'bin',name);
  const rows={...plain,id:'asq_rows_popover',name:'Rows Member',modelRouting:{version:1,fallbacks:[{harness:{id:'codex',model:'codex-recovery'}},{harness:{id:'claude'}},{harness:{id:'acp:harbour',executablePath:bin('acp-signed-out')}},{harness:{id:'acp:ferry',executablePath:bin('acp-too-old')}}]}};
  await bridge.api('/api/members/'+rows.id+'/channel-access','PUT',{agent:rows,profile:''});
  await browser.navigate(bridge.origin+'/conversations/new?member='+rows.id);
  await openMenu();
  const mouse=async(expression,label)=>{
    await until(()=>browser.evaluate(`Boolean(${expression})&&!${expression}.disabled`),label);
    await browser.evaluate(`${expression}.scrollIntoView({block:'center'})`);await pause(250);
    const [x,y,hit]=JSON.parse(await browser.evaluate(`JSON.stringify((()=>{const e=${expression},r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return [x,y,e.contains(document.elementFromPoint(x,y))];})())`));
    assert.ok(hit,`${label}: something covers it`);
    for(const type of ['mouseMoved','mousePressed','mouseReleased'])await browser.send('Input.dispatchMouseEvent',{type,x,y,button:type==='mouseMoved'?'none':'left',clickCount:type==='mouseMoved'?0:1});
  };
  const mouseOption=text=>mouse(`[...document.querySelectorAll('[role=option]')].find(o=>o.textContent.startsWith(${JSON.stringify(text)}))`,'option '+text);
  const rowModel=index=>until(async()=>(await saved(rows.id)).modelRouting.fallbacks[index].harness.model,'row '+(index+1)+' model');
  await mouse(combo('Fallback 1 model'),'row 1 model');await mouseOption('Codex Second');
  await until(async()=>(await saved(rows.id)).modelRouting.fallbacks[0].harness.model==='codex-second','row 1 changed with the mouse');
  await mouse(combo('Fallback 2 model'),'row 2 model');await mouseOption('Claude Fixture');
  assert.equal(await rowModel(1),'claude-fixture');
  const rowText=index=>browser.evaluate(`document.querySelector('[data-slot=popover-content] [data-fallback-row="${index}"]').innerText`);
  await until(async()=>/Sign in with harbour login/.test(await rowText(2)),'a signed-out engine says how to see its models');
  await until(async()=>/Try updating it/.test(await rowText(3)),'an engine too old to start says so');
  for(const [index,id] of [[2,'harbour-own'],[3,'ferry-own']]){
    await mouse(combo(`Fallback ${index+1} model`),`row ${index+1} model`);await mouseOption('Custom model ID');
    await until(()=>browser.evaluate(`document.activeElement?.matches('[data-fallback-row="${index}"] input')`),'custom ID field has focus');
    await browser.send('Input.insertText',{text:id});await key('Enter','Enter',13);
    assert.equal(await rowModel(index),id);
    await until(()=>browser.evaluate(`!document.querySelector('[data-fallback-row="${index}"] input')&&${combo(`Fallback ${index+1} model`)}.innerText.includes(${JSON.stringify(id)})`),'the saved ID shows in the picker and the field closes');
  }
  assert.deepEqual((await saved(rows.id)).modelRouting.fallbacks.map(row=>row.harness.model),['codex-second','claude-fixture','harbour-own','ferry-own'],'each row keeps its own choice');
  // Even spacing: every row starts and ends on the same edges, and the gaps
  // between rows match.
  const layout=JSON.parse(await browser.evaluate(`JSON.stringify([...document.querySelectorAll('[data-slot=popover-content] [data-fallback-row]')].map(li=>{const e=li.querySelector('[role=combobox]').getBoundingClientRect(),m=li.querySelectorAll('[role=combobox]')[1].getBoundingClientRect(),o=li.querySelector('[aria-label$=options]').getBoundingClientRect(),r=li.getBoundingClientRect(),last=[...li.querySelectorAll('[role=combobox]')].at(-1).getBoundingClientRect();return {left:[e.left,m.left],right:[o.right,last.right,r.right],heights:[e.height,m.height],top:r.top,bottom:r.bottom};}))`));
  const same=values=>Math.max(...values)-Math.min(...values)<1;
  assert.ok(same(layout.flatMap(row=>row.left)),'left edges line up: '+JSON.stringify(layout));
  assert.ok(same(layout.flatMap(row=>row.right)),'right edges line up: '+JSON.stringify(layout));
  assert.ok(same(layout.flatMap(row=>row.heights)),'controls are one height: '+JSON.stringify(layout));
  assert.ok(same(layout.slice(1).map((row,i)=>row.top-layout[i].bottom)),'gaps between rows match: '+JSON.stringify(layout));
  await pause(300);await browser.screenshot(artifact+'/fallback-rows.png');
  await browser.evaluate("document.documentElement.classList.add('dark')");await pause(300);await browser.screenshot(artifact+'/fallback-rows-dark.png');await browser.evaluate("document.documentElement.classList.remove('dark')");
  await browser.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});await pause(700);await browser.screenshot(artifact+'/fallback-rows-narrow.png');
  await browser.send('Emulation.clearDeviceMetricsOverride');await pause(300);
  await closeMenu();
  await browser.navigate(bridge.origin+'/conversations/new?member='+member.id);
  await until(()=>browser.evaluate("Boolean(document.querySelector('textarea[placeholder=\"Talk to Chief of Staff...\"]'))"),'back to the Chief of Staff',60000);
  await openMenu();

  // 7. Narrow width: the menu fits, nothing scrolls sideways, controls reachable.
  await key('Escape','Escape',27);
  await browser.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await pause(500);
  await openMenu();
  await pause(700);
  const fit=JSON.parse(await browser.evaluate(`JSON.stringify((()=>{const p=document.querySelector('[data-slot=popover-content]');const r=p.getBoundingClientRect();const m=${combo('Model')}.getBoundingClientRect();const t=document.querySelector('[data-testid=chat-engine-label]').getBoundingClientRect();return {trigger:[t.left,t.right,t.top],left:r.left,right:r.right,vw:innerWidth,scroll:p.scrollWidth-p.clientWidth,model:[m.left,m.right]};})())`));
  assert.ok(fit.left>=15&&fit.vw-fit.right>=15,`menu inside the viewport with the 16px gutter: ${JSON.stringify(fit)}`);
  assert.ok(fit.scroll<=1,`no sideways scroll: ${JSON.stringify(fit)}`);
  const chip=JSON.parse(await browser.evaluate("JSON.stringify((()=>{const c=document.querySelector('[data-testid=chat-engine-label]').getBoundingClientRect();const a=document.querySelector('.chat-header-actions').getBoundingClientRect();return {chipRight:c.right,actionsLeft:a.left};})())"));
  assert.ok(chip.chipRight<=chip.actionsLeft,`the engine chip does not run under the header actions: ${JSON.stringify(chip)}`);
  assert.ok(fit.model[0]>=fit.left&&fit.model[1]<=fit.right,`model picker inside the menu: ${JSON.stringify(fit)}`);
  await pause(600);await browser.screenshot(artifact+'/engine-menu-narrow.png');
  await browser.send('Emulation.clearDeviceMetricsOverride');
  await key('Escape','Escape',27);
  await pause(300);
  await openMenu();
  await pause(800);await browser.screenshot(artifact+'/engine-menu.png');
  assert.deepEqual(browser.errors,[]);
  console.log(`PASS engine menu: primary engine by keyboard, model and effort from the engine's list, saved at once on the revisioned profile, no model carried across engines, fallback swap, turns run the chosen model and effort, Autohand model without fallbacks, Model Security hold, Saving…, refused stale save with the bridge's message and a working Retry, failing model list, Claude Code not installed, 390px width.`);
}catch(error){
  if(browser){await browser.screenshot(artifact+'/failure.png').catch(()=>{});console.error(await browser.evaluate("document.querySelector('[data-slot=popover-content]')?.innerText||document.body.innerText.slice(0,1500)").catch(()=>''));}
  console.error(bridge.logs.slice(-1500));throw error;
}finally{await browser?.close();await bridge.close();}
