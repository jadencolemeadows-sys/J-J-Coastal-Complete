// J&J Coastal Complete: job request forms (industrial, auto & marine mechanic, handyman)
(function(){
  var EMAIL='info@jjcoastalcomplete.pro', PHONE='+17272835676';
  var NAMES={industrial:'Industrial job',mechanic:'Mobile mechanic job',handyman:'Handyman job'};
  function shrink(file){
    return new Promise(function(res){
      var r=new FileReader();
      r.onload=function(){var img=new Image();img.onload=function(){
        var m=1600,w=img.width,h=img.height,s=Math.min(1,m/Math.max(w,h));
        var c=document.createElement('canvas');c.width=Math.round(w*s);c.height=Math.round(h*s);
        c.getContext('2d').drawImage(img,0,0,c.width,c.height);
        res({filename:(file.name||'photo').replace(/\.[^.]+$/,'').replace(/[^A-Za-z0-9_-]/g,'_').slice(0,40)+'.jpg',content:c.toDataURL('image/jpeg',0.8).split(',')[1]});
      };img.onerror=function(){res(null);};img.src=r.result;};
      r.onerror=function(){res(null);}; r.readAsDataURL(file);
    });
  }
  [].forEach.call(document.querySelectorAll('form.jrq'),function(f){
    var svc=f.getAttribute('data-service'), out=f.querySelector('.eresult'), btn=f.querySelector('button[type=submit]');
    function fields(){
      var d={};
      [].forEach.call(f.elements,function(el){
        if(!el.name||el.type==='file'||el.type==='submit') return;
        d[el.name]=el.type==='checkbox'?(el.checked?'Yes':'No'):(el.value||'').trim();
      });
      return d;
    }
    function summary(d){
      var lines=[NAMES[svc]+' request'];
      [].forEach.call(f.querySelectorAll('.qf'),function(q){
        var el=q.querySelector('input,select,textarea'), lb=q.querySelector('label');
        if(!el||!lb||el.type==='file'||!d[el.name]) return;
        lines.push(lb.textContent.replace(/\s*\(optional\)/,'')+': '+d[el.name]);
      });
      return lines.join('\n');
    }
    function show(ok,msg,d){
      out.hidden=false; out.className='eresult '+(ok?'ok':'bad');
      var t=summary(d);
      out.innerHTML='<p><b></b></p>'+(ok?'':'<p><a class="btn solid sm mailx">Email it</a> <a class="btn sm smsx">Text it</a> <a class="btn sm" href="tel:'+PHONE+'">Call 727-283-5676</a></p>');
      out.querySelector('b').textContent=msg;
      if(!ok){
        out.querySelector('.mailx').setAttribute('href','mailto:'+EMAIL+'?subject='+encodeURIComponent(NAMES[svc]+' request')+'&body='+encodeURIComponent(t+'\n\n(Attach your photos to this email.)'));
        out.querySelector('.smsx').setAttribute('href','sms:'+PHONE+'?&body='+encodeURIComponent(t));
      }
    }
    f.addEventListener('submit',function(e){
      e.preventDefault();
      var d=fields(), miss=[];
      [].forEach.call(f.querySelectorAll('[required]'),function(el){ if(!(el.value||'').trim()) miss.push(el); });
      if(miss.length){ show(false,'Please fill in the boxes that are still empty, then send again.',d); out.className='eresult bad'; out.querySelector('p:last-child').remove(); miss[0].focus(); return; }
      if(d.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)){ show(false,'Please check your email address.',d); out.querySelector('p:last-child').remove(); return; }
      btn.disabled=true; btn.textContent='Sending...';
      var pf=f.querySelector('input[type=file]'), files=[].slice.call((pf&&pf.files)||[],0,4);
      Promise.all(files.map(shrink)).then(function(ph){
        d.service=svc; d.page=location.pathname; d.photos=ph.filter(Boolean);
        return fetch('/api/request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});
      }).then(function(r){
        if(r.ok){ show(true,'Sent. We have your request and will get back to you soon. For a breakdown happening now, call 727-283-5676.',d); f.reset(); }
        else { show(false,"The form couldn't send right now. Tap Email it or Text it to send the same details, or call us.",d); }
      }).catch(function(){ show(false,"The form couldn't send right now. Tap Email it or Text it to send the same details, or call us.",d); })
      .then(function(){ btn.disabled=false; btn.textContent='Send request'; });
    });
  });
})();
