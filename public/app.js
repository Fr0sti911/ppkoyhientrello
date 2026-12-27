const $=id=>document.getElementById(id);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const statuses=[['planned','Suunnitteilla'],['doing','Työn alla'],['testing','Testauksessa'],['done','Valmiit']];
const bugStatuses=[['planned','Ilmoitettu'],['doing','Korjauksessa'],['testing','Testauksessa'],['done','Korjattu']];
const priorities=[['low','Matala'],['normal','Normaali'],['high','Korkea'],['urgent','Kiireellinen']];
const names={board:'Tehtävätaulu',bugs:'Bugit',schedule:'Aikataulu',updates:'Päivitysloki',activity:'Tapahtumaloki',archive:'Arkisto',members:'Käyttäjät'};
const statusName=(key,kind='task')=>(kind==='bug'?bugStatuses:statuses).find(x=>x[0]===key)?.[1]||key;
const priorityName=key=>priorities.find(x=>x[0]===key)?.[1]||key;
const state={user:null,view:'board',tasks:[],members:[],activity:[],comments:[],updates:[],requests:[],discordEnabled:false,search:'',person:'',status:'',drag:null};
let toastTimer;
const timeFormatter=new Intl.DateTimeFormat('fi-FI',{timeZone:'Europe/Helsinki',dateStyle:'short',timeStyle:'short'});
const longToday=new Intl.DateTimeFormat('fi-FI',{timeZone:'Europe/Helsinki',weekday:'long',day:'numeric',month:'long',year:'numeric'});
const dateKey=()=>{const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Helsinki',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()); const v=Object.fromEntries(p.map(x=>[x.type,x.value]));return v.year+'-'+v.month+'-'+v.day;};
const shortDate=key=>key?key.split('-').reverse().join('.'):'Ei määräaikaa';
const dateTime=value=>value?timeFormatter.format(new Date(value)):'';
const initials=name=>String(name||'?').slice(0,2).toUpperCase();
const avatar=name=>'<span class="avatar" style="background:'+avatarColor(name)+'">'+esc(initials(name))+'</span>';
function avatarColor(name){let n=0;for(const c of String(name||'?'))n=(n*31+c.charCodeAt(0))>>>0;return ['#3d526a','#61516c','#486149','#79583c','#515877','#5a696b'][n%6];}
const option=(val,label,selected)=>'<option value="'+esc(val)+'"'+(String(val)===String(selected)?' selected':'')+'>'+esc(label)+'</option>';

async function api(url,method='GET',body){
  const res=await fetch(url,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,credentials:'same-origin'});
  const data=await res.json().catch(()=>({error:'Palvelimen vastausta ei voitu lukea.'}));
  if(!res.ok){const err=new Error(data.error||'Toiminto epäonnistui.');err.status=res.status;throw err;}
  return data;
}
function notify(message,error=false){
  const t=$('toast');t.textContent=message;t.classList.toggle('error',error);t.hidden=false;
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>{t.hidden=true;},4500);
}
function showLogin(){
  if($('dialog').open)$('dialog').close();
  state.user=null;
  $('discordLogin').hidden=!state.discordEnabled;
  $('adminLoginToggle').hidden=!state.discordEnabled;
  $('loginForm').hidden=state.discordEnabled;
  $('boot').hidden=true;$('appShell').hidden=true;$('loginScreen').hidden=false;
}
function showApp(){
  $('boot').hidden=true;$('loginScreen').hidden=true;$('appShell').hidden=false;
  $('profileName').textContent=state.user.discord_name||state.user.username;
  $('profileRole').textContent=state.user.role==='admin'?'Ylläpitäjä':'Jäsen';
  $('profileAvatar').textContent=initials(state.user.username);
  $('profileAvatar').style.background=avatarColor(state.user.username);
  $('today').textContent=longToday.format(new Date());
  document.querySelectorAll('.admin-only').forEach(el=>{el.hidden=state.user.role!=='admin';});
  if(state.view==='members'&&state.user.role!=='admin')state.view='board';
}
async function refresh(render=true){
  try{
    const data=await api('/api/board');
    Object.assign(state,data);
    if(render)renderResults();
  }catch(error){if(error.status===401)showLogin();throw error;}
}
async function start(){
  try{
    const config=await api('/api/auth-config');state.discordEnabled=config.discordEnabled;
    const data=await api('/api/me');state.user=data.user;
    await refresh(false);showApp();renderView();
  }catch(error){showLogin();if(error.status!==401)$('loginNotice').textContent=error.message;}
  const result=new URLSearchParams(location.search).get('auth');
  const messages={pending:'Käyttöpyyntö lähetetty. Odota ylläpitäjän hyväksyntää ja kirjaudu sitten uudelleen.',denied:'Käyttöoikeutta ei ole myönnetty. Ota yhteyttä ylläpitäjään.',error:'Discord-kirjautuminen epäonnistui. Yritä uudelleen.',unavailable:'Discord-kirjautuminen ei ole vielä käytössä.',linked:'Discord-tunnuksesi yhdistettiin.',link_error:'Discord-tunnusta ei voitu yhdistää. Varmista, ettei se ole jo käytössä.'};
  if(result){history.replaceState(null,'',location.pathname);if(messages[result]){if(state.user)notify(messages[result],result==='link_error'||result==='error');else $('loginNotice').textContent=messages[result];}}
}
function pageHeader(title,description,button=''){
  return '<div class="page-header"><div class="page-heading"><h1>'+esc(title)+'</h1><p>'+esc(description)+'</p></div>'+button+'</div>';
}
const addTaskButton='<button class="primary-button" data-action="new-task">+ Uusi tehtävä</button>';
const addBugButton='<button class="primary-button" data-action="new-task" data-kind="bug">+ Uusi bugi</button>';
function filterToolbar(type){
  let personOptions=option('','Kaikki henkilöt',state.person);
  for(const member of state.members)personOptions+=option(member.id,member.username,state.person);
  let statusOptions=option('','Kaikki tilat',state.status);
  for(const [key,name] of [['planned','Avoin'],['doing','Työn alla / korjauksessa'],['testing','Testauksessa'],['done','Valmis / korjattu']])statusOptions+=option(key,name,state.status);
  return '<div class="toolbar"><div class="toolbar-left"><div class="search-wrap"><input id="filterSearch" placeholder="'+(type==='activity'||type==='updates'?'Hae lokista':type==='bugs'?'Hae bugeja':'Hae tehtäviä')+'" aria-label="Haku" value="'+esc(state.search)+'"></div><select id="filterPerson" aria-label="Suodata henkilön mukaan">'+personOptions+'</select>'+(type==='schedule'?'<select id="filterStatus" aria-label="Suodata tilan mukaan">'+statusOptions+'</select>':'')+'</div><div class="toolbar-right"><span class="count-label" id="resultCount"></span></div></div>';
}
function setView(view){
  if(view==='members'&&state.user?.role!=='admin')return;
  state.view=view;state.search='';state.person='';state.status='';
  renderView();
  if(view==='members')refresh().catch(error=>notify(error.message,true));
}
function renderView(){
  if(!state.user)return;
  $('breadcrumb').textContent=names[state.view];
  document.querySelectorAll('[data-view]').forEach(x=>x.classList.toggle('active',x.dataset.view===state.view));
  let content='';
  if(state.view==='board'){
    content=pageHeader('Tehtävätaulu','Suunnittele, jaa ja seuraa tehtäviä.',addTaskButton)+filterToolbar('board');
  }else if(state.view==='bugs'){
    content=pageHeader('Bugit','Ilmoita viat, seuraa korjauksia ja testaa muutokset.',addBugButton)+filterToolbar('bugs');
  }else if(state.view==='schedule'){
    content=pageHeader('Aikataulu','Tehtävät ja bugit järjestettynä määräajan mukaan.',addTaskButton)+filterToolbar('schedule');
  }else if(state.view==='updates'){
    content=pageHeader('Päivitysloki','Palvelimelle tehdyt päivitykset.','<button class="primary-button" data-action="new-update">+ Kirjaa päivitys</button>')+filterToolbar('updates');
  }else if(state.view==='activity'){
    content=pageHeader('Tapahtumaloki','Tiimin tekemiset ja tehtävien muutokset.')+
      '<form id="activityForm" class="activity-compose"><label>Uusi merkintä<input name="details" maxlength="2000" placeholder="Esim. korjasi ajoneuvojen virheet" required></label><button class="primary-button" type="submit">Lisää merkintä</button></form>'+filterToolbar('activity');
  }else if(state.view==='archive'){
    content=pageHeader('Arkisto','Arkistoidut tehtävät voi palauttaa työtaululle.')+filterToolbar('archive');
  }else if(state.view==='members'){
    content=pageHeader('Käyttäjät',state.discordEnabled?'Hyväksy Discord-käyttöpyynnöt ja hallitse jäseniä.':'Hallitse työtilan käyttäjätunnuksia.',state.discordEnabled?'':'<button class="primary-button" data-action="new-member">+ Uusi käyttäjä</button>');
  }
  $('mainView').innerHTML=content+'<div id="results"></div>';
  renderResults();
}
function filteredTasks(archived=false){
  const q=state.search.trim().toLowerCase();
  return state.tasks.filter(t=>Boolean(t.archived_at)===archived)
    .filter(t=>state.view==='board'?t.kind!=='bug':state.view==='bugs'?t.kind==='bug':true)
    .filter(t=>!state.person||t.assignee_id===state.person)
    .filter(t=>!state.status||t.status===state.status)
    .filter(t=>!q||[t.title,t.description,t.assignee||'',t.source_reporter||''].join(' ').toLowerCase().includes(q));
}
function priorityTag(task){return '<span class="priority '+esc(task.priority)+'">'+esc(priorityName(task.priority))+'</span>';}
function assignee(task){
  return '<span class="assignee">'+(task.assignee?avatar(task.assignee):'')+'<span>'+esc(task.assignee||'Ei vastuuta')+'</span></span>';
}
function due(task){
  const late=task.due_date&&task.due_date<dateKey()&&task.status!=='done';
  return '<span class="due'+(late?' overdue':'')+'">'+esc(task.due_date?shortDate(task.due_date):'–')+'</span>';
}
function taskCard(task){
  const comments=state.comments.filter(c=>c.task_id===task.id).length;
  return '<article class="task-card" role="button" tabindex="0" draggable="true" data-task="'+esc(task.id)+'" aria-label="'+esc(task.title)+'">'+
    '<div class="task-card-top">'+priorityTag(task)+(task.source_discord_channel_id?'<span class="comment-count">Discord</span>':comments?'<span class="comment-count">'+comments+' kommenttia</span>':'')+'</div>'+
    '<h3>'+esc(task.title)+'</h3>'+(task.description?'<p>'+esc(task.description)+'</p>':'')+
    '<div class="task-meta">'+assignee(task)+due(task)+'</div></article>';
}
function empty(title,body){return '<div class="empty-state"><strong>'+esc(title)+'</strong><p>'+esc(body)+'</p></div>';}
function renderResults(){
  const target=$('results');if(!target||!state.user)return;
  if(state.view==='board'||state.view==='bugs'){
    const tasks=filteredTasks();
    const isBug=state.view==='bugs';
    const lanes=isBug?bugStatuses:statuses;
    target.innerHTML='<div class="board-scroll"><div class="board">'+lanes.map(([key,label])=>{
      const list=tasks.filter(t=>t.status===key);
      return '<section class="lane" data-lane="'+key+'"><header class="lane-header"><span class="status-dot '+key+'"></span><h2>'+esc(label)+'</h2><span class="lane-count">'+list.length+'</span></header><div class="lane-cards">'+(list.length?list.map(taskCard).join(''):'<div class="lane-empty">'+(isBug?'Ei bugeja':'Ei tehtäviä')+'</div>')+'</div><button class="lane-add" data-action="new-task" data-status="'+key+'" data-kind="'+(isBug?'bug':'task')+'">+ '+(isBug?'Lisää bugi':'Lisää tehtävä')+'</button></section>';
    }).join('')+'</div></div>';
    setCount(tasks.length+(isBug?' bugia':' tehtävää'));
  }else if(state.view==='schedule'||state.view==='archive'){
    const tasks=filteredTasks(state.view==='archive').sort((a,b)=>(a.due_date||'9999-99-99').localeCompare(b.due_date||'9999-99-99')||a.title.localeCompare(b.title));
    target.innerHTML='<div class="table-panel">'+(tasks.length?'<table class="table"><thead><tr><th>Tehtävä</th><th>Tila</th><th>Vastuuhenkilö</th><th>Prioriteetti</th><th>Määräaika</th></tr></thead><tbody>'+tasks.map(t=>'<tr data-task="'+esc(t.id)+'" tabindex="0"><td class="table-title">'+esc(t.title)+(t.kind==='bug'?' <span class="priority urgent">Bugi</span>':'')+'</td><td><span class="table-status"><span class="status-dot '+esc(t.status)+'"></span>'+esc(statusName(t.status,t.kind))+'</span></td><td>'+assignee(t)+'</td><td>'+priorityTag(t)+'</td><td>'+due(t)+'</td></tr>').join('')+'</tbody></table>':empty(state.view==='archive'?'Arkisto on tyhjä':'Ei tehtäviä','Tehtävät tulevat näkyviin tähän.'))+'</div>';
    setCount(tasks.length+' tehtävää');
  }else if(state.view==='updates'){
    const q=state.search.trim().toLowerCase();
    const rows=(state.updates||[]).filter(n=>!state.person||n.author_id===state.person).filter(n=>!q||[n.resource,n.details,n.version,n.author].join(' ').toLowerCase().includes(q));
    let lastDate='';
    const entries=rows.map(n=>{
      const dateHeader=n.published_on!==lastDate?'<h2 class="release-date">'+esc(shortDate(n.published_on))+'</h2>':'';
      lastDate=n.published_on;
      const editable=n.author_id===state.user.id||state.user.role==='admin';
      const edit=editable?'<button class="secondary-button release-edit" data-action="edit-update" data-id="'+esc(n.id)+'">Muokkaa</button>':'';
      return dateHeader+'<article class="release-entry"><div class="release-entry-head"><div class="release-title"><h3>'+esc(n.resource)+'</h3>'+(n.version?'<span class="priority release-version">'+esc(n.version)+'</span>':'')+'</div>'+edit+'</div><p class="release-details">'+esc(n.details)+'</p><div class="release-meta">'+avatar(n.author)+'<div><strong>'+esc(n.author)+'</strong><span>Kirjattu '+esc(dateTime(n.created_at))+'</span></div></div></article>';
    });
    target.innerHTML=rows.length?'<div class="release-feed">'+entries.join('')+'</div>':'<div class="table-panel">'+empty('Ei päivityksiä','Kirjaa ensimmäinen palvelimelle tehty päivitys.')+'</div>';
    setCount(rows.length+' päivitystä');
  }else if(state.view==='activity'){
    const q=state.search.trim().toLowerCase();
    const rows=state.activity.filter(a=>!state.person||a.actor_id===state.person).filter(a=>!q||[a.actor,a.details,a.task_title||''].join(' ').toLowerCase().includes(q));
    target.innerHTML='<div class="activity-panel"><div class="activity-list">'+(rows.length?rows.map(a=>'<div class="activity-row">'+avatar(a.actor)+'<div class="activity-main"><p><strong>'+esc(a.actor)+'</strong> '+esc(a.details)+'</p>'+(a.task_id?'<button class="task-link" data-task="'+esc(a.task_id)+'">'+esc(a.task_title||'Tehtävä')+'</button>':'')+'</div><time datetime="'+esc(a.created_at)+'">'+esc(dateTime(a.created_at))+'</time></div>').join(''):empty('Ei tapahtumia','Tehtävien muutokset ja käsin lisätyt merkinnät näkyvät tässä.'))+'</div></div>';
    setCount(rows.length+' tapahtumaa');
  }else if(state.view==='members'){
    target.innerHTML=(state.discordEnabled?renderRequests():'')+'<div class="table-panel"><table class="table"><thead><tr><th>Käyttäjä</th><th>Rooli</th><th>Tila</th><th>Toiminnot</th></tr></thead><tbody>'+state.members.map(member=>'<tr><td><span class="assignee">'+avatar(member.username)+'<span class="table-title">'+esc(member.username)+(member.discord_username?' <small class="discord-name">@'+esc(member.discord_username)+'</small>':'')+'</span></span></td><td>'+esc(member.role==='admin'?'Ylläpitäjä':'Jäsen')+'</td><td><span class="member-badge '+(member.active?'active':'')+'">'+(member.active?'Aktiivinen':'Suljettu')+'</span></td><td>'+(member.role==='member'?'<button class="secondary-button" data-action="toggle-member" data-id="'+esc(member.id)+'" data-active="'+String(member.active)+'">'+(member.active?'Sulje tunnus':'Aktivoi')+'</button>':'<span class="subtle-text">—</span>')+'</td></tr>').join('')+'</tbody></table></div>';
  }
}
function setCount(value){const el=$('resultCount');if(el)el.textContent=value;}
function showDialog(title,body){
  $('dialogContent').innerHTML='<div class="dialog-header"><h2>'+esc(title)+'</h2><button class="icon-button" data-action="close-dialog" aria-label="Sulje">×</button></div><div class="dialog-body">'+body+'</div>';
  if(!$('dialog').open)$('dialog').showModal();else $('dialog').scrollTop=0;
}
function openTask(id=null,defaultStatus='planned',defaultKind=state.view==='bugs'?'bug':'task'){
  const task=id?state.tasks.find(t=>t.id===id):null;
  if(id&&!task){notify('Tehtävää ei löytynyt.',true);return;}
  const archived=Boolean(task?.archived_at);
  const kind=task?.kind||defaultKind;
  const isBug=kind==='bug';
  const title=task?(isBug?'Muokkaa bugia':'Muokkaa tehtävää'):(isBug?'Uusi bugiraportti':'Uusi tehtävä');
  const members=state.members.filter(m=>m.active||m.id===task?.assignee_id);
  const assigneeOptions=option('','Ei vastuuhenkilöä',task?.assignee_id||'')+members.map(m=>option(m.id,m.username,task?.assignee_id)).join('');
  const inactive=archived?' disabled':'';
  const comments=task?state.comments.filter(c=>c.task_id===task.id):[];
  const discordSource=task?.source_discord_channel_id&&/^\d{17,20}$/.test(task.source_discord_guild_id)&&/^\d{17,20}$/.test(task.source_discord_channel_id)&&/^\d{17,20}$/.test(task.source_discord_message_id)?'<div class="discord-account"><strong>Discord-bugiraportti</strong><p>Ilmoittaja: '+esc(task.source_reporter)+' · '+esc(dateTime(task.source_reported_at))+'</p><a class="task-link" href="https://discord.com/channels/'+esc(task.source_discord_guild_id)+'/'+esc(task.source_discord_channel_id)+'/'+esc(task.source_discord_message_id)+'" target="_blank" rel="noopener noreferrer">Avaa alkuperäinen ticket Discordissa</a></div>':'';
  let form=discordSource+'<form id="taskForm" class="form-stack" data-id="'+esc(task?.id||'')+'"><input type="hidden" name="kind" value="'+esc(kind)+'">'+
    '<label>'+(isBug?'Bugin otsikko':'Tehtävän nimi')+'<input name="title" maxlength="120" required autofocus value="'+esc(task?.title||'')+'" placeholder="'+(isBug?'Tiivistä virhe':'Kirjoita tehtävän nimi')+'"'+inactive+'></label>'+
    '<label>Kuvaus<textarea name="description" maxlength="8000" placeholder="'+(isBug?'Mitä tapahtui, missä ja miten virhe toistetaan?':'Mitä tehtävään kuuluu?')+'"'+inactive+'>'+esc(task?.description||'')+'</textarea></label>'+
    '<div class="form-grid"><label>Tila<select name="status"'+inactive+'>'+(isBug?bugStatuses:statuses).map(([v,l])=>option(v,l,task?.status||defaultStatus)).join('')+'</select></label>'+
    '<label>Prioriteetti<select name="priority"'+inactive+'>'+priorities.map(([v,l])=>option(v,l,task?.priority||'normal')).join('')+'</select></label>'+
    '<label>Vastuuhenkilö<select name="assignee_id"'+inactive+'>'+assigneeOptions+'</select></label>'+
    '<label>Määräaika<input name="due_date" type="date" value="'+esc(task?.due_date||'')+'"'+inactive+'></label></div>'+
    '<div class="form-error" id="taskError" role="alert"></div><div class="dialog-actions">'+
    (task&&state.user.role==='admin'?'<button type="button" class="danger-button" data-action="delete-task" data-id="'+esc(task.id)+'">Poista pysyvästi</button>':'')+
    (task?'<button type="button" class="secondary-button" data-action="archive-task" data-id="'+esc(task.id)+'" data-archived="'+String(archived)+'">'+(archived?(isBug?'Palauta bugi':'Palauta tehtävä'):'Arkistoi')+'</button>':'')+
    '<button class="secondary-button" type="button" data-action="close-dialog">Sulje</button>'+
    (archived?'':'<button class="primary-button" type="submit">'+(task?'Tallenna muutokset':isBug?'Ilmoita bugi':'Luo tehtävä')+'</button>')+'</div></form>';
  if(task){
    form+='<div class="section-divider"></div><h3 class="section-title">Kommentit ('+comments.length+')</h3><div class="comment-list">'+
      (comments.length?comments.map(c=>'<div class="comment">'+avatar(c.author)+'<div><div class="comment-head"><strong>'+esc(c.author)+'</strong><time>'+esc(dateTime(c.created_at))+'</time></div><p>'+esc(c.body)+'</p></div></div>').join(''):'<p class="subtle-text">Ei vielä kommentteja.</p>')+'</div>'+
      (archived?'':'<form id="commentForm" class="comment-form" data-id="'+esc(task.id)+'"><textarea name="body" placeholder="Kirjoita kommentti..." required maxlength="4000" aria-label="Kommentti"></textarea><div class="form-error" id="commentError"></div><button class="secondary-button" type="submit">Lähetä kommentti</button></form>');
  }
  showDialog(title,form);
}
function openUpdate(id=null){
  const n=id?(state.updates||[]).find(x=>x.id===id):null;
  if(id&&!n){notify('Päivitystä ei löytynyt.',true);return;}
  if(n&&n.author_id!==state.user.id&&state.user.role!=='admin'){notify('Et voi muokata tätä päivitystä.',true);return;}
  showDialog(n?'Muokkaa päivitystä':'Kirjaa päivitys','<form id="updateForm" class="form-stack" data-id="'+esc(n?.id||'')+'"><label>Kohde / resurssi<input name="resource" maxlength="120" required autofocus placeholder="Esim. nn_mechanic" value="'+esc(n?.resource||'')+'"></label><label>Mitä päivitettiin?<textarea name="details" maxlength="8000" required placeholder="Kerro mitä palvelimelle muutettiin...">'+esc(n?.details||'')+'</textarea></label><div class="form-grid"><label>Päivityspäivä<input name="published_on" type="date" required value="'+esc(n?.published_on||dateKey())+'"></label><label>Versio (valinnainen)<input name="version" maxlength="64" placeholder="Esim. 1.2.0" value="'+esc(n?.version||'')+'"></label></div><div id="updateError" class="form-error" role="alert"></div><div class="dialog-actions"><button type="button" class="secondary-button" data-action="close-dialog">Peruuta</button><button type="submit" class="primary-button">'+(n?'Tallenna muutokset':'Kirjaa päivitys')+'</button></div></form>');
}
function renderRequests(){
  const pending=state.requests.filter(r=>r.status==='pending');
  const denied=state.requests.filter(r=>r.status==='denied');
  const rows=[...pending,...denied].map(r=>'<tr><td><span class="table-title">'+esc(r.discord_name)+'</span><small class="discord-name">@'+esc(r.discord_username)+' · '+esc(r.discord_id)+'</small></td><td>'+esc(dateTime(r.requested_at))+'</td><td><span class="member-badge '+(r.status==='pending'?'pending':'')+'">'+(r.status==='pending'?'Odottaa':'Hylätty')+'</span></td><td><div class="request-actions"><button class="primary-button" data-action="approve-discord" data-id="'+esc(r.discord_id)+'">Hyväksy</button>'+(r.status==='pending'?'<button class="secondary-button" data-action="deny-discord" data-id="'+esc(r.discord_id)+'">Hylkää</button>':'')+'</div></td></tr>').join('');
  return '<section class="requests-section"><h2>Käyttöpyynnöt <span class="request-count">'+pending.length+'</span></h2>'+(rows?'<div class="table-panel"><table class="table"><thead><tr><th>Discord-käyttäjä</th><th>Saapunut</th><th>Tila</th><th>Toiminnot</th></tr></thead><tbody>'+rows+'</tbody></table></div>':'<div class="table-panel request-empty">Ei odottavia käyttöpyyntöjä.</div>')+'</section>';
}
function openApproval(id){
  const r=state.requests.find(x=>x.discord_id===id);
  if(!r)return;
  const options=option('','Luo uusi jäsen','')+state.members.filter(m=>m.active&&m.role==='member'&&!m.discord_id).map(m=>option(m.id,'Yhdistä olemassa olevaan: '+m.username,'')).join('');
  showDialog('Hyväksy käyttöpyyntö','<form id="approveForm" class="form-stack" data-id="'+esc(id)+'"><p><strong>'+esc(r.discord_name)+'</strong> (@'+esc(r.discord_username)+')</p><label>Jäsenyys<select name="member_id">'+options+'</select></label><p class="subtle-text">Hyväksynnän jälkeen käyttäjä pääsee kirjautumaan työtilaan Discordilla. Olemassa olevaan tunnukseen yhdistäminen säilyttää sen tehtävät.</p><div id="approveError" class="form-error"></div><div class="dialog-actions"><button type="button" class="secondary-button" data-action="close-dialog">Peruuta</button><button type="submit" class="primary-button">Hyväksy</button></div></form>');
}
function openMember(){
  showDialog('Uusi käyttäjä','<form id="memberForm" class="form-stack"><label>Käyttäjätunnus<input name="username" required minlength="2" maxlength="32" pattern="[A-Za-z0-9._-]{2,32}" autocomplete="off"></label><label>Väliaikainen salasana<input name="password" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label><p class="subtle-text">Jaa salasana käyttäjälle turvallisesti. Hän voi vaihtaa salasanansa kirjautumisen jälkeen.</p><div id="memberError" class="form-error"></div><div class="dialog-actions"><button type="button" data-action="close-dialog" class="secondary-button">Peruuta</button><button type="submit" class="primary-button">Luo käyttäjä</button></div></form>');
}
function openPassword(){
  const identity=state.discordEnabled?'<div class="discord-account"><strong>Discord</strong>'+(state.user.discord_id?'<p>Yhdistetty: @'+esc(state.user.discord_username)+'</p>':'<p>Yhdistä oma Discord-tunnuksesi nykyiseen käyttäjätunnukseesi.</p><a class="discord-button" href="/auth/discord/start?mode=link">Yhdistä Discord</a>')+'</div>':'';
  const passwordForm=(!state.discordEnabled||state.user.role==='admin')?'<form id="passwordForm" class="form-stack"><label>Nykyinen salasana<input name="current" type="password" required autocomplete="current-password"></label><label>Uusi salasana<input name="replacement" type="password" required minlength="12" maxlength="256" autocomplete="new-password"></label><div id="passwordError" class="form-error"></div><div class="dialog-actions"><button class="secondary-button" data-action="close-dialog" type="button">Peruuta</button><button class="primary-button" type="submit">Vaihda salasana</button></div></form>':'';
  showDialog('Oma käyttäjätunnus','<p><strong>'+esc(state.user.username)+'</strong></p>'+identity+passwordForm);
}
const formData=form=>Object.fromEntries(new FormData(form).entries());
async function submitForm(form,action,errorId=null){
  const button=form.querySelector('button[type="submit"]');
  if(button?.disabled)return;
  if(button)button.disabled=true;
  const errorEl=errorId?$(errorId):null;if(errorEl)errorEl.textContent='';
  try{await action();}
  catch(error){if(error.status===401&&form.id!=='loginForm')showLogin();if(errorEl&&errorEl.isConnected)errorEl.textContent=error.message;else notify(error.message,true);}
  finally{if(button?.isConnected)button.disabled=false;}
}
document.addEventListener('submit',async e=>{
  const form=e.target;if(!(form instanceof HTMLFormElement))return;
  e.preventDefault();
  const data=formData(form);
  if(form.id==='loginForm'){
    await submitForm(form,async()=>{
      const result=await api('/api/login','POST',data);state.user=result.user;state.view='board';state.search='';state.person='';state.status='';
      await refresh(false);form.reset();showApp();renderView();
    },'loginError');
  }else if(form.id==='taskForm'){
    await submitForm(form,async()=>{
      const id=form.dataset.id;
      await api(id?'/api/tasks/'+id:'/api/tasks',id?'PATCH':'POST',data);
      $('dialog').close();await refresh();notify(id?'Muutokset tallennettu.':data.kind==='bug'?'Bugi ilmoitettu.':'Tehtävä luotu.');
    },'taskError');
  }else if(form.id==='commentForm'){
    await submitForm(form,async()=>{
      const id=form.dataset.id;await api('/api/tasks/'+id+'/comments','POST',data);await refresh();openTask(id);notify('Kommentti lisätty.');
    },'commentError');
  }else if(form.id==='updateForm'){
    await submitForm(form,async()=>{
      const id=form.dataset.id;
      await api(id?'/api/updates/'+id:'/api/updates',id?'PATCH':'POST',data);
      $('dialog').close();await refresh();notify(id?'Päivitys tallennettu.':'Päivitys kirjattu.');
    },'updateError');
  }else if(form.id==='activityForm'){
    await submitForm(form,async()=>{await api('/api/activity','POST',data);form.reset();await refresh();notify('Merkintä lisätty.');});
  }else if(form.id==='approveForm'){
    await submitForm(form,async()=>{await api('/api/discord-requests/'+form.dataset.id,'POST',{action:'approve',member_id:data.member_id});$('dialog').close();await refresh();notify('Käyttöpyyntö hyväksytty.');},'approveError');
  }else if(form.id==='memberForm'){
    await submitForm(form,async()=>{await api('/api/members','POST',data);$('dialog').close();await refresh();notify('Käyttäjä luotu.');},'memberError');
  }else if(form.id==='passwordForm'){
    await submitForm(form,async()=>{await api('/api/password','POST',data);$('dialog').close();notify('Salasana vaihdettu.');},'passwordError');
  }
});
document.addEventListener('click',async e=>{
  const el=e.target.closest('button,[data-task]');
  if(!el)return;
  if(el.dataset.view){setView(el.dataset.view);return;}
  if(el.id==='adminLoginToggle'){$('loginForm').hidden=!$('loginForm').hidden;return;}
  if(el.id==='accountButton'){openPassword();return;}
  if(el.id==='logoutButton'){try{await api('/api/logout','POST',{});showLogin();}catch(err){notify(err.message,true);}return;}
  const {action,id}=el.dataset;
  if(action){
    if(action==='new-task'){openTask(null,el.dataset.status||'planned',el.dataset.kind||'task');return;}
    if(action==='close-dialog'){$('dialog').close();return;}
    if(action==='new-member'){openMember();return;}
    if(action==='approve-discord'){openApproval(id);return;}
    if(action==='deny-discord'){
      if(!confirm('Hylätäänkö käyttöpyyntö? Sen voi hyväksyä myöhemmin.'))return;
      try{await api('/api/discord-requests/'+id,'POST',{action:'deny'});await refresh();notify('Käyttöpyyntö hylätty.');}catch(error){notify(error.message,true);}return;
    }
    if(action==='new-update'){openUpdate();return;}
    if(action==='edit-update'){openUpdate(id);return;}
    if(action==='delete-task'){
      if(state.user?.role!=='admin')return;
      const task=state.tasks.find(t=>t.id===id);
      if(!task)return;
      if(!confirm((task.kind==='bug'?'Poistetaanko bugi':'Poistetaanko tehtävä')+' pysyvästi?\n\n'+task.title+'\n\nMyös kommentit poistetaan. Tapahtumaloki säilyy. Poistoa ei voi perua.'))return;
      el.disabled=true;
      try{await api('/api/tasks/'+id,'DELETE');$('dialog').close();await refresh();notify(task.kind==='bug'?'Bugi poistettu.':'Tehtävä poistettu.');}
      catch(err){notify(err.message,true);}
      finally{if(el.isConnected)el.disabled=false;}
      return;
    }
    if(action==='archive-task'){
      const archived=el.dataset.archived==='true';
      if(!archived&&!confirm('Arkistoidaanko tehtävä? Tehtävän voi palauttaa myöhemmin.'))return;
      try{await api('/api/tasks/'+id+'/archive','POST',{archived:!archived});$('dialog').close();await refresh();notify(archived?'Tehtävä palautettu.':'Tehtävä arkistoitu.');}catch(err){notify(err.message,true);}
      return;
    }
    if(action==='toggle-member'){
      const active=el.dataset.active==='true';
      if(active&&!confirm('Suljetaanko käyttäjän tunnus? Hänet kirjataan ulos työtilasta.'))return;
      try{await api('/api/members/'+id,'PATCH',{active:!active});await refresh();notify(active?'Käyttäjätunnus suljettu.':'Käyttäjätunnus aktivoitu.');}catch(err){notify(err.message,true);}
      return;
    }
  }
  const taskId=el.dataset.task;
  if(taskId&&!state.drag)openTask(taskId);
});
document.addEventListener('keydown',e=>{
  if((e.key==='Enter'||e.key===' ')&&e.target.matches('article[data-task],tr[data-task]')){e.preventDefault();openTask(e.target.dataset.task);}
});
document.addEventListener('input',e=>{if(e.target.id==='filterSearch'){state.search=e.target.value;renderResults();}});
document.addEventListener('change',e=>{
  if(e.target.id==='filterPerson'){state.person=e.target.value;renderResults();}
  if(e.target.id==='filterStatus'){state.status=e.target.value;renderResults();}
});
document.addEventListener('dragstart',e=>{
  const card=e.target.closest('.task-card');if(!card)return;
  state.drag=card.dataset.task;e.dataTransfer.setData('text/plain',state.drag);e.dataTransfer.effectAllowed='move';card.classList.add('dragging');
});
document.addEventListener('dragover',e=>{
  const lane=e.target.closest('.lane');if(!lane||!state.drag)return;
  e.preventDefault();e.dataTransfer.dropEffect='move';
  document.querySelectorAll('.lane').forEach(l=>l.classList.toggle('drag-over',l===lane));
});
document.addEventListener('dragend',()=>{
  state.drag=null;document.querySelectorAll('.lane').forEach(l=>l.classList.remove('drag-over'));document.querySelectorAll('.task-card.dragging').forEach(c=>c.classList.remove('dragging'));
});
document.addEventListener('drop',async e=>{
  const lane=e.target.closest('.lane');if(!lane||!state.drag)return;
  e.preventDefault();const id=state.drag;const status=lane.dataset.lane;state.drag=null;
  document.querySelectorAll('.lane').forEach(l=>l.classList.remove('drag-over'));
  const task=state.tasks.find(t=>t.id===id);if(!task||task.status===status)return;
  try{await api('/api/tasks/'+id,'PATCH',{status});await refresh();notify((task.kind==='bug'?'Bugi':'Tehtävä')+' siirretty: '+statusName(status,task.kind));}catch(err){notify(err.message,true);renderResults();}
});
$('dialog').addEventListener('click',e=>{if(e.target===$('dialog'))$('dialog').close();});
setInterval(()=>{if(state.user&&!$('dialog').open&&!document.hidden&&!state.drag)refresh().catch(()=>{});},20000);
start();

setInterval(()=>{if(state.user?.role==='admin'&&state.view==='members'&&state.discordEnabled&&!document.hidden&&!$('dialog').open)refresh().catch(()=>{});},15000);
