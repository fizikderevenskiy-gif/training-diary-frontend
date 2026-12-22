/* Staging-only client. Never logs initData, request bodies or identifiers. */
(function (root) {
  'use strict';
  function createClient(config) {
    if (!config || !/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(config.url || '')) throw {code:'SERVER_CONFIGURATION'};
    const tg=config.telegramWebApp;
    const createRequestId=()=>root.crypto?.randomUUID?.() || 'req-'+Date.now()+'-'+Math.random().toString(16).slice(2);
    async function request(action,payload,options={}) {
      if(!tg?.initData)throw {code:'MISSING_INIT_DATA'};
      const requestId=options.requestId||createRequestId();let response;
      try { response=await root.fetch(config.url,{method:'POST',mode:'cors',redirect:'follow',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({initData:tg.initData,action,requestId,payload})}); }
      catch (_) { throw {code:'NETWORK_ERROR'}; }
      let parsed;try { parsed=JSON.parse(await response.text()); } catch (_) { throw {code:'INVALID_SERVER_RESPONSE'}; }
      if(!parsed||typeof parsed.ok!=='boolean'||(!parsed.ok&&!parsed.error))throw {code:'INVALID_SERVER_RESPONSE'};
      if(!parsed.ok)throw {code:parsed.error.code,message:parsed.error.message,field:parsed.error.field,expected:parsed.error.expected,actual:parsed.error.actual};
      return {data:parsed.data,serverMs:Number.isFinite(parsed.serverMs)?parsed.serverMs:null};
    }
    return {request,createRequestId};
  }
  root.TrainingDiaryStagingApi={createClient};
})(window);
