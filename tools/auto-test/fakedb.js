// Fake DB for tools/auto-test/smoke.js: stands in for web/db.js (4 cars, settings in memory; window.__saved = what the page saved)
(function(){
  var CARS=[1,2,3,4].map(function(i){return {key:"otomoto:"+i,src:"Otomoto",title:"Skoda Octavia "+i+" 1.6 TDI",price:30000+i*1000,year:2015,mileage:150000,fuel:"diesel",url:"https://www.otomoto.pl/oferta/x"+i,image:"",first_seen:new Date().toISOString(),last_seen:new Date().toISOString(),cond:"used",region:"pomorskie",city:"Gdynia"};});
  var S={autoCrawl:{src:{}},autoTabs:[{id:"t1",name:"Main",f:{},created:"2026-01-01"}]};
  function q(t){var rows=t==="cars"||t==="cars_shared"?CARS.slice():[],single=false,p={
    select:function(){return P},eq:function(k,v){rows=rows.filter(function(r){return r[k]===undefined||r[k]===v});return P},maybeSingle:function(){single=true;return P},single:function(){single=true;return P},
    then:function(a,b){return Promise.resolve(single?{data:rows[0]||null}:{data:rows,count:rows.length}).then(a,b)}};
    var P=new Proxy(p,{get:function(o,k){return k in o?o[k]:function(){return P}}});return P;}
  var pr;
  var sb={from:function(t){pr=q(t);return pr},rpc:function(){return Promise.resolve({data:null})},channel:function(){var c={on:function(){return c},subscribe:function(){return c}};return c},removeChannel:function(){}};
  window.DB={sb:sb,uid:"u1",getSetting:function(k){return Promise.resolve(S[k]===undefined?null:JSON.parse(JSON.stringify(S[k])))},setSetting:function(k,v){S[k]=v;window.__saved=window.__saved||{};window.__saved[k]=v;return Promise.resolve()},session:function(){return Promise.resolve({user:{id:"u1"}})},login:function(){},logout:function(){},signup:function(){}};
})();
