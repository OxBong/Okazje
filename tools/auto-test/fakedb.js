// Fake DB for tools/auto-test/smoke.js: stands in for web/db.js (4 cars, settings in memory; window.__saved = what the page saved)
(function(){
  var CARS=[1,2,3,4].map(function(i){return {key:"otomoto:"+i,src:"Otomoto",title:"Skoda Octavia "+i+" 1.6 TDI",price:30000+i*1000,year:2015,mileage:150000,fuel:"diesel",url:"https://www.otomoto.pl/oferta/x"+i,image:"",first_seen:new Date().toISOString(),last_seen:new Date().toISOString(),cond:"used",region:"pomorskie",city:"Gdynia",
    seg:"skoda octavia",fair:33000,deal:i===1?-12:i===2?10:0,deal_n:40,lat:54.35,lon:18.65,geo_q:1,fresh:true,relist:i===3?{at:"2026-11-20",price:35000,km:190000,src:"OLX",via:"match"}:null,mileage:150000};});
  var S={autoArchive:{url:"http://arch.test",k:"t"},autoCrawl:{src:{}},autoTabs:[{id:"t1",name:"Main",f:{showFlagged:true},created:"2026-01-01"}]};
  function q(t){var rows=t==="cars"||t==="cars_shared"?CARS.slice():t==="hunter_orders"?[{id:7,created:new Date().toISOString(),name:"Ola",contact:"ola@example.com",budget:40000,body:"kombi",makes:"skoda octavia",year_from:2014,km_max:200000,fuel:"diesel",gearbox:"manual",place:"Gdynia",dist_km:100,import:false,must:"hak",status:"new"}]:[],single=false,p={
    select:function(){return P},eq:function(k,v){rows=rows.filter(function(r){return r[k]===undefined||r[k]===v});return P},maybeSingle:function(){single=true;return P},single:function(){single=true;return P},
    then:function(a,b){var d=window.__dbDelay||0;return new Promise(function(ok){setTimeout(ok,d)}).then(function(){return single?{data:rows[0]||null}:{data:rows,count:rows.length}}).then(a,b)}};
    var P=new Proxy(p,{get:function(o,k){return k in o?o[k]:function(){return P}}});return P;}
  var pr;
  var sb={auth:{getUser:function(){return Promise.resolve({data:{user:{email:"test@example.com"}}})}},from:function(t){pr=q(t);return pr},rpc:function(n,a){var R={
    car_market_info:{seg:"skoda octavia",year:2015,fair:33000,deal:-12,relist:null,first_seen:new Date(Date.now()-40*864e5).toISOString(),
      market:{fuel:"diesel",n:40,n_sold:6,med:33500,p25:29000,p75:37000,km:160000},prices:[[new Date(Date.now()-40*864e5).toISOString(),34000],[new Date(Date.now()-9*864e5).toISOString(),31000]],
      sold:{n:12,n_timed:9,days:21,days_p25:9,days_p75:40,drop_pct:3,dropped_share:0.5,drop_pct_if:6,bands:{below:{n:4,days:8}}}},
    car_memory_stats:{sold:1234,removed:567,prices:89012,models:345,at:new Date().toISOString()},
    car_place:{name:"Gdańsk",region:"pomorskie",lat:54.352,lon:18.646}};window.__rpc=(window.__rpc||[]).concat([n]);return Promise.resolve({data:R[n]===undefined?null:R[n]})},channel:function(){var c={on:function(){return c},subscribe:function(){return c}};return c},removeChannel:function(){}};
  window.DB={sb:sb,uid:"u1",getSetting:function(k){return Promise.resolve(S[k]===undefined?null:JSON.parse(JSON.stringify(S[k])))},setSetting:function(k,v){S[k]=v;window.__saved=window.__saved||{};window.__saved[k]=v;return Promise.resolve()},session:function(){return Promise.resolve({user:{id:"u1"}})},login:function(){},logout:function(){},signup:function(){}};
})();
