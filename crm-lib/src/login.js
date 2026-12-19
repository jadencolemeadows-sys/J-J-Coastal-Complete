(function(){
  var f=document.getElementById('authform'), msg=document.getElementById('authmsg');
  if(!f) return;
  f.addEventListener('submit',function(e){
    e.preventDefault();
    var d={}; [].forEach.call(f.elements,function(el){ if(el.name) d[el.name]=el.value; });
    var btn=f.querySelector('button'); btn.disabled=true;
    msg.hidden=true;
    fetch('/crm/api/'+({setup:'setup',reset:'reset'}[f.getAttribute('data-mode')]||'login'),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-CRM':'1'},body:JSON.stringify(d)})
      .then(function(r){return r.json().catch(function(){return {ok:false};});})
      .then(function(j){
        if(j.ok){ location.replace('/crm/'); return; }
        msg.textContent=j.error||'That did not work. Try again.'; msg.hidden=false; btn.disabled=false;
      })
      .catch(function(){ msg.textContent='No connection. Try again.'; msg.hidden=false; btn.disabled=false; });
  });
})();
(function(){
  var b=document.getElementById('sendcode'), m=document.getElementById('sendmsg'); if(!b) return;
  b.addEventListener('click',function(){
    var u=document.querySelector('#authform [name=username]');
    if(!u.value.trim()){ m.textContent='Type your username first.'; m.hidden=false; u.focus(); return; }
    b.disabled=true;
    fetch('/crm/api/reset-text',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-CRM':'1'},body:JSON.stringify({username:u.value.trim()})})
      .then(function(r){return r.json().catch(function(){return {ok:false};});})
      .then(function(j){ m.textContent=j.ok?j.message:(j.error||'That did not work. Try again.'); m.hidden=false; b.disabled=false; })
      .catch(function(){ m.textContent='No connection. Try again.'; m.hidden=false; b.disabled=false; });
  });
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/crm/sw.js', { scope: '/crm/' }).catch(function () {});
