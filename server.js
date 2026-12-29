import express from 'express';
import pg from 'pg';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { Pool } = pg;
const app = express();
const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 8080);
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const db = new Pool({ connectionString: url, max: 10 });
const statuses = ['planned','doing','testing','done'];
const statusNames = {planned:'Suunnitteilla',doing:'Työn alla',testing:'Testauksessa',done:'Valmiit'};
const bugStatusNames = {planned:'Ilmoitettu',doing:'Korjauksessa',testing:'Testauksessa',done:'Korjattu'};
const priorities = ['low','normal','high','urgent'];
const cookieName = 'pp_board_session';
const sessionDays = 14;
const discordEnabled = Boolean(process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET);
const discordRedirect = process.env.DISCORD_REDIRECT_URI || 'https://ppkoyhientrello-production.up.railway.app/auth/discord/callback';
const oauthCookie = 'pp_discord_state';
const secureCookie = process.env.NODE_ENV==='production';
const bugReportKey=process.env.BUG_REPORT_API_KEY||'';
const boardPublicUrl='https://ppkoyhientrello-production.up.railway.app/';
function parseActivityWebhook(raw){
  if(!raw)return null;
  try{
    const target=new URL(raw.trim());
    if(target.protocol!=='https:'||target.hostname!=='discord.com'||target.port||target.username||target.password||target.search||target.hash||!/^\/api\/(?:v\d+\/)?webhooks\/\d{17,20}\/[A-Za-z0-9._-]+$/.test(target.pathname))throw new Error('Invalid webhook');
    target.searchParams.set('wait','true');
    return target.toString();
  }catch{console.warn('DISCORD_ACTIVITY_WEBHOOK_URL is not a valid Discord webhook URL. Notifications are disabled.');return null;}
}
const activityWebhook=parseActivityWebhook(process.env.DISCORD_ACTIVITY_WEBHOOK_URL);

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + scryptSync(password, salt, 64).toString('hex');
}
function verifyPassword(password, hash) {
  try {
    const [salt, digest] = hash.split(':');
    const actual = scryptSync(password, salt, 64);
    const expected = Buffer.from(digest, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch { return false; }
}
const digestToken = token => createHash('sha256').update(token).digest('hex');
const usernameValid = value => /^[a-zA-Z0-9._-]{2,32}$/.test(value);
const validPassword = value => typeof value === 'string' && value.length >= 12 && value.length <= 256;
const text = (value, max = 500) => typeof value === 'string' ? value.trim().slice(0,max) : '';
const idValid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const httpError = (status,message) => Object.assign(new Error(message), { status });
const wrap = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);

async function initialize() {
  await db.query(
    'CREATE TABLE IF NOT EXISTS users (id uuid PRIMARY KEY, username text UNIQUE NOT NULL, password_hash text NOT NULL, role text NOT NULL CHECK (role IN (\'admin\',\'member\')), active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());' +
    'CREATE TABLE IF NOT EXISTS sessions (token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS tasks (id uuid PRIMARY KEY, title text NOT NULL, description text NOT NULL DEFAULT \'\', status text NOT NULL CHECK (status IN (\'planned\',\'doing\',\'testing\',\'done\')), priority text NOT NULL CHECK (priority IN (\'low\',\'normal\',\'high\',\'urgent\')), assignee_id uuid REFERENCES users(id), due_date date, created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), archived_at timestamptz);' +
    'ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT \'task\' CHECK (kind IN (\'task\',\'bug\'));' +
    'CREATE TABLE IF NOT EXISTS activity (id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES users(id), task_id uuid REFERENCES tasks(id), action text NOT NULL, details text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());' +
    'CREATE TABLE IF NOT EXISTS comments (id uuid PRIMARY KEY, task_id uuid NOT NULL REFERENCES tasks(id), author_id uuid NOT NULL REFERENCES users(id), body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());' +
    'CREATE TABLE IF NOT EXISTS release_notes (id uuid PRIMARY KEY, resource text NOT NULL, details text NOT NULL, version text NOT NULL DEFAULT \'\', published_on date NOT NULL, author_id uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());' +
    'CREATE INDEX IF NOT EXISTS release_notes_date_idx ON release_notes(published_on DESC, created_at DESC);' +
    'CREATE INDEX IF NOT EXISTS activity_created_idx ON activity(created_at DESC); CREATE INDEX IF NOT EXISTS comments_task_idx ON comments(task_id, created_at); CREATE INDEX IF NOT EXISTS sessions_exp_idx ON sessions(expires_at);'
  );
  await db.query(`
    CREATE TABLE IF NOT EXISTS discord_activity_outbox (
      id uuid PRIMARY KEY,
      payload jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      attempts integer NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS discord_activity_outbox_due ON discord_activity_outbox(next_attempt_at,created_at);
    DELETE FROM discord_activity_outbox WHERE payload->'embeds'->0->>'title' IN ('Uusi bugiraportti','Bugia päivitetty','Bugi arkistoitu','Bugi palautettu','Bugi poistettu');
    ALTER TABLE users ADD COLUMN IF NOT EXISTS integration_actor boolean NOT NULL DEFAULT false;
    CREATE UNIQUE INDEX IF NOT EXISTS users_integration_actor_unique ON users(integration_actor) WHERE integration_actor=true;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_discord_channel_id text;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_discord_guild_id text;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_discord_message_id text;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_reporter text;
    ALTER TABLE tasks ADD COLUMN IF NOT EXISTS source_reported_at timestamptz;
    CREATE UNIQUE INDEX IF NOT EXISTS tasks_discord_channel_unique ON tasks(source_discord_channel_id) WHERE source_discord_channel_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS discord_bug_imports (channel_id text PRIMARY KEY, task_id uuid NOT NULL);
    INSERT INTO discord_bug_imports(channel_id,task_id)
      SELECT source_discord_channel_id,id FROM tasks WHERE source_discord_channel_id IS NOT NULL
      ON CONFLICT(channel_id) DO NOTHING;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_id text;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_username text;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_name text;
    CREATE UNIQUE INDEX IF NOT EXISTS users_discord_id_unique ON users(discord_id) WHERE discord_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS discord_requests (
      discord_id text PRIMARY KEY, discord_username text NOT NULL, discord_name text NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','denied','approved')),
      requested_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz, decided_by uuid REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS discord_oauth_states (
      state_hash text PRIMARY KEY, mode text NOT NULL CHECK(mode IN ('login','link')),
      user_id uuid REFERENCES users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL
    );
  `);
  const { rows } = await db.query('SELECT count(*)::int AS n FROM users');
  if (rows[0].n === 0) {
    const username = (process.env.ADMIN_USERNAME || 'fr0sti').trim().toLowerCase();
    const password = process.env.ADMIN_PASSWORD;
    if (!usernameValid(username) || !validPassword(password)) throw new Error('Set ADMIN_USERNAME and a minimum 12-character ADMIN_PASSWORD for initial setup');
    await db.query('INSERT INTO users (id,username,password_hash,role) VALUES ($1,$2,$3,\'admin\') ON CONFLICT (username) DO NOTHING',[randomUUID(),username,hashPassword(password)]);
  }
  await db.query('DELETE FROM sessions WHERE expires_at < now()');
}
async function transaction(fn) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
async function log(client, actor, action, details, taskId = null) {
  await client.query('INSERT INTO activity (id,actor_id,task_id,action,details) VALUES ($1,$2,$3,$4,$5)',[randomUUID(),actor,taskId,action,details]);
}
// An outbox keeps Discord outages from blocking user actions. Only intended assignees can be pinged.
const discordDisplay=value=>String(value??'').replace(/([\\\x60*_~|>\[\]()])/g,'\\$1').replace(/@/g,'@\u200b').slice(0,512);
function taskDiscordPayload({task,actor,event,changes='',ping=false}){
  const isBug=task.kind==='bug';
  const labels={created:isBug?'Uusi bugiraportti':'Uusi tehtävä',updated:isBug?'Bugia päivitetty':'Tehtävää päivitetty',archived:isBug?'Bugi arkistoitu':'Tehtävä arkistoitu',restored:isBug?'Bugi palautettu':'Tehtävä palautettu',deleted:isBug?'Bugi poistettu':'Tehtävä poistettu'};
  const colors={created:0x57f287,updated:0x5865f2,archived:0x747f8d,restored:0x57f287,deleted:0xed4245};
  const assignee=task.assignee_name?discordDisplay(task.assignee_name):'Ei osoitettu';
  const mention=ping&&task.assignee_active&&discordIdValid(task.assignee_discord_id)?task.assignee_discord_id:null;
  const fields=[
    {name:'Tekijä',value:discordDisplay(actor)||'Työtaulu',inline:true},
    {name:'Vastuuhenkilö',value:assignee,inline:true},
    {name:'Tila',value:(isBug?bugStatusNames:statusNames)[task.status]||'—',inline:true}
  ];
  if(changes)fields.push({name:'Muutos',value:discordDisplay(changes),inline:false});
  return {
    username:'PP Työtaulu',
    ...(mention?{content:'<@'+mention+'>'}:{}),
    allowed_mentions:{parse:[],users:mention?[mention]:[]},
    embeds:[{title:labels[event],description:'**'+discordDisplay(task.title)+'**',color:colors[event],url:boardPublicUrl,fields,footer:{text:'Köyhien Trello'},timestamp:new Date().toISOString()}]
  };
}
async function enqueueDiscordTask(client,actorId,taskId,event,changes='',ping=false){
  if(!activityWebhook)return;
  const result=await client.query(
    'SELECT t.title,t.kind,t.status,COALESCE(u.discord_name,u.username) AS assignee_name,u.discord_id AS assignee_discord_id,u.active AS assignee_active,CASE WHEN actor.integration_actor THEN \'Discord\' ELSE actor.username END AS actor_name FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id JOIN users actor ON actor.id=$2 WHERE t.id=$1',
    [taskId,actorId]
  );
  const task=result.rows[0];
  if(!task||task.kind!=='task')return;
  const payload=taskDiscordPayload({task,actor:task.actor_name,event,changes,ping});
  await client.query('INSERT INTO discord_activity_outbox(id,payload) VALUES($1,$2::jsonb)',[randomUUID(),JSON.stringify(payload)]);
}
let discordOutboxBusy=false;
async function drainDiscordOutbox(){
  if(!activityWebhook||discordOutboxBusy)return;
  discordOutboxBusy=true;
  try{
    for(let i=0;i<8;i++){
      const outcome=await transaction(async(client)=>{
        const result=await client.query('SELECT id,payload,attempts FROM discord_activity_outbox WHERE next_attempt_at<=now() ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED');
        const row=result.rows[0];
        if(!row)return 'empty';
        let delay=Math.min(900,5*2**Math.min(row.attempts,8)),reason='network';
        try{
          const response=await fetch(activityWebhook,{
            method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
            body:JSON.stringify(row.payload),signal:AbortSignal.timeout(10000)
          });
          if(response.ok){
            await client.query('DELETE FROM discord_activity_outbox WHERE id=$1',[row.id]);
            return 'sent';
          }
          reason=String(response.status);
          if(response.status===429){
            const retry=Number(response.headers.get('Retry-After'));
            if(Number.isFinite(retry)&&retry>0)delay=Math.max(2,Math.ceil(retry)+1);
          }else if(response.status>=400&&response.status<500){
            delay=900;
          }
        }catch(error){reason=error.name||'network';}
        await client.query("UPDATE discord_activity_outbox SET attempts=attempts+1,next_attempt_at=now()+($2::int * interval '1 second') WHERE id=$1",[row.id,delay]);
        console.warn('Discord activity notification pending:',reason);
        return 'retry';
      });
      if(outcome!=='sent')break;
    }
  }catch(error){console.warn('Discord activity outbox error:',error.code||error.name);}
  finally{discordOutboxBusy=false;}
}
function sessionToken(req) {
  const part = (req.headers.cookie || '').split(';').map(v=>v.trim()).find(v=>v.startsWith(cookieName+'='));
  const value = part?.slice(cookieName.length+1) || '';
  return /^[a-f0-9]{64}$/.test(value) ? value : null;
}
async function getSessionUser(req) {
  const token=sessionToken(req);
  if(!token)return null;
  const q=await db.query('SELECT u.id,u.username,u.role,u.discord_id,u.discord_username,u.discord_name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active=true',[digestToken(token)]);
  const user=q.rows[0];
  return user&&(!discordEnabled||user.role==='admin'||user.discord_id)?user:null;
}
async function auth(req,res,next) {
  req.user=await getSessionUser(req);
  if(!req.user)return res.status(401).json({error:'Kirjaudu sisään.'});
  next();
}
async function issueSession(req,res,userId) {
  const token=randomBytes(32).toString('hex');
  const previous=sessionToken(req);
  if(previous)await db.query('DELETE FROM sessions WHERE token_hash=$1',[digestToken(previous)]);
  await db.query("INSERT INTO sessions (token_hash,user_id,expires_at) VALUES ($1,$2,now()+($3::int * interval '1 day'))",[digestToken(token),userId,sessionDays]);
  res.cookie(cookieName,token,{httpOnly:true,secure:secureCookie,sameSite:'lax',path:'/',maxAge:sessionDays*86400000});
}
function admin(req,res,next) {
  if(req.user.role!=='admin') return res.status(403).json({error:'Vain ylläpitäjälle.'});
  next();
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req,res,next)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  // Same-origin requests only for browser state changes.
  if (req.path.startsWith('/api/') && !['GET','HEAD','OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    if (origin && new URL(origin).host !== req.get('host')) return res.status(403).json({error:'Pyyntö estetty.'});
    if (req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({error:'Pyyntö estetty.'});
  }
  next();
});
app.use(express.json({limit:'80kb'}));
app.use('/api', (req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
app.get('/health',(req,res)=>res.status(200).send('ok'));
app.get('/api/auth-config',(req,res)=>res.json({discordEnabled}));

const oauthCookieOptions={httpOnly:true,secure:secureCookie,sameSite:'lax',path:'/auth/discord'};
const oauthResult=(res,status)=>res.redirect('/?auth='+status);
const discordIdValid=id=>typeof id==='string'&&/^\d{17,20}$/.test(id);
function readOAuthCookie(req){
  return (req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(oauthCookie+'='))?.slice(oauthCookie.length+1)||'';
}
app.get('/auth/discord/start',wrap(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(!discordEnabled)return oauthResult(res,'unavailable');
  const mode=req.query.mode==='link'?'link':'login';
  const user=mode==='link'?await getSessionUser(req):null;
  if(mode==='link'&&(!user||user.discord_id))return oauthResult(res,'link_error');
  const state=randomBytes(32).toString('hex');
  await db.query('DELETE FROM discord_oauth_states WHERE expires_at<now()');
  await db.query("INSERT INTO discord_oauth_states(state_hash,mode,user_id,expires_at) VALUES($1,$2,$3,now()+interval '10 minutes')",[digestToken(state),mode,user?.id||null]);
  res.cookie(oauthCookie,state,{...oauthCookieOptions,maxAge:600000});
  const qs=new URLSearchParams({client_id:process.env.DISCORD_CLIENT_ID,redirect_uri:discordRedirect,response_type:'code',scope:'identify',state});
  res.redirect('https://discord.com/oauth2/authorize?'+qs.toString());
}));
app.get('/auth/discord/callback',wrap(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.clearCookie(oauthCookie,oauthCookieOptions);
  const state=req.query.state, code=req.query.code, cookie=readOAuthCookie(req);
  if(!discordEnabled||typeof state!=='string'||! /^[a-f0-9]{64}$/.test(state)||cookie!==state)return oauthResult(res,'error');
  const st=(await db.query('DELETE FROM discord_oauth_states WHERE state_hash=$1 AND expires_at>now() RETURNING mode,user_id',[digestToken(state)])).rows[0];
  if(!st||typeof code!=='string'||!code||code.length>2048)return oauthResult(res,'error');
  try{
    const tokenRes=await fetch('https://discord.com/api/v10/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:process.env.DISCORD_CLIENT_ID,client_secret:process.env.DISCORD_CLIENT_SECRET,grant_type:'authorization_code',code,redirect_uri:discordRedirect}),signal:AbortSignal.timeout(15000)});
    if(!tokenRes.ok)return oauthResult(res,'error');
    const token=await tokenRes.json();
    if(typeof token.access_token!=='string')return oauthResult(res,'error');
    const identityRes=await fetch('https://discord.com/api/v10/users/@me',{headers:{Authorization:'Bearer '+token.access_token},signal:AbortSignal.timeout(15000)});
    if(!identityRes.ok)return oauthResult(res,'error');
    const identity=await identityRes.json();
    if(!discordIdValid(identity.id)||!text(identity.username,80))return oauthResult(res,'error');
    const username=text(identity.username,80), name=text(identity.global_name,80)||username;
    if(st.mode==='link'){
      const current=await getSessionUser(req);
      if(!current||current.id!==st.user_id)return oauthResult(res,'link_error');
      const linked=await transaction(async(client)=>{
        const result=await client.query('UPDATE users SET discord_id=$2,discord_username=$3,discord_name=$4 WHERE id=$1 AND active=true AND discord_id IS NULL RETURNING id',[current.id,identity.id,username,name]);
        if(!result.rowCount)return false;
        await client.query("UPDATE discord_requests SET status='approved',decided_at=now(),decided_by=$2 WHERE discord_id=$1",[identity.id,current.id]);
        await log(client,current.id,'member','Yhdisti Discord-tunnuksensa.');
        return true;
      });
      return oauthResult(res,linked?'linked':'link_error');
    }
    const existing=(await db.query('SELECT id,active FROM users WHERE discord_id=$1',[identity.id])).rows[0];
    if(existing){
      if(!existing.active)return oauthResult(res,'denied');
      await db.query('UPDATE users SET discord_username=$2,discord_name=$3 WHERE id=$1',[existing.id,username,name]);
      await issueSession(req,res,existing.id);
      return oauthResult(res,'signed_in');
    }
    const request=(await db.query("INSERT INTO discord_requests(discord_id,discord_username,discord_name) VALUES($1,$2,$3) ON CONFLICT(discord_id) DO UPDATE SET discord_username=EXCLUDED.discord_username,discord_name=EXCLUDED.discord_name RETURNING status",[identity.id,username,name])).rows[0];
    return oauthResult(res,request.status==='denied'?'denied':'pending');
  }catch(error){
    console.error('Discord authorization failed:',error.code||error.name);
    return oauthResult(res,st.mode==='link'?'link_error':'error');
  }
}));

const loginAttempts = new Map();
const dummyHash=hashPassword('not-a-real-password');
app.post('/api/login',wrap(async(req,res)=>{
  const username = text(req.body?.username,32).toLowerCase();
  const password = req.body?.password;
  const key = req.ip || 'unknown';
  const now=Date.now();
  for (const [k,v] of loginAttempts) if(v.until<now) loginAttempts.delete(k);
  let attempt=loginAttempts.get(key);
  if(!attempt){attempt={count:0,until:now+15*60*1000};loginAttempts.set(key,attempt);}
  if(attempt.count>=15) throw httpError(429,'Liikaa kirjautumisyrityksiä. Yritä myöhemmin.');
  attempt.count++;
  if(!usernameValid(username)||typeof password!=='string'||password.length>256) throw httpError(400,'Virheellinen tunnus tai salasana.');
  const result=await db.query('SELECT id,username,password_hash,role,active,discord_id,discord_username,discord_name FROM users WHERE username=$1',[username]);
  const user=result.rows[0];
  const valid=verifyPassword(password,user?.password_hash||dummyHash);
  if(!user?.active||!valid||(discordEnabled&&user.role!=='admin')) throw httpError(401,'Virheellinen tunnus tai salasana.');
  loginAttempts.delete(key);
  await issueSession(req,res,user.id);
  res.json({user:{id:user.id,username:user.username,role:user.role,discord_id:user.discord_id,discord_username:user.discord_username,discord_name:user.discord_name}});
}));
app.post('/api/logout',wrap(async(req,res)=>{
  const token=sessionToken(req);
  if(token) await db.query('DELETE FROM sessions WHERE token_hash=$1',[digestToken(token)]);
  res.clearCookie(cookieName,{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'lax',path:'/'});
  res.json({ok:true});
}));
// The ticket bot can submit bugs only. It never receives user sessions or board data.
app.post('/api/integrations/discord/bugs',wrap(async(req,res)=>{
  if(bugReportKey.length<32)return res.status(503).json({error:'Integraatio ei ole käytössä.'});
  const authHeader=req.get('authorization')||'';
  if(!authHeader.startsWith('Bearer ')||authHeader.length>1024||!timingSafeEqual(Buffer.from(digestToken(authHeader.slice(7)),'hex'),Buffer.from(digestToken(bugReportKey),'hex')))return res.status(401).json({error:'Virheellinen integraatioavain.'});
  const body=req.body||{};
  if(![body.guild_id,body.channel_id,body.message_id].every(discordIdValid))throw httpError(400,'Virheellinen Discord-tunniste.');
  const title=text(body.title,120), description=text(body.description,8000), reporter=text(body.reporter,160);
  if(!title||!description||!reporter)throw httpError(400,'Bugiraportin tiedot puuttuvat.');
  const reportedAt=typeof body.reported_at==='string'?new Date(body.reported_at):new Date(NaN);
  if(!Number.isFinite(reportedAt.getTime()))throw httpError(400,'Virheellinen ilmoitusaika.');
  const result=await transaction(async(client)=>{
    // Keep an import receipt even if the actual bug is later deleted.
    const id=randomUUID();
    const claim=await client.query('INSERT INTO discord_bug_imports(channel_id,task_id) VALUES($1,$2) ON CONFLICT(channel_id) DO NOTHING RETURNING task_id',[body.channel_id,id]);
    if(!claim.rowCount){
      const existing=(await client.query('SELECT task_id FROM discord_bug_imports WHERE channel_id=$1',[body.channel_id])).rows[0];
      return {id:existing.task_id,created:false};
    }
    let actor=(await client.query('SELECT id FROM users WHERE integration_actor=true')).rows[0];
    if(!actor){
      const id=randomUUID();
      await client.query("INSERT INTO users(id,username,password_hash,role,active,integration_actor) VALUES($1,$2,$3,'member',false,true) ON CONFLICT(integration_actor) WHERE integration_actor=true DO NOTHING",[id,'discord-bot-'+id.slice(0,8),hashPassword(randomBytes(32).toString('hex'))]);
      actor=(await client.query('SELECT id FROM users WHERE integration_actor=true')).rows[0];
    }
    const inserted=await client.query("INSERT INTO tasks(id,title,description,status,priority,created_by,kind,source_discord_channel_id,source_discord_guild_id,source_discord_message_id,source_reporter,source_reported_at) VALUES($1,$2,$3,'planned','normal',$4,'bug',$5,$6,$7,$8,$9) ON CONFLICT(source_discord_channel_id) WHERE source_discord_channel_id IS NOT NULL DO NOTHING RETURNING id",[id,title,description,actor.id,body.channel_id,body.guild_id,body.message_id,reporter,reportedAt]);
    if(!inserted.rowCount){
      const row=(await client.query('SELECT id FROM tasks WHERE source_discord_channel_id=$1',[body.channel_id])).rows[0];
      if(!row)throw httpError(409,'Raporttia käsitellään. Yritä uudelleen.');
      await client.query('UPDATE discord_bug_imports SET task_id=$2 WHERE channel_id=$1',[body.channel_id,row.id]);
      return {id:row.id,created:false};
    }
    await log(client,actor.id,'created','Discordista saapui bugiraportti: '+title,id);
    return {id,created:true};
  });
  res.status(result.created?201:200).json(result);
}));
app.use('/api',wrap(auth));
app.get('/api/me',(req,res)=>res.json({user:req.user}));

app.get('/api/board',wrap(async(req,res)=>{
  const [tasks,members,activity,comments,updates,requests]=await Promise.all([
    db.query('SELECT t.*,t.due_date::text AS due_date,u.username AS assignee,c.username AS creator FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id JOIN users c ON c.id=t.created_by ORDER BY t.created_at DESC'),
    db.query('SELECT id,username,role,active,discord_id,discord_username,discord_name FROM users WHERE integration_actor=false ORDER BY username'),
    db.query('SELECT a.*,CASE WHEN u.integration_actor THEN \'Discord\' ELSE u.username END AS actor,t.title AS task_title FROM activity a JOIN users u ON u.id=a.actor_id LEFT JOIN tasks t ON t.id=a.task_id ORDER BY a.created_at DESC LIMIT 500'),
    db.query('SELECT c.*,u.username AS author FROM comments c JOIN users u ON u.id=c.author_id ORDER BY c.created_at ASC'),
    db.query('SELECT n.*,n.published_on::text AS published_on,u.username AS author FROM release_notes n JOIN users u ON u.id=n.author_id ORDER BY n.published_on DESC,n.created_at DESC'),
    req.user.role==='admin'?db.query("SELECT discord_id,discord_username,discord_name,status,requested_at FROM discord_requests WHERE status<>'approved' ORDER BY requested_at DESC"):Promise.resolve({rows:[]})
  ]);
  res.json({tasks:tasks.rows,members:members.rows,activity:activity.rows,comments:comments.rows,updates:updates.rows,requests:requests.rows});
}));

function normalizeTask(input, base={}) {
  const kind = base.kind || input.kind || 'task';
  if(!['task','bug'].includes(kind)) throw httpError(400,'Virheellinen tehtävätyyppi.');
  if(base.kind && input.kind!==undefined && input.kind!==base.kind) throw httpError(400,'Tehtävätyyppiä ei voi vaihtaa.');
  const title = input.title===undefined ? base.title : text(input.title,120);
  const description = input.description===undefined ? base.description || '' : text(input.description,8000);
  const status = input.status===undefined ? base.status || 'planned' : input.status;
  const priority = input.priority===undefined ? base.priority || 'normal' : input.priority;
  const assignee_id = input.assignee_id===undefined ? base.assignee_id || null : input.assignee_id || null;
  const due_date = input.due_date===undefined ? base.due_date || null : input.due_date || null;
  if (!title) throw httpError(400,'Tehtävän nimi puuttuu.');
  if(!statuses.includes(status)||!priorities.includes(priority)) throw httpError(400,'Virheellinen tila tai prioriteetti.');
  if(assignee_id && !idValid(assignee_id)) throw httpError(400,'Virheellinen vastuuhenkilö.');
  if(due_date) {
    if(typeof due_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(due_date)) throw httpError(400,'Virheellinen määräaika.');
    const d=new Date(due_date+'T00:00:00Z');
    if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==due_date) throw httpError(400,'Virheellinen määräaika.');
  }
  return {title,description,status,priority,assignee_id,due_date,kind};
}
async function validateAssignee(client, assignee, previous=null) {
  if(!assignee || assignee===previous) return;
  const q=await client.query('SELECT id FROM users WHERE id=$1 AND active=true',[assignee]);
  if(!q.rowCount) throw httpError(400,'Vastuuhenkilö ei ole käytettävissä.');
}
app.post('/api/tasks',wrap(async(req,res)=>{
  const data=normalizeTask(req.body||{});
  const id=randomUUID();
  await transaction(async(client)=>{
    await validateAssignee(client,data.assignee_id);
    await client.query('INSERT INTO tasks (id,title,description,status,priority,assignee_id,due_date,created_by,kind) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,data.title,data.description,data.status,data.priority,data.assignee_id,data.due_date,req.user.id,data.kind]);
    await log(client,req.user.id,'created',(data.kind==='bug'?'Ilmoitti bugin "':'Loi tehtävän "')+data.title+'"',id);
    await enqueueDiscordTask(client,req.user.id,id,'created','',true);
  });
  res.status(201).json({id});
}));
app.patch('/api/tasks/:id',wrap(async(req,res)=>{
  if(!idValid(req.params.id)) throw httpError(404,'Tehtävää ei löytynyt.');
  await transaction(async(client)=>{
    const result=await client.query('SELECT *,due_date::text AS due_date FROM tasks WHERE id=$1 FOR UPDATE',[req.params.id]);
    const old=result.rows[0];if(!old) throw httpError(404,'Tehtävää ei löytynyt.');
    if(old.archived_at) throw httpError(409,'Palauta tehtävä ennen muokkaamista.');
    const data=normalizeTask(req.body||{},old);
    await validateAssignee(client,data.assignee_id,old.assignee_id);
    const changes=[];
    if(data.status!==old.status) changes.push('siirsi '+(old.kind==='bug'?'bugin':'tehtävän')+' tilaan '+(old.kind==='bug'?bugStatusNames:statusNames)[data.status]);
    if(data.title!==old.title) changes.push('muutti tehtävän nimeä');
    if(data.description!==old.description) changes.push('muokkasi kuvausta');
    if(data.priority!==old.priority) changes.push('muutti prioriteettia');
    if(data.due_date!==old.due_date) changes.push(data.due_date?'asetti määräajan '+data.due_date:'poisti määräajan');
    if(data.assignee_id!==old.assignee_id) {
      const member=data.assignee_id?(await client.query('SELECT username FROM users WHERE id=$1',[data.assignee_id])).rows[0]:null;
      changes.push(member?'asetti vastuuhenkilöksi '+member.username:'poisti vastuuhenkilön');
    }
    if(!changes.length) return;
    await client.query('UPDATE tasks SET title=$2,description=$3,status=$4,priority=$5,assignee_id=$6,due_date=$7,updated_at=now() WHERE id=$1',[old.id,data.title,data.description,data.status,data.priority,data.assignee_id,data.due_date]);
    await log(client,req.user.id,'updated',changes.join(', '),old.id);
    await enqueueDiscordTask(client,req.user.id,old.id,'updated',changes.join(', '),data.assignee_id!==old.assignee_id||data.status!==old.status);
  });
  res.json({ok:true});
}));
app.delete('/api/tasks/:id',admin,wrap(async(req,res)=>{
  const id=req.params.id;
  if(!idValid(id))throw httpError(404,'Tehtävää ei löytynyt.');
  await transaction(async(client)=>{
    const task=(await client.query('SELECT id,title,kind,source_discord_channel_id FROM tasks WHERE id=$1 FOR UPDATE',[id])).rows[0];
    if(!task)throw httpError(404,'Tehtävää ei löytynyt.');
    if(task.source_discord_channel_id){
      await client.query('INSERT INTO discord_bug_imports(channel_id,task_id) VALUES($1,$2) ON CONFLICT(channel_id) DO NOTHING',[task.source_discord_channel_id,id]);
    }
    await client.query('DELETE FROM comments WHERE task_id=$1',[id]);
    await client.query('UPDATE activity SET task_id=NULL WHERE task_id=$1',[id]);
    await enqueueDiscordTask(client,req.user.id,id,'deleted');
    await client.query('DELETE FROM tasks WHERE id=$1',[id]);
    await log(client,req.user.id,'deleted','Poisti pysyvästi '+(task.kind==='bug'?'bugin':'tehtävän')+': '+task.title);
  });
  res.json({ok:true});
}));
app.post('/api/tasks/:id/archive',wrap(async(req,res)=>{
  if(!idValid(req.params.id)) throw httpError(404,'Tehtävää ei löytynyt.');
  const archived = req.body?.archived!==false;
  await transaction(async(client)=>{
    const found=await client.query('SELECT id,title,archived_at,kind FROM tasks WHERE id=$1 FOR UPDATE',[req.params.id]);
    const task=found.rows[0];if(!task) throw httpError(404,'Tehtävää ei löytynyt.');
    if(Boolean(task.archived_at)===archived) return;
    await client.query('UPDATE tasks SET archived_at=CASE WHEN $2 THEN now() ELSE NULL END,updated_at=now() WHERE id=$1',[task.id,archived]);
    await log(client,req.user.id,archived?'archived':'restored',(archived?'Arkistoi ':'Palautti ')+(task.kind==='bug'?'bugin':'tehtävän'),task.id);
    await enqueueDiscordTask(client,req.user.id,task.id,archived?'archived':'restored','',!archived);
  });
  res.json({ok:true});
}));
app.post('/api/tasks/:id/comments',wrap(async(req,res)=>{
  const body=text(req.body?.body,4000);
  if(!body)throw httpError(400,'Kommentti ei voi olla tyhjä.');
  if(!idValid(req.params.id))throw httpError(404,'Tehtävää ei löytynyt.');
  await transaction(async(client)=>{
    const result=await client.query('SELECT id,archived_at FROM tasks WHERE id=$1 FOR UPDATE',[req.params.id]);
    if(!result.rowCount)throw httpError(404,'Tehtävää ei löytynyt.');
    if(result.rows[0].archived_at)throw httpError(409,'Tehtävä on arkistoitu.');
    await client.query('INSERT INTO comments (id,task_id,author_id,body) VALUES ($1,$2,$3,$4)',[randomUUID(),req.params.id,req.user.id,body]);
    await log(client,req.user.id,'commented','Kommentoi tehtävää',req.params.id);
  });
  res.status(201).json({ok:true});
}));
app.post('/api/activity',wrap(async(req,res)=>{
  const detail=text(req.body?.details,2000);
  if(!detail)throw httpError(400,'Kirjaus ei voi olla tyhjä.');
  await log(db,req.user.id,'manual',detail);
  res.status(201).json({ok:true});
}));

function normalizeUpdate(input) {
  const resource=text(input.resource,120);
  const details=text(input.details,8000);
  const version=text(input.version,64);
  const published_on=input.published_on;
  if(!resource||!details) throw httpError(400,'Kohde ja kuvaus ovat pakollisia.');
  if(typeof published_on!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(published_on))throw httpError(400,'Virheellinen päivityspäivä.');
  const d=new Date(published_on+'T00:00:00Z');
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==published_on)throw httpError(400,'Virheellinen päivityspäivä.');
  return {resource,details,version,published_on};
}
app.post('/api/updates',wrap(async(req,res)=>{
  const data=normalizeUpdate(req.body||{});
  const id=randomUUID();
  await transaction(async(client)=>{
    await client.query('INSERT INTO release_notes(id,resource,details,version,published_on,author_id) VALUES($1,$2,$3,$4,$5,$6)',[id,data.resource,data.details,data.version,data.published_on,req.user.id]);
    await log(client,req.user.id,'release','Kirjasi päivityksen: '+data.resource);
  });
  res.status(201).json({id});
}));
app.patch('/api/updates/:id',wrap(async(req,res)=>{
  const id=req.params.id;
  if(!idValid(id))throw httpError(404,'Päivitystä ei löytynyt.');
  const data=normalizeUpdate(req.body||{});
  await transaction(async(client)=>{
    const q=await client.query('SELECT *,published_on::text AS published_on FROM release_notes WHERE id=$1 FOR UPDATE',[id]);
    const old=q.rows[0];
    if(!old)throw httpError(404,'Päivitystä ei löytynyt.');
    if(old.author_id!==req.user.id&&req.user.role!=='admin')throw httpError(403,'Voit muokata vain omia kirjauksiasi.');
    if(['resource','details','version','published_on'].every(k=>data[k]===old[k]))return;
    await client.query('UPDATE release_notes SET resource=$2,details=$3,version=$4,published_on=$5,updated_at=now() WHERE id=$1',[id,data.resource,data.details,data.version,data.published_on]);
    await log(client,req.user.id,'release','Muokkasi päivityskirjausta: '+data.resource);
  });
  res.json({ok:true});
}));

app.post('/api/discord-requests/:id',admin,wrap(async(req,res)=>{
  const discordId=req.params.id, action=req.body?.action, memberId=req.body?.member_id||null;
  if(!discordIdValid(discordId)||!['approve','deny'].includes(action)||(memberId&&!idValid(memberId)))throw httpError(400,'Virheellinen pyyntö.');
  await transaction(async(client)=>{
    const request=(await client.query('SELECT * FROM discord_requests WHERE discord_id=$1 FOR UPDATE',[discordId])).rows[0];
    if(!request||request.status==='approved')throw httpError(404,'Pyyntöä ei löytynyt.');
    if(action==='deny'){
      await client.query("UPDATE discord_requests SET status='denied',decided_at=now(),decided_by=$2 WHERE discord_id=$1",[discordId,req.user.id]);
      await log(client,req.user.id,'member','Hylkäsi Discord-käyttöpyynnön: '+request.discord_username);
      return;
    }
    if(memberId){
      const linked=await client.query("UPDATE users SET discord_id=$2,discord_username=$3,discord_name=$4 WHERE id=$1 AND active=true AND role='member' AND discord_id IS NULL AND integration_actor=false RETURNING id",[memberId,discordId,request.discord_username,request.discord_name]);
      if(!linked.rowCount)throw httpError(400,'Valittua tunnusta ei voi yhdistää.');
    }else{
      const base=request.discord_username.toLowerCase().replace(/[^a-z0-9._-]/g,'').slice(0,22)||'discord';
      let created=false;
      for(let i=0;i<5&&!created;i++){
        const username=i===0&&usernameValid(base)?base:base+'-'+randomBytes(4).toString('hex');
        const result=await client.query("INSERT INTO users(id,username,password_hash,role,discord_id,discord_username,discord_name) VALUES($1,$2,$3,'member',$4,$5,$6) ON CONFLICT(username) DO NOTHING RETURNING id",[randomUUID(),username,hashPassword(randomBytes(32).toString('hex')),discordId,request.discord_username,request.discord_name]);
        created=Boolean(result.rowCount);
      }
      if(!created)throw httpError(409,'Käyttäjätunnuksen luonti epäonnistui.');
    }
    await client.query("UPDATE discord_requests SET status='approved',decided_at=now(),decided_by=$2 WHERE discord_id=$1",[discordId,req.user.id]);
    await log(client,req.user.id,'member','Hyväksyi Discord-käyttöpyynnön: '+request.discord_username);
  });
  res.json({ok:true});
}));
app.post('/api/members',admin,wrap(async(req,res)=>{
  if(discordEnabled)throw httpError(400,'Uudet jäsenet kirjautuvat Discordilla ja odottavat hyväksyntää.');
  const username=text(req.body?.username,32).toLowerCase();
  const password=req.body?.password;
  if(!usernameValid(username)||!validPassword(password)) throw httpError(400,'Käyttäjätunnus 2–32 merkkiä, salasana vähintään 12 merkkiä.');
  const id=randomUUID();
  try{await transaction(async(client)=>{
    await client.query('INSERT INTO users(id,username,password_hash,role) VALUES($1,$2,$3,\'member\')',[id,username,hashPassword(password)]);
    await log(client,req.user.id,'member','Lisäsi käyttäjän '+username);
  });}catch(e){if(e.code==='23505')throw httpError(409,'Käyttäjätunnus on jo käytössä.');throw e;}
  res.status(201).json({id});
}));
app.patch('/api/members/:id',admin,wrap(async(req,res)=>{
  const id=req.params.id;
  if(!idValid(id))throw httpError(404,'Käyttäjää ei löytynyt.');
  if(id===req.user.id)throw httpError(400,'Et voi sulkea omaa tunnustasi.');
  if(typeof req.body?.active!=='boolean')throw httpError(400,'Virheellinen tila.');
  await transaction(async(client)=>{
    const q=await client.query('UPDATE users SET active=$2 WHERE id=$1 AND role=\'member\' AND integration_actor=false RETURNING username',[id,req.body.active]);
    if(!q.rowCount)throw httpError(404,'Käyttäjää ei löytynyt.');
    if(!req.body.active)await client.query('DELETE FROM sessions WHERE user_id=$1',[id]);
    await log(client,req.user.id,'member',(req.body.active?'Aktivoi käyttäjän ':'Sulki käyttäjän ')+q.rows[0].username);
  });
  res.json({ok:true});
}));
app.post('/api/password',wrap(async(req,res)=>{
  if(discordEnabled&&req.user.role!=='admin')throw httpError(403,'Kirjaudu Discordilla.');
  const current=req.body?.current, replacement=req.body?.replacement;
  if(typeof current!=='string'||current.length>256||!validPassword(replacement))throw httpError(400,'Uusi salasana vähintään 12 merkkiä.');
  const q=await db.query('SELECT password_hash FROM users WHERE id=$1',[req.user.id]);
  if(!verifyPassword(current,q.rows[0].password_hash))throw httpError(400,'Nykyinen salasana on väärin.');
  await transaction(async(client)=>{
    await client.query('UPDATE users SET password_hash=$2 WHERE id=$1',[req.user.id,hashPassword(replacement)]);
    await client.query('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2',[req.user.id,digestToken(sessionToken(req))]);
  });
  res.json({ok:true});
}));

app.use('/api',(req,res)=>res.status(404).json({error:'Toimintoa ei löytynyt.'}));
app.use(express.static(path.join(root,'public'),{index:'index.html'}));
app.use((req,res)=>res.status(404).send('Sivua ei löytynyt.'));
app.use((err,req,res,next)=>{
  if(!err.status || err.status>=500) console.error('Request error:',err.message);
  res.status(err.status && err.status>=400 && err.status<600 ? err.status : 500).json({error:err.status && err.status<500 ? err.message : 'Palvelimella tapahtui virhe.'});
});

await initialize();
if(activityWebhook){
  void drainDiscordOutbox();
  setInterval(()=>{void drainDiscordOutbox();},3000).unref();
}
app.listen(port,'0.0.0.0',()=>console.log('PP board listening on port '+port));
