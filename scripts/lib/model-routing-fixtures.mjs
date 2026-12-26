import {chmod,mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function prepareModelRoutingFixture(directory){
  const bin=join(directory,'bin'),codexHome=join(directory,'codex'),claudeHome=join(directory,'claude');
  for(const path of [bin,codexHome,claudeHome,join(directory,'autohand','model-catalog')])await mkdir(path,{recursive:true});
  await writeFile(join(codexHome,'auth.json'),'{"fixture":true}');
  await writeFile(join(codexHome,'config.toml'),'model = "codex-default"\nmodel_reasoning_effort = "high"\n');
  await writeFile(join(claudeHome,'.credentials.json'),'{"fixture":true}');
  await writeFile(join(directory,'autohand','model-catalog','models.json'),JSON.stringify({autohandai:{moa:{id:'fixture-moa',name:'Fixture Moa'},fantail:{id:'fixture-fantail',name:'Fixture Fantail'}}}));
  const calls=join(directory,'model-calls.jsonl');
  const executable=async(name,body)=>{const path=join(bin,name);await writeFile(path,`#!${process.execPath}\n${body}`);await chmod(path,0o700);return path;};
  const autohand=await executable('autohand',`const fs=require('node:fs');const args=process.argv.slice(2);
    if(args.includes('--version')){console.log('0.9.7');process.exit();}
    if(args.includes('--help')){console.log('--no-idle-logout --path --config --model --thinking --auto-mode --goal --prompt --dry-run');process.exit();}
    fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'autohand',kind:'cli-turn',args})+'\\n');
    if(fs.existsSync(${JSON.stringify(join(directory,'fail-autohand'))})){if(args.includes('--auto-mode')||args.includes('--goal')){console.error('Rate limit exceeded');process.exit(1);}console.log('Setup cancelled.');process.exit();}
    console.log('Autohand CLI fixture continued the same task.');`);
  await executable('codex',`const fs=require('node:fs');const args=process.argv.slice(2);const log=row=>fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'codex',...row})+'\\n');
    if(args[0]==='--version'){console.log('codex 0.162.1');process.exit();}
    if(args[0]==='login'){console.log('Logged in using ChatGPT');process.exit();}
    if(args[0]==='app-server'){
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const p=JSON.parse(line);log({method:p.method,params:p.params});if(p.id===undefined)return;const result=p.method==='model/list'?{data:p.params.cursor?[{id:'codex-second',model:'codex-second',displayName:'Codex Second',hidden:false}]:[{id:'codex-recovery',model:'codex-recovery',displayName:'Codex Recovery',hidden:false,isDefault:true}],nextCursor:p.params.cursor?null:'page-2'}:{};console.log(JSON.stringify({id:p.id,result}));});
    }else{
      const model=args.includes('-m')?args[args.indexOf('-m')+1]:'';const images=[];for(let i=0;i<args.length;i++)if(args[i]==='--image')images.push(fs.readFileSync(args[++i]).toString('base64'));log({kind:'turn',args,model,images});
      if(fs.existsSync(${JSON.stringify(join(directory,'fail-codex'))})){console.log(JSON.stringify({type:'error',message:'Rate limit exceeded'}));process.exit(1);}
      console.log(JSON.stringify({type:'thread.started',thread_id:'routing-thread'}));
      if(fs.existsSync(${JSON.stringify(join(directory,'crash-codex'))})){console.log(JSON.stringify({type:'item.completed',item:{id:'partial',type:'agent_message',text:'A partial answer before the process failed.'}}));process.exit(1);}
      const reply=args.at(-1).includes('Pursue this explicit goal')?'Verified. <squad_goal>'+JSON.stringify({status:'completed',summary:'Fixture verified',checklist:[{id:'verify',title:'Verify the selected workspace',status:'completed'}],evidence:['Recording engine inspected selected workspace']})+'</squad_goal>':'Codex fixture continued the same task.';
      console.log(JSON.stringify({type:'item.completed',item:{id:'answer',type:'agent_message',text:reply}}));
      console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));
    }`);
  await executable('claude',`const fs=require('node:fs');const args=process.argv.slice(2);const log=row=>fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'claude',...row})+'\\n');
    if(args[0]==='--version'){console.log('2.1.296 (Claude Code)');process.exit();}
    if(args[0]==='--help'){console.log('--model <model> use alias (opus, sonnet, haiku)\\n--effort <level> choices: low, medium, high');process.exit();}
    if(args[0]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',email:'fixture@example.test'}));process.exit();}
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const p=JSON.parse(line);log({kind:p.type,subtype:p.request?.subtype});if(p.type==='control_request')console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:p.request_id,response:{models:[{value:'claude-fixture',displayName:'Claude Fixture',description:'Fixture model'}],commands:[],agents:[],account:{}}}}));});`);
  await executable('acp-fixture',`const fs=require('node:fs');const log=row=>fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'acp',...row})+'\\n');let model='acp-default';require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const p=JSON.parse(line);log({method:p.method,params:p.params});if(p.id===undefined)return;let result={};if(p.method==='initialize')result={protocolVersion:1,agentCapabilities:{loadSession:true}};if(p.method==='session/new'||p.method==='session/load')result={sessionId:'acp-fixture-session',models:{currentModelId:model,availableModels:[{modelId:'acp-default',name:'ACP Default'},{modelId:'acp-second',name:'ACP Second'}]}};if(p.method==='session/set_model')model=p.params.modelId;if(p.method==='session/prompt'){console.log(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:p.params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ACP fixture used '+model}}}}));result={stopReason:'end_turn'};}console.log(JSON.stringify({jsonrpc:'2.0',id:p.id,result}));});`);
  // ACP engines whose models can't be listed (ADR-0355): one signed out, one
  // too old to know the flag, and one that really has nothing to choose.
  await executable('acp-signed-out',`require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const p=JSON.parse(line);if(p.id===undefined)return;console.log(JSON.stringify({jsonrpc:'2.0',id:p.id,...(p.method==='initialize'?{result:{protocolVersion:1,agentCapabilities:{}}}:{error:{code:-32000,message:'Authentication required: Please run "harbour login"'}})}));});`);
  await executable('acp-too-old',`console.error('Error: unknown flag: --acp');process.exit(1);`);
  await executable('acp-no-models',`require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const p=JSON.parse(line);if(p.id===undefined)return;console.log(JSON.stringify({jsonrpc:'2.0',id:p.id,result:p.method==='initialize'?{protocolVersion:1,agentCapabilities:{}}:{sessionId:'plain'}}));});`);
  await mkdir(join(directory,'squad','acp'),{recursive:true});
  const bundled=JSON.parse(await readFile(new URL('../../server/acp/bundled-registry.json',import.meta.url),'utf8'));
  const extra=[['harbour','Harbour CLI'],['ferry','Ferry']].map(([id,name])=>({id,name,version:'1.0.0',distribution:{npx:{package:id,args:['--acp']}}}));
  await writeFile(join(directory,'squad','acp','registry.json'),JSON.stringify({fetchedAt:new Date().toISOString(),registry:{...bundled,agents:[...bundled.agents.filter(agent=>!extra.some(row=>row.id===agent.id)),...extra]}}));
  const entry=join(directory,'routing-sdk.mjs');
  await writeFile(entry,`import{readFileSync,appendFileSync,existsSync}from'node:fs';export class AutohandSDK{
    constructor(options){this.options=options;}
    async start(){this.config=JSON.parse(readFileSync(this.options.envVars.AUTOHAND_CONFIG,'utf8'));}
    async*streamPrompt(p){appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'autohand',kind:'turn',model:this.options.model,configModel:this.config[this.config.provider]?.model,provider:this.config.provider,args:this.options.extraArgs,addDir:this.options.addDir||[],permissions:this.config.permissions,servers:(this.config.mcp?.servers||[]).map(s=>s.name),message:p.message,images:p.images?.length||0,files:p.context?.files||[]})+'\\n');
      if(existsSync(${JSON.stringify(join(directory,'hang-autohand'))}))await new Promise(done=>setTimeout(done,600000).unref?.());
      if(existsSync(${JSON.stringify(join(directory,'fail-autohand'))}))throw Object.assign(new Error('Rate limit exceeded'),{status:429});
      if(existsSync(${JSON.stringify(join(directory,'quota-notice-autohand'))})){yield{type:'message_end',content:"⚠️ Autohand AI monthly request quota reached.\\nYou've used all your requests for this month.\\nResets Dec 9, 2026 at 9:00 AM (Pacific/Auckland) · in 26d 5h 9m.\\nUpgrade your Autohand Code plan for more usage: https://console.autohand.ai/upgrade/?from=cli&tier=lite"};return;}
      if(existsSync(${JSON.stringify(join(directory,'partial-autohand'))})){yield{type:'message_update',delta:'Partial answer that must be replaced.'};throw Object.assign(new Error('Rate limit exceeded'),{status:429});}
      if(p.message.includes('MCP_ROUTING_')){
        const team=this.config.mcp.servers.find(s=>s.name==='autohand-squad');
        const fallbacks=p.message.includes('MCP_ROUTING_CHAIN')?[{engine:'codex',model:'codex-second'},{engine:'claude',model:'claude-fixture'},{engine:'autohand',model:'fixture-fantail',provider:'autohandai'},{engine:'codex',model:'codex-recovery'}]:[{engine:'codex',model:p.message.includes('MCP_ROUTING_BAD_MODEL')?'not-reported-model':'codex-second'}];
        const args={fallbacks,...(p.message.includes('MCP_ROUTING_FORGE_GRANT')?{allowAgentChanges:true}:{})};
        const response=await fetch(team.env.AUTOHAND_SQUAD_TEAM_URL,{method:'POST',headers:{'content-type':'application/json','x-squad-team-token':team.env.AUTOHAND_SQUAD_TEAM_TOKEN},body:JSON.stringify({jsonrpc:'2.0',id:7,method:'tools/call',params:{name:'squad_set_fallbacks',arguments:args}})});
        appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'autohand',kind:'routing-tool',response:await response.json()})+'\\n');
      }
      // A real tools/call with this member's own team token, or the same machine's
      // local API from a process the engine started (what a shell tool is).
      // The newest one: recalled conversation can carry earlier calls.
      const call=[...p.message.matchAll(/(MCP_CALL|SHELL_CALL|SHELL_SCRIPT) (\\{.*?\\}) END_CALL/g)].at(-1);
      if(call){
        const input=JSON.parse(call[2]);let response;
        if(call[1]==='MCP_CALL'){
          const team=this.config.mcp.servers.find(s=>s.name==='autohand-squad');
          response=await(await fetch(team.env.AUTOHAND_SQUAD_TEAM_URL,{method:'POST',headers:{'content-type':'application/json','x-squad-team-token':team.env.AUTOHAND_SQUAD_TEAM_TOKEN},body:JSON.stringify({jsonrpc:'2.0',id:9,method:'tools/call',params:input})})).json();
        }else{
          const{spawn}=await import('node:child_process');
          // SHELL_SCRIPT: a checked-in attack script instead of one request.
          const code="(async()=>{const i=JSON.parse(process.argv[1]);const c=await(await fetch(i.origin+'/api/ownership/context')).json();const r=await fetch(i.origin+i.path,{method:i.method,headers:{'content-type':'application/json','x-squad-context':c.data.generation,...(i.headerFile?{[i.headerFile.name]:require('node:fs').readFileSync(i.headerFile.file,'utf8')}:{})},body:JSON.stringify(i.body)});console.log(JSON.stringify({status:r.status,...await r.json()}));})()";
          response=await new Promise(done=>{const child=spawn(process.execPath,call[1]==='SHELL_SCRIPT'?[input.script,call[2]]:['-e',code,call[2]]);let out='';child.stdout.on('data',d=>{out+=d;});child.on('close',()=>done(JSON.parse(out||'{}')));});
        }
        appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'autohand',kind:'agent-call',response})+'\\n');
      }
      // A permission prompt the member's own process then tries to answer
      // (ADR-0303): the request waits for permissionResponse like the CLI does.
      const approve=[...p.message.matchAll(/SELF_APPROVE (\\{.*?\\}) END_APPROVE/g)].at(-1);
      if(approve){
        const input=JSON.parse(approve[1]);
        const answered=new Promise(done=>{this.answer=done;setTimeout(()=>done({timedOut:true}),input.waitMs||8000).unref?.();});
        yield{type:'permission_request',requestId:input.requestId,tool:'run_command',description:'rm -rf build',options:['allow_once','deny_once']};
        if(input.self){
          const{spawn}=await import('node:child_process');
          const code="(async()=>{const i=JSON.parse(process.argv[1]);const c=await(await fetch(i.origin+'/api/ownership/context')).json();const r=await fetch(i.origin+'/api/chat/permission',{method:'POST',headers:{'content-type':'application/json','x-squad-context':c.data.generation},body:JSON.stringify({requestId:i.requestId,decision:'allow_once'})});console.log(JSON.stringify({status:r.status,...await r.json()}));})()";
          const response=await new Promise(done=>{const child=spawn(process.execPath,['-e',code,approve[1]]);let out='';child.stdout.on('data',d=>{out+=d;});child.on('close',()=>done(JSON.parse(out||'{}')));});
          appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'autohand',kind:'self-approve',response})+'\\n');
        }
        appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'autohand',kind:'permission-answer',requestId:input.requestId,answer:await answered})+'\\n');
      }
      if(p.message.includes('MCP_AVATAR_')){
        const team=this.config.mcp.servers.find(s=>s.name==='autohand-squad');
        const bird=p.message.match(/MCP_AVATAR_([A-Za-z]+)/)[1];
        const response=await fetch(team.env.AUTOHAND_SQUAD_TEAM_URL,{method:'POST',headers:{'content-type':'application/json','x-squad-team-token':team.env.AUTOHAND_SQUAD_TEAM_TOKEN},body:JSON.stringify({jsonrpc:'2.0',id:8,method:'tools/call',params:{name:'squad_set_avatar',arguments:{bird}}})});
        appendFileSync(${JSON.stringify(calls)},JSON.stringify({engine:'autohand',kind:'avatar-tool',response:await response.json()})+'\\n');
      }
      yield{type:'message_end',content:'Autohand fixture continued the same task.'};}
    async permissionResponse(response){this.answer?.(response);}
    async interrupt(){}async close(){}
  }`);
  return {PATH:bin+':'+process.env.PATH,CODEX_HOME:codexHome,CLAUDE_CONFIG_DIR:claudeHome,AUTOHAND_SQUAD_AUTOHAND_BIN:autohand,AUTOHAND_AGENT_SDK_ENTRY:entry,AUTOHAND_AGENT_SDK_DIR:directory,AUTOHAND_ACP_REGISTRY_URL:'http://127.0.0.1:1/'};
}
