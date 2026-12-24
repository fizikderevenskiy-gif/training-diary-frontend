/* Staging set drafts. Persist the exact request before sending it. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.TrainingDiarySetSync=factory();
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const fields={reps:'Повторения',weight:'Вес, кг',rest:'Отдых, сек',rir:'RIR',comment:'Комментарий'};
  const blank=()=>({reps:'',weight:'',rest:'',rir:'',comment:''});
  const valuesOf=s=>Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,s?.[f]==null?'':String(s[f])]));
  const keyOf=(w,e,n)=>JSON.stringify([w,e,n]);
  function validate(e){
    const v=e.values;
    if(!String(v.reps).trim()){
      if(!e.setId&&(!e.manualWeight||v.weight==='')&&!v.rest&&!v.rir&&!v.comment)return {empty:true};
      return {field:'reps',message:'Укажите повторения.'};
    }
    if(!Number.isInteger(Number(v.reps))||Number(v.reps)<1)return {field:'reps',message:'Повторения должны быть целым числом больше нуля.'};
    for(const f of ['weight','rest','rir']){
      if(v[f]==='')continue;
      const n=Number(v[f]);
      if(!Number.isFinite(n)||n<0||(f!=='weight'&&!Number.isInteger(n))||(f==='rir'&&n>10))
        return {field:f,message:f==='rir'?'RIR должен быть целым числом от 0 до 10.':'Проверьте значение поля.'};
    }
    if(v.comment.length>1000)return {field:'comment',message:'Комментарий не должен превышать 1000 символов.'};
    return {};
  }
  function payload(e){
    const p={Workout_ID:e.workout,WorkoutExercise_ID:e.exercise,'Номер подхода':e.number,'Повторения':Number(e.values.reps)};
    if(e.manual)p.editCompleted=true;
    if(e.manual)p.editCompleted=true;
    if(e.setId){p.Set_ID=e.setId;p.expectedRevision=e.revision;}
    for(const k of ['weight','rest','rir','comment'])p[fields[k]]=e.values[k]===''?'':k==='comment'?e.values[k]:Number(e.values[k]);
    return p;
  }
  class SetQueue{
    constructor({storage,key,scope,send,id,changed=()=>{},delay=1000,now=(fn,ms)=>setTimeout(fn,ms),clear=t=>clearTimeout(t)}){
      Object.assign(this,{storage,key,scope,send,id,changed,delay,now,clear});
      this.entries=new Map();this.timers=new Map();this.running=new Map();this.tail=Promise.resolve();this.closed=false;this.storageError=false;
      try{this.lastRaw=storage.getItem(key);const saved=JSON.parse(this.lastRaw||'[]');if(!Array.isArray(saved))throw Error();for(const e of saved)if(e&&typeof e.workout==='string'&&typeof e.exercise==='string'&&Number.isInteger(e.number)&&e.values)this.entries.set(keyOf(e.workout,e.exercise,e.number),e);}
      catch(_){this.storageError=true;}
    }
    persist(){
      try{
        if(this.storageError||this.storage.getItem(this.key)!==this.lastRaw)throw {code:'LOCAL_STORAGE_CONFLICT'};
        const raw=JSON.stringify([...this.entries.values()].map(({server,...entry})=>entry));this.storage.setItem(this.key,raw);this.lastRaw=raw;
      }catch(e){
        this.storageError=true;
        const code=e.code||'LOCAL_STORAGE_ERROR';
        for(const row of this.entries.values())if(row.dirty||row.pending){row.status='storage-error';this.changed(row);}
        throw {code};
      }
    }
    hydrate(w,x,n,s){
      const key=keyOf(w,x,n);let e=this.entries.get(key);
      if(!e||(!e.dirty&&!e.pending&&!e.deleted&&((s&&e.revision!==s.revision)||(!s&&e.setId)))){
        const details=e?.details||false;
        e={workout:w,exercise:x,number:n,setId:s?.Set_ID||'',revision:s?.revision||'',values:s?valuesOf(s):blank(),
          version:0,dirty:false,manualWeight:!!s,status:s?'saved':'empty',details};
        this.entries.set(key,e);
      }
      return e;
    }
    get(w,x,n){return this.entries.get(keyOf(w,x,n));}
    edit(w,x,n,field,value,manual=false){
      const key=keyOf(w,x,n),e=this.entries.get(key);if(!e||e.deleted)return;
      if(manual)e.manual=true;
      e.values[field]=String(value);if(field==='weight')e.manualWeight=true;
      e.version++;e.dirty=true;if(e.status!=='conflict')e.status='waiting';e.error=null;
      this.persist();this.changed(e);if(e.status!=='conflict'&&!e.manual)this.schedule(key);
      if(n===1&&field==='weight'){
        for(const [k,r] of this.entries)if(r.workout===w&&r.exercise===x&&r.number>1&&!r.setId&&!r.pending&&!r.manualWeight&&!r.values.reps&&!r.deleted){
          r.values.weight=String(value);this.changed(r);
        }
        this.persist();
      }
    }
    add(w,x,n,previous){
      const e=this.hydrate(w,x,n,null);if(!e.manualWeight&&!e.values.reps&&!e.setId)e.values.weight=previous||'';
      this.persist();return e;
    }
    schedule(key){
      if(this.entries.get(key)?.manual)return;
      if(this.timers.has(key))this.clear(this.timers.get(key));
      this.timers.set(key,this.now(()=>{this.timers.delete(key);this.save(key).catch(()=>{});},this.delay));
    }
    async save(key,explicit=false){
      if(this.closed)return;
      if(this.running.has(key))return this.running.get(key);
      const e=this.entries.get(key);if(!e||(!e.dirty&&!e.pending))return;
      if(e.manual&&!explicit)throw {code:'EXPLICIT_SAVE_REQUIRED'};
      const task=this.tail.then(()=>{if(!this.closed&&this.entries.get(key)===e)return this.perform(key,e);}).finally(()=>{this.running.delete(key);});
      this.tail=task.catch(()=>{});
      this.running.set(key,task);return task;
    }
    async perform(key,e){
      const check=validate(e);
      if(!e.pending&&!e.deleted&&check.empty){e.dirty=false;e.status='empty';this.persist();this.changed(e);return;}
      if(!e.pending&&!e.deleted&&check.field){e.status='invalid';e.error=check;this.persist();this.changed(e);return;}
      if(e.status==='conflict')throw {code:'SET_CONFLICT'};
      if(!e.pending){
        const action=e.deleted?'sets.deleteDraft':'sets.saveDraft';
        const data=e.deleted?{Workout_ID:e.workout,WorkoutExercise_ID:e.exercise,Set_ID:e.setId,expectedRevision:e.revision}:payload(e);
        if(e.manual)data.editCompleted=true;
        if(e.manual)data.editCompleted=true;
        data.draftScope=this.scope;
        e.pending={action,data,id:this.id(),version:e.version};this.persist();
      }
      this.persist();
      e.status='saving';this.changed(e);
      const p=e.pending;
      try{
        const result=await this.send(p.action,p.data,p.id);
        if(p.action==='sets.deleteDraft'){
          this.entries.delete(key);e.status='deleted';this.persist();this.changed(e);return;
        }
        if(!result?.Set_ID||!result.revision)throw {code:'INVALID_SERVER_RESPONSE'};
        e.setId=result.Set_ID;e.revision=result.revision;e.server=result;e.pending=null;
        e.dirty=e.version!==p.version||!!e.deleted;e.status=e.dirty?'waiting':'saved';e.error=null;
        if(!e.dirty)e.manual=false;
        this.persist();this.changed(e);
        if(e.dirty&&!e.manual)this.schedule(key);
      }catch(err){
        if(err.code==='SET_CONFLICT'){e.pending=null;e.status='conflict';}
        else {
          if(['REQUIRED_FIELD','INVALID_TYPE','INVALID_NUMBER','INVALID_INPUT','INVALID_REFERENCE','INVALID_STATE','DUPLICATE_SET'].includes(err.code))e.pending=null;
          e.status='error';
        }
        e.error={code:err.code||'NETWORK_ERROR'};this.persist();this.changed(e);throw err;
      }
    }
    remove(w,x,n,manual=false){
      const key=keyOf(w,x,n),e=this.entries.get(key);if(!e)return;
      if(manual)e.manual=true;
      if(!e.setId&&!e.pending){this.entries.delete(key);e.status='deleted';this.persist();this.changed(e);return;}
      e.deleted=true;e.dirty=true;e.version++;e.status='waiting';this.persist();this.changed(e);if(!e.manual)this.schedule(key);
    }
    async flush(workout,explicit=false){
      for(const [key,e] of this.entries)if(e.workout===workout&&(e.dirty||e.pending)&&(!e.manual||explicit)){
        if(this.timers.has(key)){this.clear(this.timers.get(key));this.timers.delete(key);}
        for(let i=0;i<20&&(e.dirty||e.pending);i++){
          await this.save(key,explicit);
          if(e.status==='invalid')throw {code:'INVALID_SET',entry:e};
          if(!this.entries.has(key))break;
        }
        if(this.entries.has(key)&&(e.dirty||e.pending))throw {code:'SAVE_PENDING',entry:e};
      }
    }
    resume(){for(const [key,e] of this.entries)if((e.dirty||e.pending)&&!e.manual&&e.status!=='conflict')this.schedule(key);}
    holdManual(workout){
      for(const [key,e] of this.entries)if(e.workout===workout&&(e.dirty||e.pending)){
        e.manual=true;if(this.timers.has(key)){this.clear(this.timers.get(key));this.timers.delete(key);}
      }
      this.persist();
    }
    holdManual(workout){
      for(const [key,e] of this.entries)if(e.workout===workout&&(e.dirty||e.pending)){
        e.manual=true;if(this.timers.has(key)){this.clear(this.timers.get(key));this.timers.delete(key);}
      }
      this.persist();
    }
    discardManual(workout){
      const rows=[...this.entries].filter(([,e])=>e.workout===workout&&e.manual);
      if(rows.some(([k,e])=>e.pending||this.running.has(k)))throw {code:'SAVE_PENDING'};
      for(const [k,e] of rows){if(this.timers.has(k)){this.clear(this.timers.get(k));this.timers.delete(k);}this.entries.delete(k);}
      this.persist();
    }
    resolve(w,x,n,server,keep){
      const key=keyOf(w,x,n),e=this.entries.get(key);if(!e||e.status!=='conflict')return;
      if(e.deleted&&!server){this.entries.delete(key);e.status='deleted';this.persist();this.changed(e);return;}
      const deleting=e.deleted;e.pending=null;e.deleted=!!(keep&&deleting&&server);e.setId=server?.Set_ID||'';e.revision=server?.revision||'';
      if(!keep){e.values=valuesOf(server);e.dirty=false;e.status=server?'saved':'empty';}
      else {e.dirty=true;e.status='waiting';if(!e.manual)this.schedule(key);}
      e.version++;this.persist();this.changed(e);
    }
    close(){this.closed=true;for(const t of this.timers.values())this.clear(t);this.timers.clear();}
  }
  return {SetQueue,validate,valuesOf,blank,keyOf};
});
