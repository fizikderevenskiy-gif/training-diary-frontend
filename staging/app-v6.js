/* Small local-only preferences and editor drafts. Scope is supplied after server authentication. */
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory();
  else root.TrainingDiaryV6=factory();
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  class LocalState{
    constructor(storage,key){
      this.storage=storage;this.key=key;this.raw=storage.getItem(key);
      this.value=this.raw?JSON.parse(this.raw):{templates:{},exercises:{},favorites:[]};
      if(!this.value||!this.value.templates||!this.value.exercises||!Array.isArray(this.value.favorites))throw Error('LOCAL_STORAGE_ERROR');
      this.value.operations||={};
    }
    save(){
      if(this.storage.getItem(this.key)!==this.raw)throw Error('LOCAL_STORAGE_CONFLICT');
      const raw=JSON.stringify(this.value);this.storage.setItem(this.key,raw);this.raw=raw;
    }
    favorite(id){const a=this.value.favorites;if(a.includes(id))this.value.favorites=a.filter(x=>x!==id);else if(a.length<3)a.push(id);else return false;this.save();return true;}
    moveFavorite(id,delta){const a=this.value.favorites,i=a.indexOf(id),j=i+delta;if(i<0||j<0||j>=a.length)return;[a[i],a[j]]=[a[j],a[i]];this.save();}
  }
  function templateBaseline(name,rows){
    return {name,rows:rows.slice().sort((a,b)=>a['Порядок']-b['Порядок']||String(a.TemplateExercise_ID).localeCompare(String(b.TemplateExercise_ID)))
      .map(r=>[r.TemplateExercise_ID,r.Exercise_ID,r['Порядок'],r['Подходы']])};
  }
  const draftKey=id=>id?'edit:'+id:'new';
  const weight=v=>v===''||v==null?'без веса':String(v).replace('.',',')+' кг';
  function summarize(sets){
    if(!sets?.length)return '';
    const reps=sets.map(s=>s['Повторения']),weights=sets.map(s=>s['Вес, кг']);
    if(reps.every(r=>r===reps[0])&&weights.every(v=>v!==''&&v!=null))
      return sets.length+' × '+reps[0]+' × '+weights.map(v=>String(v).replace('.',',')).join('/')+' кг';
    return sets.map(s=>s['Повторения']+' × '+weight(s['Вес, кг'])).join(' / ');
  }
  function safeSheetUrl(value){return typeof value==='string'&&/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_-]{20,}\/edit$/.test(value)?value:null;}
  return {LocalState,templateBaseline,draftKey,summarize,safeSheetUrl};
});
